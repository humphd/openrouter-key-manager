import type {
  AnalyticsMetadata,
  AnalyticsQuery,
  RawAnalyticsResult,
  RawAnalyticsRow,
} from "../api-client.js";
import { ApiError, ValidationError } from "../../utils/errors.js";
import { analyticsCacheKey, type QueryCache } from "./cache.js";
import { addDerivedMetricsToRows } from "./derive.js";
import {
  classifyAnalyticsError,
  describeAnalyticsError,
  isPossibleCacheMetric,
  planMetricFamilies,
  type AnalyticsErrorKind,
} from "./errors.js";
import { assertValidAnalyticsQuery, getMetaRateMetrics } from "./meta.js";
import { mergeAnalyticsRows } from "./normalize.js";
import {
  detectDateCoverage,
  parseAnalyticsDate,
  parseAnalyticsRange,
  splitAnalyticsRange,
  splitAnalyticsRangeInHalf,
  type AnalyticsRange,
} from "./range.js";

export interface AnalyticsQueryClient {
  getAnalyticsMeta(): Promise<AnalyticsMetadata>;
  queryAnalytics(query: AnalyticsQuery): Promise<RawAnalyticsResult>;
}

export interface AnalyticsQueryPlan {
  range: AnalyticsRange;
  metrics: string[];
  dimensions: string[];
  granularity?: string;
  filters?: AnalyticsQuery["filters"];
  limit: number;
  groupLimit?: number;
  orderBy?: AnalyticsQuery["orderBy"];
}

export interface ExecuteAnalyticsQueryOptions {
  client: AnalyticsQueryClient;
  query: AnalyticsQuery;
  /**
   * Supply a cached metadata catalog to avoid fetching it. Set to null (or
   * validateMeta: false) to skip metadata validation.
   */
  meta?: AnalyticsMetadata | null;
  validateMeta?: boolean;
  maxChunkDays?: number;
  limit?: number;
  concurrency?: number;
  cache?: QueryCache | null;
  refresh?: boolean;
  maxSplitDepth?: number;
  minSplitWindowMs?: number;
  autoSplitTruncated?: boolean;
  autoDropPossibleCache?: boolean;
  dryRun?: boolean;
}

export interface ExecuteAnalyticsQueryResult {
  range: AnalyticsRange;
  metrics: string[];
  dimensions: string[];
  granularity?: string;
  rows: RawAnalyticsRow[];
  plans: AnalyticsQueryPlan[];
  chunks: AnalyticsRange[];
  queryCount: number;
  apiRequestCount: number;
  cacheHits: number;
  queryTimeMs: number;
  truncated: boolean;
  warnings: string[];
  coverage: { firstDate: string | null; lastDate: string | null };
  dryRun?: boolean;
}

interface QueryResultChunk {
  range: AnalyticsRange;
  metrics: string[];
  result: RawAnalyticsResult;
}

interface WindowExecution {
  chunks: QueryResultChunk[];
  queryCount: number;
  apiRequestCount: number;
  cacheHits: number;
  queryTimeMs: number;
  truncated: boolean;
  warnings: string[];
}

function emptyExecution(): WindowExecution {
  return {
    chunks: [],
    queryCount: 0,
    apiRequestCount: 0,
    cacheHits: 0,
    queryTimeMs: 0,
    truncated: false,
    warnings: [],
  };
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function mergeExecutions(...executions: WindowExecution[]): WindowExecution {
  return {
    chunks: executions.flatMap((execution) => execution.chunks),
    queryCount: executions.reduce(
      (total, execution) => total + execution.queryCount,
      0,
    ),
    apiRequestCount: executions.reduce(
      (total, execution) => total + execution.apiRequestCount,
      0,
    ),
    cacheHits: executions.reduce(
      (total, execution) => total + execution.cacheHits,
      0,
    ),
    queryTimeMs: executions.reduce(
      (total, execution) => total + execution.queryTimeMs,
      0,
    ),
    truncated: executions.some((execution) => execution.truncated),
    warnings: unique(executions.flatMap((execution) => execution.warnings)),
  };
}

/** Fold a discarded query's counters/warnings into an accumulator. */
function absorbDiscarded(execution: WindowExecution): WindowExecution {
  return {
    chunks: [],
    queryCount: execution.queryCount,
    apiRequestCount: execution.apiRequestCount,
    cacheHits: execution.cacheHits,
    queryTimeMs: execution.queryTimeMs,
    truncated: false,
    warnings: execution.warnings,
  };
}

function makeQuery(
  query: AnalyticsQuery,
  metrics: string[],
  range: AnalyticsRange,
  limit: number,
): AnalyticsQuery {
  return {
    ...query,
    metrics,
    timeRange: {
      start: parseAnalyticsDate(range.start, "start date"),
      end: parseAnalyticsDate(range.end, "end date"),
    },
    limit,
  };
}

function enrichError(error: unknown, kind: AnalyticsErrorKind): unknown {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof ApiError) {
    return new ApiError(
      describeAnalyticsError(error.message, kind),
      error.statusCode,
      {
        headers: error.headers,
        retryAfterMs: error.retryAfterMs,
        rateLimitResetAt: error.rateLimitResetAt,
      },
    );
  }
  if (kind !== "unknown") {
    return new Error(describeAnalyticsError(message, kind));
  }
  return error;
}

function splitRangeIfPossible(
  range: AnalyticsRange,
  depth: number,
  options: ExecuteAnalyticsQueryOptions,
): [AnalyticsRange, AnalyticsRange] | null {
  const maxDepth = options.maxSplitDepth ?? 10;
  if (depth >= maxDepth) {
    return null;
  }
  const minWindowMs = options.minSplitWindowMs ?? 60_000;
  const start = parseAnalyticsDate(range.start);
  const end = parseAnalyticsDate(range.end);
  if (end.getTime() - start.getTime() <= minWindowMs) {
    return null;
  }
  return splitAnalyticsRangeInHalf(range);
}

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const limit = Math.max(1, Math.floor(concurrency));
  const results = Array.from({ length: items.length }) as R[];
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) {
        return;
      }
      results[index] = await worker(items[index], index);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => runWorker()),
  );
  return results;
}

export async function executeAnalyticsQuery(
  options: ExecuteAnalyticsQueryOptions,
): Promise<ExecuteAnalyticsQueryResult> {
  const { client, query } = options;
  const orderedDimensions = (query.dimensions ?? []).filter(
    (dimension, index, all) => all.indexOf(dimension) === index,
  );

  const warnings: string[] = [];
  const validateMeta = options.validateMeta !== false && options.meta !== null;
  let meta = options.meta ?? undefined;
  if (meta === undefined && validateMeta) {
    meta = await client.getAnalyticsMeta();
  }
  if (meta && validateMeta) {
    const validation = assertValidAnalyticsQuery(query, meta);
    warnings.push(...validation.warnings);
  }

  if (orderedDimensions.length > 2) {
    throw new ValidationError(
      `Grouping by more than 2 dimensions is not supported: ${orderedDimensions.join(", ")}. Query at most 2 dimensions at a time.`,
    );
  }

  if (!query.timeRange) {
    throw new ValidationError("timeRange is required for analytics queries");
  }
  const range = parseAnalyticsRange(query.timeRange.start, query.timeRange.end);

  const requestedLimit = options.limit ?? query.limit ?? 10000;
  if (!Number.isInteger(requestedLimit) || requestedLimit <= 0) {
    throw new ValidationError("Query limit must be a positive integer");
  }
  if (requestedLimit > 10000) {
    throw new ValidationError(
      `Query limit ${requestedLimit} exceeds the OpenRouter maximum of 10000`,
    );
  }

  const maxChunkDays = options.maxChunkDays ?? 30;
  if (
    !Number.isFinite(maxChunkDays) ||
    maxChunkDays <= 0 ||
    maxChunkDays > 31
  ) {
    throw new ValidationError("maxChunkDays must be between 1 and 31");
  }
  const chunks = splitAnalyticsRange(range, maxChunkDays);

  const familyPlan = planMetricFamilies(query.metrics, orderedDimensions);
  if (familyPlan.errors.length > 0) {
    throw new ValidationError(familyPlan.errors.join("\n"));
  }
  warnings.push(...familyPlan.warnings);

  const plans: AnalyticsQueryPlan[] = [];
  for (const group of familyPlan.groups) {
    for (const chunkRange of chunks) {
      plans.push({
        range: chunkRange,
        metrics: group.metrics,
        dimensions: orderedDimensions,
        granularity: query.granularity,
        filters: query.filters,
        limit: Math.min(requestedLimit, 10000),
        groupLimit: query.groupLimit,
        orderBy: query.orderBy,
      });
    }
  }

  if (options.dryRun) {
    return {
      range,
      metrics: [...query.metrics],
      dimensions: orderedDimensions,
      granularity: query.granularity,
      rows: [],
      plans,
      chunks,
      queryCount: 0,
      apiRequestCount: 0,
      cacheHits: 0,
      queryTimeMs: 0,
      truncated: false,
      warnings: unique(warnings),
      coverage: { firstDate: null, lastDate: null },
      dryRun: true,
    };
  }

  const rateMetrics = meta ? getMetaRateMetrics(meta) : new Set<string>();
  const autoSplitTruncated = options.autoSplitTruncated ?? true;
  const autoDropPossibleCache = options.autoDropPossibleCache ?? true;
  const cache = options.cache ?? null;
  const refresh = options.refresh ?? false;

  async function executeWindow(params: {
    metrics: string[];
    range: AnalyticsRange;
    limit: number;
    depth: number;
  }): Promise<WindowExecution> {
    let currentMetrics = params.metrics;
    let currentLimit = params.limit;
    const discarded = emptyExecution();

    async function recoverTruncated(
      execution: WindowExecution,
    ): Promise<WindowExecution> {
      if (!execution.truncated || !autoSplitTruncated) {
        return execution;
      }

      if (currentLimit < 10000) {
        const retry = await executeWindow({
          metrics: currentMetrics,
          range: params.range,
          limit: 10000,
          depth: params.depth + 1,
        });
        return mergeExecutions(absorbDiscarded(execution), retry);
      }

      const split = splitRangeIfPossible(params.range, params.depth, options);
      if (split) {
        const [first, second] = await Promise.all(
          split.map((range) =>
            executeWindow({
              metrics: currentMetrics,
              range,
              limit: currentLimit,
              depth: params.depth + 1,
            }),
          ),
        );
        return mergeExecutions(absorbDiscarded(execution), first, second);
      }

      return {
        ...execution,
        warnings: [
          ...execution.warnings,
          `Analytics query for metrics [${currentMetrics.join(", ")}] was truncated even after automatic limit/split recovery; results may be incomplete.`,
        ],
      };
    }

    while (true) {
      const body = makeQuery(query, currentMetrics, params.range, currentLimit);
      const cacheKey = analyticsCacheKey(body, currentLimit);
      const cached = cache && !refresh ? await cache.get(cacheKey) : undefined;

      if (cached) {
        const execution: WindowExecution = {
          chunks: [
            {
              range: params.range,
              metrics: currentMetrics,
              result: cached,
            },
          ],
          queryCount: 1,
          apiRequestCount: 0,
          cacheHits: 1,
          queryTimeMs: 0,
          truncated: cached.metadata.truncated,
          warnings: [...cached.warnings],
        };
        const recovered = await recoverTruncated(execution);
        return mergeExecutions(discarded, recovered);
      }

      let result: RawAnalyticsResult;
      try {
        result = await client.queryAnalytics(body);
      } catch (error) {
        discarded.queryCount += 1;
        discarded.apiRequestCount += 1;

        const message = error instanceof Error ? error.message : String(error);
        const kind = classifyAnalyticsError(message);

        if (kind === "possible-cache" && autoDropPossibleCache) {
          const remaining = currentMetrics.filter(
            (metric) => !isPossibleCacheMetric(metric),
          );
          const dropped = currentMetrics.filter(isPossibleCacheMetric);
          if (remaining.length > 0) {
            discarded.warnings.push(
              `OpenRouter rejected possible-cache metric(s) (${dropped.join(", ")}); retried without them.`,
            );
            currentMetrics = remaining;
            continue;
          }
          throw enrichError(error, kind);
        }

        if (kind === "limit-too-large" && currentLimit !== 10000) {
          currentLimit = 10000;
          continue;
        }

        if (kind === "time-range-too-long") {
          const split = splitRangeIfPossible(
            params.range,
            params.depth,
            options,
          );
          if (split) {
            const [first, second] = await Promise.all(
              split.map((range) =>
                executeWindow({
                  metrics: currentMetrics,
                  range,
                  limit: Math.min(currentLimit, 10000),
                  depth: params.depth + 1,
                }),
              ),
            );
            return mergeExecutions(discarded, first, second);
          }
        }

        throw enrichError(error, kind);
      }

      if (cache) {
        await cache.set(cacheKey, result);
      }

      const execution: WindowExecution = {
        chunks: [
          {
            range: params.range,
            metrics: currentMetrics,
            result,
          },
        ],
        queryCount: 1,
        apiRequestCount: 1,
        cacheHits: 0,
        queryTimeMs: result.metadata.queryTimeMs,
        truncated: result.metadata.truncated,
        warnings: [...result.warnings],
      };

      const recovered = await recoverTruncated(execution);
      return mergeExecutions(discarded, recovered);
    }
  }

  const concurrency = options.concurrency ?? 4;
  if (!Number.isFinite(concurrency) || concurrency <= 0) {
    throw new ValidationError("concurrency must be a positive number");
  }

  const executions = await runWithConcurrency(plans, concurrency, (plan) =>
    executeWindow({
      metrics: plan.metrics,
      range: plan.range,
      limit: plan.limit,
      depth: 0,
    }),
  );
  const combined = mergeExecutions(...executions);
  const allRows = combined.chunks.flatMap((chunk) => chunk.result.data);
  const mergeWarnings: string[] = [];
  const merged = mergeAnalyticsRows(allRows, {
    metrics: query.metrics,
    dimensions: orderedDimensions,
    includeDate: Boolean(query.granularity),
    rateMetrics,
    onWarning: (message) => mergeWarnings.push(message),
  });

  const rows = addDerivedMetricsToRows(merged.rows);
  const coverage = detectDateCoverage(rows);

  return {
    range,
    metrics: [...query.metrics],
    dimensions: orderedDimensions,
    granularity: query.granularity,
    rows,
    plans,
    chunks,
    queryCount: combined.queryCount,
    apiRequestCount: combined.apiRequestCount,
    cacheHits: combined.cacheHits,
    queryTimeMs: combined.queryTimeMs,
    truncated: combined.truncated,
    warnings: unique([...warnings, ...combined.warnings, ...mergeWarnings]),
    coverage,
  };
}

export { runWithConcurrency };
