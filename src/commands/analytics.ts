import { minimatch } from "minimatch";
import type { Workspace } from "@openrouter/sdk/models";
import type { ListData } from "@openrouter/sdk/models/operations";
import {
  OpenRouterClient,
  type AnalyticsQuery,
  type RawAnalyticsRow,
} from "../lib/api-client.js";
import type { GlobalOptions } from "../types.js";
import { ValidationError } from "../utils/errors.js";
import { getProvisioningKey } from "../utils/config.js";
import { resolveWorkspaceRequired } from "../utils/workspaces.js";
import {
  buildKeyFilterGroups,
  type KeyFilterGroup,
} from "../lib/analytics/identity.js";
import { sanitizeMetricValue } from "../lib/analytics/normalize.js";
import {
  executeAnalyticsQuery,
  type ExecuteAnalyticsQueryResult,
} from "../lib/analytics/query.js";
import {
  parseAnalyticsDate,
  parseAnalyticsRange,
  splitAnalyticsRange,
  type AnalyticsRange,
} from "../lib/analytics/range.js";

export type AnalyticsView = "keys" | "summary" | "models";
export type AnalyticsPeriod = "hour" | "day" | "7-days" | "30-days" | "90-days";

export interface AnalyticsOptions extends GlobalOptions {
  view?: AnalyticsView;
  period?: AnalyticsPeriod;
  from?: string;
  to?: string;
  pattern?: string;
  includeDisabled?: boolean;
  onWorkspaceResolved?: (workspace: Workspace) => void;
}

export type { AnalyticsRange };

export interface AnalyticsMetrics {
  requests: number;
  totalSpend: number;
  totalTokens: number;
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  cachedTokens: number;
  cacheHitRate: number;
  blendedCostPerMillion: number;
}

export interface AnalyticsKeyRow extends AnalyticsMetrics {
  keyName: string;
  keyHash: string;
  disabled: boolean;
}

export interface AnalyticsSummaryRow extends AnalyticsMetrics {
  workspaceId: string;
  workspaceName: string;
}

export interface AnalyticsModelRow extends AnalyticsMetrics {
  model: string;
}

interface AnalyticsResultBase {
  workspace: Pick<Workspace, "id" | "name" | "slug">;
  period: AnalyticsPeriod | "custom";
  range: AnalyticsRange;
  queryCount: number;
  queryTimeMs: number;
  truncated: boolean;
  warnings: string[];
}

export type AnalyticsResult =
  | (AnalyticsResultBase & {
      view: "keys";
      rows: AnalyticsKeyRow[];
    })
  | (AnalyticsResultBase & {
      view: "summary";
      rows: [AnalyticsSummaryRow];
    })
  | (AnalyticsResultBase & {
      view: "models";
      rows: AnalyticsModelRow[];
    });

const PERIODS = new Set<AnalyticsPeriod>([
  "hour",
  "day",
  "7-days",
  "30-days",
  "90-days",
]);
const VIEWS = new Set<AnalyticsView>(["keys", "summary", "models"]);

const ADDITIVE_METRICS = [
  "request_count",
  "total_usage",
  "tokens_total",
  "tokens_prompt",
  "tokens_completion",
  "reasoning_tokens",
  "cached_tokens",
] as const;

type AdditiveMetrics = Omit<
  AnalyticsMetrics,
  "cacheHitRate" | "blendedCostPerMillion"
>;

function subtractUtcDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() - days);
  return result;
}

export function getAnalyticsRange(
  period: AnalyticsPeriod,
  now: Date = new Date(),
): AnalyticsRange {
  if (!PERIODS.has(period)) {
    throw new Error(`Unsupported analytics period: ${period}`);
  }

  if (period === "hour") {
    const end = new Date(now);
    end.setUTCMinutes(0, 0, 0);
    const start = new Date(end.getTime() - 60 * 60 * 1000);
    return { start: start.toISOString(), end: end.toISOString() };
  }

  const end = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const days = period === "day" ? 1 : Number.parseInt(period, 10);
  const start = subtractUtcDays(end, days);
  return { start: start.toISOString(), end: end.toISOString() };
}

export function getAnalyticsChunks(
  period: AnalyticsPeriod,
  now: Date = new Date(),
): AnalyticsRange[] {
  const range = getAnalyticsRange(period, now);
  return splitAnalyticsRange(range, 30);
}

function zeroAdditiveMetrics(): AdditiveMetrics {
  return {
    requests: 0,
    totalSpend: 0,
    totalTokens: 0,
    promptTokens: 0,
    completionTokens: 0,
    reasoningTokens: 0,
    cachedTokens: 0,
  };
}

function metricsFromRow(row: RawAnalyticsRow): AdditiveMetrics {
  return {
    requests: sanitizeMetricValue(row.request_count),
    totalSpend: sanitizeMetricValue(row.total_usage),
    totalTokens: sanitizeMetricValue(row.tokens_total),
    promptTokens: sanitizeMetricValue(row.tokens_prompt),
    completionTokens: sanitizeMetricValue(row.tokens_completion),
    reasoningTokens: sanitizeMetricValue(row.reasoning_tokens),
    cachedTokens: sanitizeMetricValue(row.cached_tokens),
  };
}

function addMetrics(target: AdditiveMetrics, source: AdditiveMetrics): void {
  target.requests += source.requests;
  target.totalSpend += source.totalSpend;
  target.totalTokens += source.totalTokens;
  target.promptTokens += source.promptTokens;
  target.completionTokens += source.completionTokens;
  target.reasoningTokens += source.reasoningTokens;
  target.cachedTokens += source.cachedTokens;
}

function withDerivedMetrics(metrics: AdditiveMetrics): AnalyticsMetrics {
  return {
    ...metrics,
    cacheHitRate:
      metrics.promptTokens === 0
        ? 0
        : metrics.cachedTokens / metrics.promptTokens,
    blendedCostPerMillion:
      metrics.totalTokens === 0
        ? 0
        : (metrics.totalSpend / metrics.totalTokens) * 1_000_000,
  };
}

function selectKeys(
  allKeys: ListData[],
  options: AnalyticsOptions,
): ListData[] {
  return allKeys.filter((key) => {
    if (!options.includeDisabled && key.disabled) {
      return false;
    }
    return !options.pattern || minimatch(key.name, options.pattern);
  });
}

function buildQuery(
  view: AnalyticsView,
  workspaceId: string,
  keyHashes: string[],
  range: AnalyticsRange,
): AnalyticsQuery {
  return {
    metrics: [...ADDITIVE_METRICS],
    ...(view === "keys"
      ? { dimensions: ["api_key_id"] }
      : view === "models"
        ? { dimensions: ["model"] }
        : {}),
    filters: [
      { field: "workspace", operator: "eq", value: workspaceId },
      { field: "api_key_id", operator: "in", value: keyHashes },
    ],
    timeRange: {
      start: parseAnalyticsDate(range.start),
      end: parseAnalyticsDate(range.end),
    },
    limit: 10000,
  };
}

function emptyMetadata() {
  return {
    queryCount: 0,
    apiRequestCount: 0,
    cacheHits: 0,
    queryTimeMs: 0,
    truncated: false,
    warnings: [] as string[],
  };
}

function absorbExecution(
  stats: ReturnType<typeof emptyMetadata>,
  result: ExecuteAnalyticsQueryResult,
): void {
  stats.queryCount += result.queryCount;
  stats.apiRequestCount += result.apiRequestCount;
  stats.cacheHits += result.cacheHits;
  stats.queryTimeMs += result.queryTimeMs;
  stats.truncated = stats.truncated || result.truncated;
  stats.warnings.push(...result.warnings);
}

export async function analytics(
  options: AnalyticsOptions = {},
): Promise<AnalyticsResult> {
  const view = options.view ?? "keys";
  const period = options.period ?? "30-days";

  if (!VIEWS.has(view)) {
    throw new Error(`Unsupported analytics view: ${String(view)}`);
  }
  const customRange = options.from !== undefined || options.to !== undefined;
  if (!customRange && !PERIODS.has(period)) {
    throw new Error(`Unsupported analytics period: ${String(period)}`);
  }
  if (customRange && (options.from === undefined || options.to === undefined)) {
    throw new ValidationError(
      "Both --from and --to are required when supplying a custom range",
    );
  }

  const provisioningKey = getProvisioningKey(options.provisioningKey);
  const workspace = await resolveWorkspaceRequired(
    provisioningKey,
    options.workspace,
  );
  options.onWorkspaceResolved?.(workspace);
  const client = new OpenRouterClient(provisioningKey, { workspace });
  const selectedKeys = selectKeys(await client.listKeys(true), options);
  const range = customRange
    ? parseAnalyticsRange(options.from!, options.to!)
    : getAnalyticsRange(period, new Date());
  const resultPeriod: AnalyticsPeriod | "custom" = customRange
    ? "custom"
    : period;
  const base = {
    workspace: {
      id: workspace.id,
      name: workspace.name,
      slug: workspace.slug,
    },
    period: resultPeriod,
    range,
  };

  if (selectedKeys.length === 0) {
    if (view === "summary") {
      return {
        ...base,
        queryCount: 0,
        queryTimeMs: 0,
        truncated: false,
        warnings: [],
        view,
        rows: [
          {
            workspaceId: workspace.id,
            workspaceName: workspace.name,
            ...withDerivedMetrics(zeroAdditiveMetrics()),
          },
        ],
      };
    }
    return {
      ...base,
      queryCount: 0,
      queryTimeMs: 0,
      truncated: false,
      warnings: [],
      view,
      rows: [],
    } as AnalyticsResult;
  }

  const meta = await client.getAnalyticsMeta();
  const stats = emptyMetadata();

  if (view === "keys") {
    const totals = new Map(
      selectedKeys.map((key) => [key.hash, zeroAdditiveMetrics()] as const),
    );
    const keysByName = new Map<string, ListData[]>();
    const keysByHash = new Map(
      selectedKeys.map((key) => [key.hash, key] as const),
    );
    for (const key of selectedKeys) {
      const named = keysByName.get(key.name) ?? [];
      named.push(key);
      keysByName.set(key.name, named);
    }

    const groups: KeyFilterGroup[] = buildKeyFilterGroups(selectedKeys, true);
    for (const group of groups) {
      const result = await executeAnalyticsQuery({
        client,
        query: buildQuery("keys", workspace.id, group.hashes, range),
        meta,
        concurrency: 4,
      });
      absorbExecution(stats, result);

      for (const row of result.rows) {
        if (group.forcedKey) {
          addMetrics(totals.get(group.forcedKey.hash)!, metricsFromRow(row));
          continue;
        }
        const rawId = String(row.api_key_id ?? "");
        const hashMatch = keysByHash.get(rawId);
        const nameMatches = keysByName.get(rawId);
        const key =
          hashMatch ??
          (nameMatches && nameMatches.length === 1
            ? nameMatches[0]
            : undefined);
        if (!key) {
          continue;
        }
        addMetrics(totals.get(key.hash)!, metricsFromRow(row));
      }
    }

    return {
      ...base,
      queryCount: stats.queryCount,
      queryTimeMs: stats.queryTimeMs,
      truncated: stats.truncated,
      warnings: [...new Set(stats.warnings)],
      view,
      rows: selectedKeys.map((key) => ({
        keyName: key.name,
        keyHash: key.hash,
        disabled: key.disabled,
        ...withDerivedMetrics(totals.get(key.hash)!),
      })),
    };
  }

  if (view === "models") {
    const result = await executeAnalyticsQuery({
      client,
      query: buildQuery(
        "models",
        workspace.id,
        selectedKeys.map((key) => key.hash),
        range,
      ),
      meta,
      concurrency: 4,
    });
    absorbExecution(stats, result);
    const totals = new Map<string, AdditiveMetrics>();
    for (const row of result.rows) {
      const model = String(row.model ?? "");
      const total = totals.get(model) ?? zeroAdditiveMetrics();
      addMetrics(total, metricsFromRow(row));
      totals.set(model, total);
    }
    return {
      ...base,
      queryCount: stats.queryCount,
      queryTimeMs: stats.queryTimeMs,
      truncated: stats.truncated,
      warnings: [...new Set(stats.warnings)],
      view,
      rows: [...totals.entries()]
        .map(([model, metrics]) => ({
          model,
          ...withDerivedMetrics(metrics),
        }))
        .sort(
          (left, right) =>
            right.totalSpend - left.totalSpend ||
            left.model.localeCompare(right.model),
        ),
    };
  }

  const result = await executeAnalyticsQuery({
    client,
    query: buildQuery(
      "summary",
      workspace.id,
      selectedKeys.map((key) => key.hash),
      range,
    ),
    meta,
    concurrency: 4,
  });
  absorbExecution(stats, result);
  const total = zeroAdditiveMetrics();
  for (const row of result.rows) {
    addMetrics(total, metricsFromRow(row));
  }
  return {
    ...base,
    queryCount: stats.queryCount,
    queryTimeMs: stats.queryTimeMs,
    truncated: stats.truncated,
    warnings: [...new Set(stats.warnings)],
    view,
    rows: [
      {
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        ...withDerivedMetrics(total),
      },
    ],
  } as AnalyticsResult;
}
