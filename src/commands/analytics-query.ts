import { readFile, writeFile } from "node:fs/promises";
import Table from "cli-table3";
import type { Workspace } from "@openrouter/sdk/models";
import type { AnalyticsQuery, RawAnalyticsRow } from "../lib/api-client.js";
import { OpenRouterClient } from "../lib/api-client.js";
import type { GlobalOptions, OutputFormat } from "../types.js";
import { ValidationError } from "../utils/errors.js";
import { getProvisioningKey } from "../utils/config.js";
import { resolveWorkspaceRequired } from "../utils/workspaces.js";
import { createFileQueryCache } from "../lib/analytics/cache.js";
import { collectRowColumns, rowsToCsv } from "../lib/analytics/export.js";
import {
  executeAnalyticsQuery,
  type AnalyticsQueryPlan,
  type ExecuteAnalyticsQueryResult,
} from "../lib/analytics/query.js";
import {
  parseAnalyticsDate,
  parseAnalyticsRange,
  type AnalyticsRange,
} from "../lib/analytics/range.js";

export interface AnalyticsFilterInput {
  field: string;
  operator: string;
  value: unknown;
}

export interface AnalyticsOrderByInput {
  field: string;
  direction: string;
}

export interface AnalyticsQueryOptions extends GlobalOptions {
  /** Path to a JSON query body, or a query object for library callers. */
  query?: string | Record<string, unknown>;
  from?: string;
  to?: string;
  metrics?: string[] | string;
  dimensions?: string[] | string;
  granularity?: string;
  filters?: Array<string | AnalyticsFilterInput>;
  limit?: number;
  groupLimit?: number;
  orderBy?: string | AnalyticsOrderByInput;
  dryRun?: boolean;
  concurrency?: number;
  cacheDir?: string;
  refresh?: boolean;
  maxChunkDays?: number;
  onWorkspaceResolved?: (workspace: Workspace) => void;
}

export interface AnalyticsQueryManifest {
  tool: "openrouter-key-manager";
  schemaVersion: 1;
  generatedAt: string;
  workspace: { id: string; name: string; slug: string };
  requestedRange: AnalyticsRange;
  actualCoverage: { firstDate: string | null; lastDate: string | null };
  chunks: AnalyticsRange[];
  metrics: string[];
  dimensions: string[];
  granularity?: string;
  filters?: AnalyticsQuery["filters"];
  limit?: number;
  groupLimit?: number;
  orderBy?: AnalyticsQuery["orderBy"];
  queryCount: number;
  apiRequestCount: number;
  cacheHits: number;
  queryTimeMs: number;
  truncated: boolean;
  warnings: string[];
  plans: AnalyticsQueryPlan[];
}

export interface AnalyticsQueryResult extends ExecuteAnalyticsQueryResult {
  workspace: { id: string; name: string; slug: string };
  manifest: AnalyticsQueryManifest;
}

export function parseListOption(
  input?: string[] | string,
): string[] | undefined {
  if (input === undefined) {
    return undefined;
  }
  const values = Array.isArray(input) ? input : [input];
  const parsed = values
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter(Boolean);
  return [...new Set(parsed)];
}

export function parseFilterExpression(
  expression: string,
): AnalyticsFilterInput {
  const match = /^\s*([A-Za-z0-9_]+)\s*=\s*([A-Za-z_]+)\s*:\s*(.*)$/.exec(
    expression,
  );
  if (!match) {
    throw new ValidationError(
      `Invalid filter "${expression}". Expected field=operator:value, e.g. workspace=eq:<id> or api_key_id=in:<hash1>,<hash2>`,
    );
  }
  const [, field, operator, rawValue] = match;
  const trimmed = rawValue.trim();
  if (!trimmed) {
    throw new ValidationError(`Filter "${expression}" is missing a value`);
  }

  const arrayOperator = operator === "in" || operator === "not_in";
  let value: unknown;
  if (arrayOperator) {
    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (!Array.isArray(parsed)) {
          throw new Error("not an array");
        }
        value = parsed;
      } catch {
        throw new ValidationError(
          `Filter "${expression}" has an invalid JSON array value`,
        );
      }
    } else {
      value = trimmed
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
    }
    if (!Array.isArray(value) || value.length === 0) {
      throw new ValidationError(
        `Filter "${expression}" requires at least one value`,
      );
    }
  } else {
    if (trimmed.startsWith('"') || trimmed.startsWith("{")) {
      try {
        value = JSON.parse(trimmed);
      } catch {
        throw new ValidationError(
          `Filter "${expression}" has an invalid JSON value`,
        );
      }
    } else {
      value = trimmed;
    }
  }

  return { field, operator, value };
}

export function parseOrderByExpression(
  expression: string,
): AnalyticsOrderByInput {
  const trimmed = expression.trim();
  const parts = trimmed.split(":");
  if (parts.length > 2 || !parts[0]) {
    throw new ValidationError(
      `Invalid order-by "${expression}". Use field:asc or field:desc.`,
    );
  }
  const direction = (parts[1] ?? "asc").trim().toLowerCase();
  if (direction !== "asc" && direction !== "desc") {
    throw new ValidationError(
      `Invalid order-by direction "${direction}". Use asc or desc.`,
    );
  }
  const field = parts[0].trim();
  if (!field) {
    throw new ValidationError("Order-by field cannot be empty");
  }
  return { field, direction };
}

function normalizeFilterValue(
  filter: AnalyticsFilterInput,
): AnalyticsFilterInput {
  const arrayOperator =
    filter.operator === "in" || filter.operator === "not_in";
  if (arrayOperator && !Array.isArray(filter.value)) {
    throw new ValidationError(
      `Filter operator "${filter.operator}" for "${filter.field}" expects an array`,
    );
  }
  if (!arrayOperator && Array.isArray(filter.value)) {
    throw new ValidationError(
      `Filter operator "${filter.operator}" for "${filter.field}" expects a scalar`,
    );
  }
  return filter;
}

function parseQueryObject(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("Query must be a JSON object");
  }
  return raw as Record<string, unknown>;
}

async function loadQueryFile(
  filePath: string,
): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await readFile(filePath, "utf-8");
  } catch (error) {
    throw new ValidationError(
      `Unable to read query file ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    return parseQueryObject(JSON.parse(text));
  } catch (error) {
    if (error instanceof ValidationError) {
      throw error;
    }
    throw new ValidationError(
      `Invalid query JSON in ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function normalizeMetrics(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") {
    return parseListOption(value);
  }
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return [...new Set(value)];
  }
  throw new ValidationError("metrics must be an array of strings");
}

function normalizeDimensions(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") {
    return parseListOption(value);
  }
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return [...new Set(value)];
  }
  throw new ValidationError("dimensions must be an array of strings");
}

function normalizeFiltersInput(value: unknown): AnalyticsFilterInput[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new ValidationError("filters must be an array");
  }
  return value.map((item) => {
    if (typeof item === "string") {
      return parseFilterExpression(item);
    }
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new ValidationError(
        "Each filter must be a string expression or an object",
      );
    }
    const record = item as Record<string, unknown>;
    if (
      typeof record.field !== "string" ||
      typeof record.operator !== "string"
    ) {
      throw new ValidationError(
        "Filter objects require string field and operator properties",
      );
    }
    return normalizeFilterValue({
      field: record.field,
      operator: record.operator,
      value: record.value,
    });
  });
}

function normalizeQueryInput(raw: Record<string, unknown>): {
  metrics?: string[];
  dimensions?: string[];
  granularity?: string;
  filters: AnalyticsFilterInput[];
  timeRange?: { start: Date; end: Date };
  limit?: number;
  groupLimit?: number;
  orderBy?: AnalyticsOrderByInput;
} {
  const metrics = normalizeMetrics(raw.metrics);
  const dimensions = normalizeDimensions(raw.dimensions);
  let granularity: string | undefined;
  if (raw.granularity !== undefined) {
    if (typeof raw.granularity !== "string") {
      throw new ValidationError("granularity must be a string");
    }
    granularity = raw.granularity;
  }
  const filters = normalizeFiltersInput(raw.filters);

  let timeRange: { start: Date; end: Date } | undefined;
  if (raw.timeRange !== undefined) {
    if (
      !raw.timeRange ||
      typeof raw.timeRange !== "object" ||
      Array.isArray(raw.timeRange)
    ) {
      throw new ValidationError("timeRange must be an object with start/end");
    }
    const range = raw.timeRange as Record<string, unknown>;
    if (typeof range.start !== "string" && !(range.start instanceof Date)) {
      throw new ValidationError("timeRange.start must be a date string");
    }
    if (typeof range.end !== "string" && !(range.end instanceof Date)) {
      throw new ValidationError("timeRange.end must be a date string");
    }
    timeRange = {
      start: parseAnalyticsDate(
        range.start as string | Date,
        "timeRange.start",
      ),
      end: parseAnalyticsDate(range.end as string | Date, "timeRange.end"),
    };
  }

  let limit: number | undefined;
  if (raw.limit !== undefined) {
    if (
      typeof raw.limit !== "number" ||
      !Number.isInteger(raw.limit) ||
      raw.limit <= 0
    ) {
      throw new ValidationError("limit must be a positive integer");
    }
    limit = raw.limit;
  }

  let groupLimit: number | undefined;
  if (raw.groupLimit !== undefined) {
    if (
      typeof raw.groupLimit !== "number" ||
      !Number.isInteger(raw.groupLimit) ||
      raw.groupLimit <= 0
    ) {
      throw new ValidationError("groupLimit must be a positive integer");
    }
    groupLimit = raw.groupLimit;
  }

  let orderBy: AnalyticsOrderByInput | undefined;
  if (raw.orderBy !== undefined) {
    if (typeof raw.orderBy === "string") {
      orderBy = parseOrderByExpression(raw.orderBy);
    } else if (
      raw.orderBy &&
      typeof raw.orderBy === "object" &&
      !Array.isArray(raw.orderBy)
    ) {
      const order = raw.orderBy as Record<string, unknown>;
      if (
        typeof order.field !== "string" ||
        typeof order.direction !== "string"
      ) {
        throw new ValidationError(
          "orderBy requires string field and direction",
        );
      }
      orderBy = parseOrderByExpression(`${order.field}:${order.direction}`);
    } else {
      throw new ValidationError("orderBy must be an object or string");
    }
  }

  return {
    ...(metrics ? { metrics } : {}),
    ...(dimensions ? { dimensions } : {}),
    ...(granularity ? { granularity } : {}),
    filters,
    ...(timeRange ? { timeRange } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(groupLimit !== undefined ? { groupLimit } : {}),
    ...(orderBy ? { orderBy } : {}),
  };
}

export function buildAnalyticsQuery(
  options: AnalyticsQueryOptions,
  queryInput: Record<string, unknown>,
  workspaceId: string,
): AnalyticsQuery {
  const normalized = normalizeQueryInput(queryInput);

  const cliMetrics = parseListOption(options.metrics);
  const cliDimensions = parseListOption(options.dimensions);
  const metrics = cliMetrics ?? normalized.metrics;
  if (!metrics || metrics.length === 0) {
    throw new ValidationError(
      "At least one metric is required. Use --metrics or supply a query file.",
    );
  }
  const dimensions = cliDimensions ?? normalized.dimensions ?? [];

  const cliFilters = normalizeFiltersInput(options.filters);
  const filters: AnalyticsFilterInput[] = [
    ...normalized.filters,
    ...cliFilters,
  ];
  const workspaceFilter = filters.find(
    (filter) => filter.field === "workspace",
  );
  if (!workspaceFilter) {
    filters.unshift({
      field: "workspace",
      operator: "eq",
      value: workspaceId,
    });
  } else if (
    workspaceFilter.operator === "eq" &&
    workspaceFilter.value !== workspaceId
  ) {
    throw new ValidationError(
      `Workspace filter "${String(workspaceFilter.value)}" does not match resolved workspace "${workspaceId}". Pass the matching --workspace selector or remove the conflicting filter.`,
    );
  } else if (
    workspaceFilter.operator === "in" &&
    Array.isArray(workspaceFilter.value) &&
    !workspaceFilter.value.includes(workspaceId)
  ) {
    throw new ValidationError(
      `Workspace filter does not include resolved workspace "${workspaceId}". Include it or pass the matching --workspace selector.`,
    );
  }

  let timeRange = normalized.timeRange;
  if (options.from !== undefined || options.to !== undefined) {
    if (options.from === undefined || options.to === undefined) {
      throw new ValidationError(
        "Both --from and --to are required when supplying a custom range",
      );
    }
    const range = parseAnalyticsRange(options.from, options.to);
    timeRange = {
      start: parseAnalyticsDate(range.start),
      end: parseAnalyticsDate(range.end),
    };
  }
  if (!timeRange) {
    throw new ValidationError(
      "A time range is required. Use --from/--to or include timeRange in the query file.",
    );
  }

  const limit = options.limit ?? normalized.limit ?? 10000;
  const groupLimit = options.groupLimit ?? normalized.groupLimit;
  let orderBy = normalized.orderBy;
  if (options.orderBy !== undefined) {
    orderBy =
      typeof options.orderBy === "string"
        ? parseOrderByExpression(options.orderBy)
        : parseOrderByExpression(
            `${options.orderBy.field}:${options.orderBy.direction}`,
          );
  }
  const granularity = options.granularity ?? normalized.granularity;

  return {
    metrics,
    dimensions,
    ...(granularity ? { granularity } : {}),
    filters: filters as NonNullable<AnalyticsQuery["filters"]>,
    timeRange,
    limit,
    ...(groupLimit !== undefined ? { groupLimit } : {}),
    ...(orderBy
      ? {
          orderBy: {
            field: orderBy.field,
            direction: orderBy.direction,
          } as AnalyticsQuery["orderBy"],
        }
      : {}),
  };
}

export async function analyticsQuery(
  options: AnalyticsQueryOptions,
): Promise<AnalyticsQueryResult> {
  const provisioningKey = getProvisioningKey(options.provisioningKey);
  const workspace = await resolveWorkspaceRequired(
    provisioningKey,
    options.workspace,
  );
  options.onWorkspaceResolved?.(workspace);

  let rawQuery: Record<string, unknown> = {};
  if (typeof options.query === "string") {
    rawQuery = await loadQueryFile(options.query);
  } else if (options.query !== undefined) {
    rawQuery = parseQueryObject(options.query);
  }

  const query = buildAnalyticsQuery(options, rawQuery, workspace.id);
  const client = new OpenRouterClient(provisioningKey, { workspace });
  const cache = options.cacheDir
    ? createFileQueryCache(options.cacheDir)
    : null;
  const result = await executeAnalyticsQuery({
    client,
    query,
    limit: options.limit,
    maxChunkDays: options.maxChunkDays,
    concurrency: options.concurrency,
    cache,
    refresh: options.refresh ?? false,
    dryRun: options.dryRun ?? false,
  });

  const workspaceSummary = {
    id: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
  };

  const manifest: AnalyticsQueryManifest = {
    tool: "openrouter-key-manager",
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    workspace: workspaceSummary,
    requestedRange: result.range,
    actualCoverage: result.coverage,
    chunks: result.chunks,
    metrics: result.metrics,
    dimensions: result.dimensions,
    granularity: result.granularity,
    filters: query.filters,
    limit: query.limit,
    groupLimit: query.groupLimit,
    orderBy: query.orderBy,
    queryCount: result.queryCount,
    apiRequestCount: result.apiRequestCount,
    cacheHits: result.cacheHits,
    queryTimeMs: result.queryTimeMs,
    truncated: result.truncated,
    warnings: result.warnings,
    plans: result.plans,
  };

  return {
    ...result,
    workspace: workspaceSummary,
    manifest,
  };
}

function queryFallbackColumns(result: AnalyticsQueryResult): string[] {
  return [
    ...(result.granularity ? ["date"] : []),
    ...result.dimensions,
    ...result.metrics,
    "cacheHitRate",
    "blendedCostPerMillion",
  ];
}

export function formatAnalyticsQueryAsJson(
  result: AnalyticsQueryResult,
): string {
  return JSON.stringify(result, null, 2);
}

export function formatAnalyticsQueryAsCsv(
  result: AnalyticsQueryResult,
): string {
  const columns =
    result.rows.length > 0
      ? collectRowColumns(result.rows)
      : queryFallbackColumns(result);
  return rowsToCsv(result.rows, columns);
}

export function formatAnalyticsQueryAsTable(
  result: AnalyticsQueryResult,
): string {
  const columns =
    result.rows.length > 0
      ? collectRowColumns(result.rows)
      : queryFallbackColumns(result);
  if (result.rows.length === 0) {
    return result.dryRun ? "Dry run (no queries executed)" : "No rows.";
  }
  const table = new Table({ head: columns });
  for (const row of result.rows) {
    table.push(
      columns.map((column) => {
        const value = row[column];
        if (value === null || value === undefined) return "";
        if (typeof value === "number") {
          return Number.isInteger(value) ? String(value) : value.toFixed(6);
        }
        return String(value);
      }),
    );
  }
  return table.toString();
}

export function formatAnalyticsQueryResult(
  result: AnalyticsQueryResult,
  format: OutputFormat,
): string {
  switch (format) {
    case "json":
      return formatAnalyticsQueryAsJson(result);
    case "csv":
      return formatAnalyticsQueryAsCsv(result);
    case "table":
      return formatAnalyticsQueryAsTable(result);
  }
}

export async function outputAnalyticsQueryResult(
  result: AnalyticsQueryResult,
  format: OutputFormat,
  outputFile?: string,
): Promise<void> {
  const formatted = formatAnalyticsQueryResult(result, format);
  if (outputFile) {
    await writeFile(outputFile, formatted, "utf-8");
    console.error(`Output written to ${outputFile}`);
  } else {
    console.log(formatted);
  }
}

export function formatDryRunPlans(result: AnalyticsQueryResult): string {
  return result.manifest.plans
    .map((plan, index) => {
      const lines = [
        `Query ${index + 1}: ${plan.range.start} -> ${plan.range.end}`,
        `  metrics: ${plan.metrics.join(", ")}`,
        `  dimensions: ${plan.dimensions.length > 0 ? plan.dimensions.join(", ") : "(none)"}`,
        ...(plan.granularity ? [`  granularity: ${plan.granularity}`] : []),
        `  limit: ${plan.limit}`,
      ];
      return lines.join("\n");
    })
    .join("\n\n");
}

export type { RawAnalyticsRow };
