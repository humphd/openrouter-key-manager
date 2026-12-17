import { minimatch } from "minimatch";
import type { ListData } from "@openrouter/sdk/models/operations";
import type { Workspace } from "@openrouter/sdk/models";
import type {
  AnalyticsMetadata,
  AnalyticsQuery,
  RawAnalyticsRow,
} from "../lib/api-client.js";
import { OpenRouterClient } from "../lib/api-client.js";
import { ValidationError } from "../utils/errors.js";
import { getProvisioningKey } from "../utils/config.js";
import { resolveWorkspaceRequired } from "../utils/workspaces.js";
import type { GlobalOptions } from "../types.js";
import {
  createFileQueryCache,
  type QueryCache,
} from "../lib/analytics/cache.js";
import {
  loadCodingAgentConfig,
  type CodingAgentConfig,
} from "../lib/analytics/classify.js";
import {
  DATASET_SPECS,
  DEFAULT_COLLECT_DATASETS,
  DEFAULT_COLLECT_METRICS,
  deriveCodingAgentAppModels,
  deriveCodingAgentModels,
  deriveCodingAgentWeekly,
  deriveGroupedRows,
  deriveSectionRows,
  deriveStudentRows,
  deriveSummaryRows,
  deriveWeeklyRows,
  OPTIONAL_PRIMARY_DATASETS,
  parseDatasetNames,
  parseMetricNames,
  resolveDatasetPlan,
  type DatasetQuerySpec,
} from "../lib/analytics/datasets.js";
import {
  collectRowColumns,
  writeDatasetFiles,
  writeJsonFile,
} from "../lib/analytics/export.js";
import {
  loadKeyIdentityConfig,
  type KeyIdentityConfig,
  type KeySnapshot,
  toKeySnapshot,
  buildKeyIdentityIndex,
  buildKeyFilterGroups,
  duplicateNameKeys,
  parseKeyIdentity,
  resolveApiKeyId,
  type KeyFilterGroup,
} from "../lib/analytics/identity.js";
import {
  getMetaDimensionNames,
  getMetaMetricNames,
} from "../lib/analytics/meta.js";
import { sanitizeMetricValue } from "../lib/analytics/normalize.js";
import {
  detectOutlier,
  resolveOutlierSelector,
  subtractOutlierRows,
  type OutlierDescriptor,
} from "../lib/analytics/outlier.js";
import {
  executeAnalyticsQuery,
  runWithConcurrency,
  type AnalyticsQueryPlan,
  type ExecuteAnalyticsQueryResult,
} from "../lib/analytics/query.js";
import { buildReconciliationReport } from "../lib/analytics/reconcile.js";
import {
  detectDateCoverage,
  parseAnalyticsDate,
  parseAnalyticsRange,
  splitAnalyticsRange,
  type AnalyticsRange,
} from "../lib/analytics/range.js";

export interface AnalyticsCollectOptions extends GlobalOptions {
  from: string;
  to: string;
  datasets?: string[] | string;
  metrics?: string[] | string;
  outDir?: string;
  format?: "json" | "csv" | "both";
  pattern?: string;
  /** Defaults to true so historical usage on disabled keys is included. */
  includeDisabled?: boolean;
  keyFilter?: "workspace" | "current";
  disambiguateDuplicateKeys?: boolean;
  outlier?: string;
  outlierMetric?: string;
  identityConfig?: KeyIdentityConfig;
  identityFile?: string;
  classificationConfig?: CodingAgentConfig;
  classificationFile?: string;
  concurrency?: number;
  cacheDir?: string;
  refresh?: boolean;
  maxChunkDays?: number;
  dryRun?: boolean;
  onWorkspaceResolved?: (workspace: Workspace) => void;
}

export interface AnalyticsDatasetResult {
  name: string;
  rows: RawAnalyticsRow[];
  columns: string[];
  metrics: string[];
  dimensions: string[];
  granularity?: string;
  derivedFrom?: string[];
  plans?: AnalyticsQueryPlan[];
  queryCount: number;
  apiRequestCount: number;
  cacheHits: number;
  queryTimeMs: number;
  truncated: boolean;
  warnings: string[];
  coverage: { firstDate: string | null; lastDate: string | null };
}

export interface AnalyticsCollectionManifest {
  tool: "openrouter-key-manager";
  schemaVersion: 1;
  generatedAt: string;
  workspace: { id: string; name: string; slug: string };
  requestedRange: AnalyticsRange;
  actualCoverage: { firstDate: string | null; lastDate: string | null };
  chunks: AnalyticsRange[];
  keyFilter: "workspace" | "current";
  pattern?: string;
  keySummary: {
    listed: number;
    selected: number;
    disabled: number;
    duplicateNames: number;
    unmatchedKeyIds: string[];
    ambiguousNameRows: number;
  };
  metrics: string[];
  datasets: Record<string, DatasetMetadata>;
  excludingOutlierDatasets?: Record<string, DatasetMetadata>;
  queryCount: number;
  apiRequestCount: number;
  cacheHits: number;
  queryTimeMs: number;
  truncated: boolean;
  warnings: string[];
  outlier: OutlierDescriptor | null;
  reconciliation?: ReturnType<typeof buildReconciliationReport>;
  notes: string[];
}

export interface DatasetMetadata {
  rowCount: number;
  metrics: string[];
  dimensions: string[];
  granularity?: string;
  derivedFrom?: string[];
  queryCount: number;
  apiRequestCount: number;
  cacheHits: number;
  queryTimeMs: number;
  truncated: boolean;
  warnings: string[];
  coverage: { firstDate: string | null; lastDate: string | null };
}

export interface AnalyticsCollectResult {
  workspace: { id: string; name: string; slug: string };
  range: AnalyticsRange;
  keySnapshots: KeySnapshot[];
  datasets: Record<string, AnalyticsDatasetResult>;
  excludingOutlierDatasets?: Record<string, AnalyticsDatasetResult>;
  outlier: OutlierDescriptor | null;
  manifest: AnalyticsCollectionManifest;
  outDir?: string;
  plans?: AnalyticsQueryPlan[];
  dryRun?: boolean;
}

interface IdentityStats {
  unmatchedIds: Set<string>;
  ambiguousRows: number;
}

interface DatasetBuildContext {
  workspace: { id: string; name: string; slug: string };
  identityConfig?: KeyIdentityConfig;
  classificationConfig?: CodingAgentConfig;
}

interface PrimaryDatasetContext {
  meta: AnalyticsMetadata;
  client: OpenRouterClient;
  workspace: { id: string; name: string; slug: string };
  range: AnalyticsRange;
  requestedMetrics: string[];
  allKeys: ListData[];
  selectedKeys: ListData[];
  snapshotsByHash: Map<string, KeySnapshot>;
  identityConfig?: KeyIdentityConfig;
  useKeyFilter: boolean;
  keyDimGroups: Array<KeyFilterGroup | { hashes: null }>;
  nonKeyGroups: Array<KeyFilterGroup | { hashes: null }>;
  concurrency: number;
  cache: QueryCache | null;
  refresh: boolean;
  maxChunkDays?: number;
  dryRun: boolean;
  stats: IdentityStats;
  warnings: string[];
}

function fallbackPrimaryColumns(
  spec: DatasetQuerySpec,
  metrics: string[],
): string[] {
  return [
    ...(spec.granularity ? ["date"] : []),
    ...spec.dimensions,
    ...(spec.dimensions.includes("api_key_id")
      ? ["keyHash", "keyName", "email", "section"]
      : []),
    ...metrics,
    "cacheHitRate",
    "blendedCostPerMillion",
  ];
}

function datasetCoverage(rows: RawAnalyticsRow[]): {
  firstDate: string | null;
  lastDate: string | null;
} {
  const coverage = detectDateCoverage(rows, "date");
  if (coverage.firstDate || coverage.lastDate) {
    return coverage;
  }
  const weekCoverage = detectDateCoverage(rows, "weekStart");
  return weekCoverage;
}

function emptyExecutionStats() {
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
  stats: ReturnType<typeof emptyExecutionStats>,
  result: ExecuteAnalyticsQueryResult,
): void {
  stats.queryCount += result.queryCount;
  stats.apiRequestCount += result.apiRequestCount;
  stats.cacheHits += result.cacheHits;
  stats.queryTimeMs += result.queryTimeMs;
  stats.truncated = stats.truncated || result.truncated;
  stats.warnings.push(...result.warnings);
}

function keySnapshotFor(
  key: ListData,
  context: PrimaryDatasetContext,
): KeySnapshot | undefined {
  return context.snapshotsByHash.get(key.hash);
}

function applyKeyIdentityToRows(
  rows: RawAnalyticsRow[],
  options: {
    forcedKey?: ListData;
    context: PrimaryDatasetContext;
  },
): RawAnalyticsRow[] {
  const { forcedKey, context } = options;
  const index = buildKeyIdentityIndex(context.allKeys);

  return rows.map((row) => {
    if (forcedKey) {
      const snapshot = keySnapshotFor(forcedKey, context);
      return {
        ...row,
        api_key_id: forcedKey.hash,
        keyHash: forcedKey.hash,
        keyName: forcedKey.name,
        email: snapshot?.email ?? null,
        section: snapshot?.section ?? null,
      };
    }

    const rawId = row.api_key_id;
    const resolution = resolveApiKeyId(rawId, index);
    if (resolution.keys.length === 1) {
      const key = resolution.keys[0];
      const snapshot = keySnapshotFor(key, context);
      return {
        ...row,
        api_key_id: key.hash,
        keyHash: key.hash,
        keyName: key.name,
        email: snapshot?.email ?? null,
        section: snapshot?.section ?? null,
      };
    }

    const parsed = parseKeyIdentity(
      String(rawId ?? "Unknown"),
      context.identityConfig,
    );
    if (resolution.matchedBy === "ambiguous-name") {
      context.stats.ambiguousRows += 1;
      return {
        ...row,
        api_key_id: String(rawId),
        keyHash: null,
        keyName: String(rawId),
        email: parsed.email ?? null,
        section: parsed.section ?? null,
        ambiguous: true,
      };
    }

    const rawText = String(rawId ?? "Unknown");
    if (rawText && rawText !== "Unknown") {
      context.stats.unmatchedIds.add(rawText);
    }
    return {
      ...row,
      api_key_id: rawText,
      keyHash: null,
      keyName: rawText,
      email: parsed.email ?? null,
      section: parsed.section ?? null,
      unmatched: true,
    };
  });
}

function sortRows(rows: RawAnalyticsRow[]): RawAnalyticsRow[] {
  return [...rows].sort((left, right) =>
    JSON.stringify(left).localeCompare(JSON.stringify(right)),
  );
}

async function collectPrimaryDataset(
  name: string,
  spec: DatasetQuerySpec,
  context: PrimaryDatasetContext,
): Promise<AnalyticsDatasetResult | null> {
  const metaDimensions = getMetaDimensionNames(context.meta);
  const metaMetrics = getMetaMetricNames(context.meta);
  const specMetrics = spec.metrics ?? context.requestedMetrics;
  const missingDimensions = spec.dimensions.filter(
    (dimension) => !metaDimensions.has(dimension),
  );
  const missingMetrics = specMetrics.filter(
    (metric) => !metaMetrics.has(metric),
  );

  if (missingDimensions.length > 0 || missingMetrics.length > 0) {
    const reason = [
      missingDimensions.length > 0
        ? `dimension(s) ${missingDimensions.join(", ")}`
        : "",
      missingMetrics.length > 0 ? `metric(s) ${missingMetrics.join(", ")}` : "",
    ]
      .filter(Boolean)
      .join(" and ");
    if (OPTIONAL_PRIMARY_DATASETS.has(name)) {
      context.warnings.push(
        `Skipping optional dataset "${name}": metadata does not include ${reason}.`,
      );
      return null;
    }
    throw new ValidationError(
      `Dataset "${name}" requests ${reason} not available in the live analytics metadata.`,
    );
  }

  const isKeyDimension = spec.dimensions.includes("api_key_id");
  const groups = isKeyDimension ? context.keyDimGroups : context.nonKeyGroups;

  if (groups.length === 0) {
    context.warnings.push(
      `No keys matched the selection; dataset "${name}" is empty.`,
    );
    return {
      name,
      rows: [],
      columns: fallbackPrimaryColumns(spec, specMetrics),
      metrics: specMetrics,
      dimensions: spec.dimensions,
      granularity: spec.granularity,
      queryCount: 0,
      apiRequestCount: 0,
      cacheHits: 0,
      queryTimeMs: 0,
      truncated: false,
      warnings: [],
      coverage: { firstDate: null, lastDate: null },
    };
  }

  const stats = emptyExecutionStats();
  const groupQueryPlans: AnalyticsQueryPlan[] = [];

  const groupResults = await runWithConcurrency(
    groups,
    groups.length > 1 ? Math.max(1, context.concurrency) : 1,
    async (group) => {
      const filters: NonNullable<AnalyticsQuery["filters"]> = [
        {
          field: "workspace",
          operator: "eq" as never,
          value: context.workspace.id,
        },
      ];
      if (group.hashes) {
        filters.push({
          field: "api_key_id",
          operator: "in" as never,
          value: group.hashes,
        } as never);
      }

      const query: AnalyticsQuery = {
        metrics: specMetrics,
        dimensions: spec.dimensions,
        ...(spec.granularity ? { granularity: spec.granularity } : {}),
        filters,
        timeRange: {
          start: parseAnalyticsDate(context.range.start),
          end: parseAnalyticsDate(context.range.end),
        },
        limit: spec.limit ?? 10000,
      };

      const result = await executeAnalyticsQuery({
        client: context.client,
        query,
        meta: context.meta,
        limit: spec.limit ?? 10000,
        maxChunkDays: context.maxChunkDays,
        concurrency: groups.length > 1 ? 1 : context.concurrency,
        cache: context.cache,
        refresh: context.refresh,
        dryRun: context.dryRun,
      });

      const forcedKey = "forcedKey" in group ? group.forcedKey : undefined;
      const rows =
        isKeyDimension && !context.dryRun
          ? applyKeyIdentityToRows(result.rows, {
              forcedKey,
              context,
            })
          : result.rows;
      return { result, rows };
    },
  );

  const rows = sortRows(groupResults.flatMap((entry) => entry.rows));
  for (const entry of groupResults) {
    absorbExecution(stats, entry.result);
    groupQueryPlans.push(...entry.result.plans);
  }

  if (context.dryRun) {
    context.warnings.push("Dry run: no queries were executed.");
    return {
      name,
      rows: [],
      columns: fallbackPrimaryColumns(spec, specMetrics),
      metrics: specMetrics,
      dimensions: spec.dimensions,
      granularity: spec.granularity,
      queryCount: 0,
      apiRequestCount: 0,
      cacheHits: 0,
      queryTimeMs: 0,
      truncated: false,
      warnings: [],
      coverage: { firstDate: null, lastDate: null },
      plans: groupQueryPlans,
    };
  }

  return {
    name,
    rows,
    columns:
      rows.length > 0
        ? collectRowColumns(rows)
        : fallbackPrimaryColumns(spec, specMetrics),
    metrics: specMetrics,
    dimensions: spec.dimensions,
    granularity: spec.granularity,
    queryCount: stats.queryCount,
    apiRequestCount: stats.apiRequestCount,
    cacheHits: stats.cacheHits,
    queryTimeMs: stats.queryTimeMs,
    truncated: stats.truncated,
    warnings: [...new Set(stats.warnings)],
    coverage: datasetCoverage(rows),
    ...(context.dryRun ? { plans: groupQueryPlans } : {}),
  };
}

function makeDerivedResult(
  name: string,
  rows: RawAnalyticsRow[],
  metadata: {
    metrics: string[];
    dimensions: string[];
    granularity?: string;
    derivedFrom?: string[];
    fallbackColumns?: string[];
  },
): AnalyticsDatasetResult {
  return {
    name,
    rows,
    columns:
      rows.length > 0
        ? collectRowColumns(rows)
        : (metadata.fallbackColumns ?? [
            ...metadata.dimensions,
            ...metadata.metrics,
          ]),
    metrics: metadata.metrics,
    dimensions: metadata.dimensions,
    granularity: metadata.granularity,
    derivedFrom: metadata.derivedFrom,
    queryCount: 0,
    apiRequestCount: 0,
    cacheHits: 0,
    queryTimeMs: 0,
    truncated: false,
    warnings: [],
    coverage: datasetCoverage(rows),
  };
}

function computeDerivedDataset(
  name: string,
  available: Record<string, AnalyticsDatasetResult>,
  context: DatasetBuildContext,
): AnalyticsDatasetResult {
  const source = (sourceName: string): AnalyticsDatasetResult => {
    const result = available[sourceName];
    if (!result) {
      throw new ValidationError(
        `Cannot derive dataset "${name}": missing source dataset "${sourceName}"`,
      );
    }
    return result;
  };

  if (name === "summary") {
    const keys = source("keys");
    const rows = deriveSummaryRows(keys.rows, keys.metrics, context.workspace);
    return makeDerivedResult(name, rows, {
      metrics: keys.metrics,
      dimensions: [],
      derivedFrom: ["keys"],
      fallbackColumns: [
        "workspaceId",
        "workspaceName",
        "keyCount",
        "keysWithUsage",
        ...keys.metrics,
        "cacheHitRate",
        "blendedCostPerMillion",
      ],
    });
  }
  if (name === "models") {
    const sourceDataset = source("app-models");
    const rows = deriveGroupedRows(
      sourceDataset.rows,
      ["model"],
      sourceDataset.metrics,
    );
    return makeDerivedResult(name, rows, {
      metrics: sourceDataset.metrics,
      dimensions: ["model"],
      derivedFrom: ["app-models"],
    });
  }
  if (name === "apps") {
    const sourceDataset = source("app-models");
    const rows = deriveGroupedRows(
      sourceDataset.rows,
      ["app"],
      sourceDataset.metrics,
    );
    return makeDerivedResult(name, rows, {
      metrics: sourceDataset.metrics,
      dimensions: ["app"],
      derivedFrom: ["app-models"],
    });
  }

  const weeklySources: Record<string, string> = {
    weekly: "daily",
    "weekly-key": "daily-key",
    "weekly-app": "daily-app",
    "weekly-model": "daily-model",
    "weekly-key-app": "daily-key-app",
    "weekly-app-model": "daily-app-model",
  };
  if (weeklySources[name]) {
    const sourceName = weeklySources[name];
    const sourceDataset = source(sourceName);
    const sourceSpec = DATASET_SPECS[sourceName];
    const rows = deriveWeeklyRows(
      sourceDataset.rows,
      sourceSpec.dimensions,
      sourceDataset.metrics,
    );
    return makeDerivedResult(name, rows, {
      metrics: sourceDataset.metrics,
      dimensions: [...sourceSpec.dimensions, "weekStart"],
      granularity: "week",
      derivedFrom: [sourceName],
    });
  }

  if (name === "students") {
    const keys = source("keys");
    const keyModels = source("key-models");
    const keyApps = source("key-apps");
    const rows = deriveStudentRows({
      keyRows: keys.rows,
      keyModelRows: keyModels.rows,
      keyAppRows: keyApps.rows,
      metrics: keys.metrics,
      classificationConfig: context.classificationConfig,
      identityConfig: context.identityConfig,
    });
    return makeDerivedResult(name, rows, {
      metrics: keys.metrics,
      dimensions: ["student", "email", "section"],
      derivedFrom: ["keys", "key-models", "key-apps"],
      fallbackColumns: [
        "student",
        "email",
        "section",
        "keyCount",
        "keyHashes",
        "keyNames",
        "topModel",
        "topApp",
        "codingAgentRequests",
        "codingAgentTokens",
        "codingAgentSpend",
        "codingAgentShare",
        "hasUsage",
        ...keys.metrics,
        "cacheHitRate",
        "blendedCostPerMillion",
      ],
    });
  }

  if (name === "sections") {
    const students = source("students");
    const rows = deriveSectionRows(students.rows, students.metrics);
    return makeDerivedResult(name, rows, {
      metrics: students.metrics,
      dimensions: ["section"],
      derivedFrom: ["students"],
    });
  }

  if (name === "coding-agent-app-models") {
    const appModels = source("app-models");
    const rows = deriveCodingAgentAppModels(
      appModels.rows,
      context.classificationConfig,
    );
    return makeDerivedResult(name, rows, {
      metrics: appModels.metrics,
      dimensions: ["app", "model"],
      derivedFrom: ["app-models"],
    });
  }

  if (name === "coding-agent-models") {
    const appModels = source("app-models");
    const rows = deriveCodingAgentModels(
      appModels.rows,
      appModels.metrics,
      context.classificationConfig,
    );
    return makeDerivedResult(name, rows, {
      metrics: appModels.metrics,
      dimensions: ["model"],
      derivedFrom: ["app-models"],
    });
  }

  if (name === "coding-agent-weekly") {
    const dailyKeyApp = source("daily-key-app");
    const rows = deriveCodingAgentWeekly(
      dailyKeyApp.rows,
      dailyKeyApp.metrics,
      context.classificationConfig,
    );
    return makeDerivedResult(name, rows, {
      metrics: dailyKeyApp.metrics,
      dimensions: ["weekStart"],
      granularity: "week",
      derivedFrom: ["daily-key-app"],
    });
  }

  throw new ValidationError(`Unsupported derived dataset: ${name}`);
}

function computeAllDerived(
  plan: ReturnType<typeof resolveDatasetPlan>,
  primaryMap: Record<string, AnalyticsDatasetResult>,
  context: DatasetBuildContext,
): Record<string, AnalyticsDatasetResult> {
  const all: Record<string, AnalyticsDatasetResult> = { ...primaryMap };
  for (const name of plan.derived) {
    all[name] = computeDerivedDataset(name, all, context);
  }
  return all;
}

function rowMatchesOutlier(
  row: RawAnalyticsRow,
  outlier: OutlierDescriptor,
): boolean {
  const keyHashes = new Set(outlier.keyHashes);
  const keyNames = new Set(outlier.keyNames);
  if (typeof row.keyHash === "string" && keyHashes.has(row.keyHash)) {
    return true;
  }
  if (
    typeof row.api_key_id === "string" &&
    (keyHashes.has(row.api_key_id) || keyNames.has(row.api_key_id))
  ) {
    return true;
  }
  if (typeof row.keyName === "string" && keyNames.has(row.keyName)) {
    return true;
  }
  if (
    outlier.email &&
    typeof row.email === "string" &&
    row.email.toLowerCase() === outlier.email.toLowerCase()
  ) {
    return !outlier.keyHashes.length || typeof row.keyHash !== "string";
  }
  return false;
}

function descriptorForExplicitOutlier(
  selector: string,
  allKeys: ListData[],
  keysRows: RawAnalyticsRow[],
  metric: string,
  identityConfig?: KeyIdentityConfig,
): OutlierDescriptor {
  const resolved = resolveOutlierSelector(selector, allKeys, identityConfig);
  const matchedRows = keysRows.filter((row) => {
    if (
      typeof row.keyHash === "string" &&
      resolved.hashes.includes(row.keyHash)
    ) {
      return true;
    }
    if (
      typeof row.keyName === "string" &&
      resolved.keys.some((key) => key.name === row.keyName)
    ) {
      return true;
    }
    return false;
  });
  const value = matchedRows.reduce(
    (sum, row) => sum + sanitizeMetricValue(row[metric]),
    0,
  );
  const total = keysRows.reduce(
    (sum, row) => sum + sanitizeMetricValue(row[metric]),
    0,
  );
  return {
    apiKeyId: resolved.hashes[0] ?? resolved.keys[0]?.name ?? selector,
    keyHashes: resolved.hashes,
    keyNames: resolved.keys.map((key) => key.name),
    ...(resolved.emails[0] ? { email: resolved.emails[0] } : {}),
    metric,
    value,
    total,
    share: total === 0 ? 0 : value / total,
  };
}

function metadataForDataset(dataset: AnalyticsDatasetResult): DatasetMetadata {
  return {
    rowCount: dataset.rows.length,
    metrics: dataset.metrics,
    dimensions: dataset.dimensions,
    granularity: dataset.granularity,
    derivedFrom: dataset.derivedFrom,
    queryCount: dataset.queryCount,
    apiRequestCount: dataset.apiRequestCount,
    cacheHits: dataset.cacheHits,
    queryTimeMs: dataset.queryTimeMs,
    truncated: dataset.truncated,
    warnings: dataset.warnings,
    coverage: dataset.coverage,
  };
}

export async function analyticsCollect(
  options: AnalyticsCollectOptions,
): Promise<AnalyticsCollectResult> {
  const requestedDatasets = parseDatasetNames(
    options.datasets ?? DEFAULT_COLLECT_DATASETS,
  );
  const requestedMetrics = parseMetricNames(
    options.metrics ?? DEFAULT_COLLECT_METRICS,
    DEFAULT_COLLECT_METRICS,
  );
  const range = parseAnalyticsRange(options.from, options.to);
  const format = options.format ?? "both";
  if (!["json", "csv", "both"].includes(format)) {
    throw new ValidationError("format must be one of: json, csv, both");
  }

  const identityConfig =
    options.identityConfig ??
    (options.identityFile
      ? await loadKeyIdentityConfig(options.identityFile)
      : undefined);
  const classificationConfig =
    options.classificationConfig ??
    (options.classificationFile
      ? await loadCodingAgentConfig(options.classificationFile)
      : undefined);

  const provisioningKey = getProvisioningKey(options.provisioningKey);
  const workspace = await resolveWorkspaceRequired(
    provisioningKey,
    options.workspace,
  );
  options.onWorkspaceResolved?.(workspace);
  const workspaceSummary = {
    id: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
  };

  const client = new OpenRouterClient(provisioningKey, { workspace });
  const meta = await client.getAnalyticsMeta();
  const allKeys = await client.listKeys(true);
  const includeDisabled = options.includeDisabled ?? true;
  let selectedKeys = allKeys.filter((key) => includeDisabled || !key.disabled);
  if (options.pattern) {
    selectedKeys = selectedKeys.filter((key) =>
      minimatch(key.name, options.pattern!),
    );
  }

  const keyFilter = options.keyFilter ?? "workspace";
  if (!["workspace", "current"].includes(keyFilter)) {
    throw new ValidationError("keyFilter must be workspace or current");
  }
  const useKeyFilter =
    keyFilter === "current" || Boolean(options.pattern) || !includeDisabled;
  const disambiguateDuplicateKeys = options.disambiguateDuplicateKeys ?? true;

  const snapshots = allKeys.map((key) => toKeySnapshot(key, identityConfig));
  const snapshotsByHash = new Map(
    snapshots.map((snapshot) => [snapshot.hash, snapshot]),
  );

  const keyDimGroups: Array<KeyFilterGroup | { hashes: null }> = useKeyFilter
    ? buildKeyFilterGroups(selectedKeys, disambiguateDuplicateKeys)
    : [{ hashes: null }];
  const nonKeyGroups: Array<KeyFilterGroup | { hashes: null }> = useKeyFilter
    ? selectedKeys.length > 0
      ? [{ hashes: selectedKeys.map((key) => key.hash) }]
      : []
    : [{ hashes: null }];

  const plan = resolveDatasetPlan(requestedDatasets);
  if (
    options.outlier !== undefined &&
    options.outlier !== "none" &&
    !plan.primary.includes("keys")
  ) {
    plan.primary.push("keys");
  }

  const cache = options.cacheDir
    ? createFileQueryCache(options.cacheDir)
    : null;
  const stats: IdentityStats = {
    unmatchedIds: new Set(),
    ambiguousRows: 0,
  };
  const warnings: string[] = [];
  const primaryContext: PrimaryDatasetContext = {
    meta,
    client,
    workspace: workspaceSummary,
    range,
    requestedMetrics,
    allKeys,
    selectedKeys,
    snapshotsByHash,
    identityConfig,
    useKeyFilter,
    keyDimGroups,
    nonKeyGroups,
    concurrency: options.concurrency ?? 4,
    cache,
    refresh: options.refresh ?? false,
    maxChunkDays: options.maxChunkDays,
    dryRun: options.dryRun ?? false,
    stats,
    warnings,
  };

  const primaryMap: Record<string, AnalyticsDatasetResult> = {};
  const dryRun = options.dryRun ?? false;

  for (const primaryName of plan.primary) {
    const spec = DATASET_SPECS[primaryName];
    if (!spec) {
      continue;
    }
    const result = await collectPrimaryDataset(
      primaryName,
      spec,
      primaryContext,
    );
    if (result) {
      primaryMap[primaryName] = result;
    }
  }

  if (dryRun) {
    const allPlans = Object.values(primaryMap).flatMap(
      (dataset) => dataset.plans ?? [],
    );
    const manifest: AnalyticsCollectionManifest = {
      tool: "openrouter-key-manager",
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      workspace: workspaceSummary,
      requestedRange: range,
      actualCoverage: { firstDate: null, lastDate: null },
      chunks: splitAnalyticsRange(range, options.maxChunkDays ?? 30),
      keyFilter,
      ...(options.pattern ? { pattern: options.pattern } : {}),
      keySummary: {
        listed: allKeys.length,
        selected: selectedKeys.length,
        disabled: allKeys.filter((key) => key.disabled).length,
        duplicateNames: duplicateNameKeys(allKeys).size,
        unmatchedKeyIds: [],
        ambiguousNameRows: 0,
      },
      metrics: requestedMetrics,
      datasets: {},
      queryCount: 0,
      apiRequestCount: 0,
      cacheHits: 0,
      queryTimeMs: 0,
      truncated: false,
      warnings: [
        ...new Set([...warnings, "Dry run: no queries were executed."]),
      ],
      outlier: null,
      notes: ["Dry run only; no files were written."],
    };
    return {
      workspace: workspaceSummary,
      range,
      keySnapshots: snapshots,
      datasets: {},
      outlier: null,
      manifest,
      plans: allPlans,
      dryRun: true,
    };
  }

  const derivedContext: DatasetBuildContext = {
    workspace: workspaceSummary,
    identityConfig,
    classificationConfig,
  };
  const allDerived = computeAllDerived(plan, primaryMap, derivedContext);

  const baseFinal: Record<string, AnalyticsDatasetResult> = {};
  for (const name of requestedDatasets) {
    const result = allDerived[name];
    if (!result) {
      continue;
    }
    baseFinal[name] = {
      ...result,
      name,
    };
  }

  let outlier: OutlierDescriptor | null = null;
  let excludingBaseFinal: Record<string, AnalyticsDatasetResult> | undefined;
  let excludingDerivedAll: Record<string, AnalyticsDatasetResult> | undefined;
  const outlierWarnings: string[] = [];
  const outlierStats = emptyExecutionStats();
  const outlierOption = options.outlier ?? "none";
  const outlierMetric = options.outlierMetric ?? "tokens_total";

  if (outlierOption !== "none") {
    const keysDataset = primaryMap.keys;
    if (outlierOption === "auto") {
      if (keysDataset) {
        outlier = detectOutlier(keysDataset.rows, {
          metric: outlierMetric,
          keys: allKeys,
          identityConfig,
        });
      }
    } else {
      outlier = descriptorForExplicitOutlier(
        outlierOption,
        allKeys,
        keysDataset?.rows ?? [],
        outlierMetric,
        identityConfig,
      );
    }
  }

  if (outlier && outlier.keyHashes.length > 0) {
    const excludingPrimary: Record<string, AnalyticsDatasetResult> = {};
    for (const primaryName of plan.primary) {
      const base = primaryMap[primaryName];
      const spec = DATASET_SPECS[primaryName];
      if (!base || !spec) {
        continue;
      }
      if (spec.dimensions.includes("api_key_id")) {
        const excludingRows = base.rows.filter(
          (row) => !rowMatchesOutlier(row, outlier!),
        );
        excludingPrimary[primaryName] = {
          ...base,
          rows: excludingRows,
          columns:
            excludingRows.length > 0
              ? collectRowColumns(excludingRows)
              : base.columns,
          warnings: base.warnings,
        };
      } else {
        const filters: NonNullable<AnalyticsQuery["filters"]> = [
          {
            field: "workspace",
            operator: "eq" as never,
            value: workspace.id,
          },
          {
            field: "api_key_id",
            operator: "in" as never,
            value: outlier.keyHashes,
          } as never,
        ];
        const outlierQuery: AnalyticsQuery = {
          metrics: base.metrics,
          dimensions: spec.dimensions,
          ...(spec.granularity ? { granularity: spec.granularity } : {}),
          filters,
          timeRange: {
            start: parseAnalyticsDate(range.start),
            end: parseAnalyticsDate(range.end),
          },
          limit: spec.limit ?? 10000,
        };
        const outlierResult = await executeAnalyticsQuery({
          client,
          query: outlierQuery,
          meta,
          limit: spec.limit ?? 10000,
          maxChunkDays: options.maxChunkDays,
          concurrency: options.concurrency ?? 4,
          cache,
          refresh: options.refresh ?? false,
        });
        absorbExecution(outlierStats, outlierResult);
        const excludingRows = subtractOutlierRows(
          base.rows,
          outlierResult.rows,
          {
            metrics: base.metrics,
            dimensions: spec.dimensions,
            includeDate: Boolean(spec.granularity),
          },
        );
        excludingPrimary[primaryName] = {
          ...base,
          rows: excludingRows,
          columns:
            excludingRows.length > 0
              ? collectRowColumns(excludingRows)
              : base.columns,
          queryCount: base.queryCount + outlierResult.queryCount,
          apiRequestCount: base.apiRequestCount + outlierResult.apiRequestCount,
          cacheHits: base.cacheHits + outlierResult.cacheHits,
          queryTimeMs: base.queryTimeMs + outlierResult.queryTimeMs,
          truncated: base.truncated || outlierResult.truncated,
          warnings: [...new Set([...base.warnings, ...outlierResult.warnings])],
          coverage: datasetCoverage(excludingRows),
        };
      }
    }
    excludingDerivedAll = computeAllDerived(
      plan,
      excludingPrimary,
      derivedContext,
    );
    excludingBaseFinal = {};
    for (const name of requestedDatasets) {
      const result = excludingDerivedAll[name];
      if (result) {
        excludingBaseFinal[name] = { ...result, name };
      }
    }
  } else if (outlier) {
    outlierWarnings.push(
      `Outlier "${outlier.apiKeyId}" could not be mapped to a current key hash; aggregate excluding-outlier views were not generated.`,
    );
  }

  const baseExcluding = excludingBaseFinal;
  if (options.outDir) {
    for (const [name, result] of Object.entries(baseFinal)) {
      await writeDatasetFiles(options.outDir, name, result.rows, {
        formats: format,
        columns: result.columns,
      });
    }
    if (baseExcluding) {
      for (const [name, result] of Object.entries(baseExcluding)) {
        await writeDatasetFiles(
          options.outDir,
          `${name}-excluding-outlier`,
          result.rows,
          {
            formats: format,
            columns: result.columns,
          },
        );
      }
    }
    const snapshotRows = snapshots as unknown as RawAnalyticsRow[];
    await writeDatasetFiles(options.outDir, "all-keys", snapshotRows, {
      formats: format,
    });
  }

  const primaryDatasets = Object.values(primaryMap);
  const globalWarnings = [
    ...new Set([
      ...warnings,
      ...primaryDatasets.flatMap((dataset) => dataset.warnings),
      ...outlierStats.warnings,
      ...outlierWarnings,
    ]),
  ];
  const totalQueryCount =
    primaryDatasets.reduce((sum, dataset) => sum + dataset.queryCount, 0) +
    outlierStats.queryCount;
  const totalApiRequestCount =
    primaryDatasets.reduce((sum, dataset) => sum + dataset.apiRequestCount, 0) +
    outlierStats.apiRequestCount;
  const totalCacheHits =
    primaryDatasets.reduce((sum, dataset) => sum + dataset.cacheHits, 0) +
    outlierStats.cacheHits;
  const totalQueryTimeMs =
    primaryDatasets.reduce((sum, dataset) => sum + dataset.queryTimeMs, 0) +
    outlierStats.queryTimeMs;
  const truncated =
    primaryDatasets.some((dataset) => dataset.truncated) ||
    outlierStats.truncated;
  const coverage = globalCoverage(primaryDatasets);

  const keysPrimary = primaryMap.keys;
  const reconciliation =
    keysPrimary && requestedMetrics.includes("total_usage")
      ? buildReconciliationReport({
          requestedRange: range,
          firstDate: coverage.firstDate,
          lastDate: coverage.lastDate,
          analyticsSpend: keysPrimary.rows.reduce(
            (sum, row) => sum + sanitizeMetricValue(row.total_usage),
            0,
          ),
          snapshots,
          keysRows: keysPrimary.rows,
          keyModelRows: primaryMap["key-models"]?.rows,
          keyAppRows: primaryMap["key-apps"]?.rows,
          metrics: keysPrimary.metrics,
        })
      : undefined;

  const manifest: AnalyticsCollectionManifest = {
    tool: "openrouter-key-manager",
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    workspace: workspaceSummary,
    requestedRange: range,
    actualCoverage: coverage,
    chunks: splitAnalyticsRange(range, options.maxChunkDays ?? 30),
    keyFilter,
    ...(options.pattern ? { pattern: options.pattern } : {}),
    keySummary: {
      listed: allKeys.length,
      selected: selectedKeys.length,
      disabled: allKeys.filter((key) => key.disabled).length,
      duplicateNames: duplicateNameKeys(allKeys).size,
      unmatchedKeyIds: [...stats.unmatchedIds].sort(),
      ambiguousNameRows: stats.ambiguousRows,
    },
    metrics: requestedMetrics,
    datasets: Object.fromEntries(
      Object.entries(baseFinal).map(([name, result]) => [
        name,
        metadataForDataset(result),
      ]),
    ),
    ...(baseExcluding
      ? {
          excludingOutlierDatasets: Object.fromEntries(
            Object.entries(baseExcluding).map(([name, result]) => [
              name,
              metadataForDataset(result),
            ]),
          ),
        }
      : {}),
    queryCount: totalQueryCount,
    apiRequestCount: totalApiRequestCount,
    cacheHits: totalCacheHits,
    queryTimeMs: totalQueryTimeMs,
    truncated,
    warnings: globalWarnings,
    outlier,
    ...(reconciliation ? { reconciliation } : {}),
    notes: [
      "Ranges are UTC and half-open [start, end). Queries are chunked into <=30-day windows.",
      "Additive metrics are summed across chunks; derived ratios are recomputed after merge.",
      "Workspace filter is explicit; keyFilter=workspace captures historical/deleted keys when resolvable.",
      ...(identityConfig
        ? [
            "Identity overrides/section parsing were applied from the supplied identity config.",
          ]
        : []),
    ],
  };

  if (options.outDir) {
    await writeJsonFile(`${options.outDir}/manifest.json`, manifest);
  }

  return {
    workspace: workspaceSummary,
    range,
    keySnapshots: snapshots,
    datasets: baseFinal,
    ...(baseExcluding ? { excludingOutlierDatasets: baseExcluding } : {}),
    outlier,
    manifest,
    ...(options.outDir ? { outDir: options.outDir } : {}),
  };
}

function globalCoverage(datasets: AnalyticsDatasetResult[]): {
  firstDate: string | null;
  lastDate: string | null;
} {
  const starts = datasets
    .map((dataset) => dataset.coverage.firstDate)
    .filter((value): value is string => Boolean(value))
    .sort();
  const ends = datasets
    .map((dataset) => dataset.coverage.lastDate)
    .filter((value): value is string => Boolean(value))
    .sort();
  return {
    firstDate: starts[0] ?? null,
    lastDate: ends.at(-1) ?? null,
  };
}
