import type { RawAnalyticsRow } from "../api-client.js";
import { mergeAnalyticsRows, sanitizeMetricValue } from "./normalize.js";
import {
  detectDateCoverage,
  getIsoWeekEnd,
  getIsoWeekStart,
  isPartialIsoWeek,
} from "./range.js";

export const DEFAULT_ANALYTICS_METRICS = [
  "request_count",
  "total_usage",
  "tokens_total",
  "tokens_prompt",
  "tokens_completion",
  "reasoning_tokens",
  "cached_tokens",
  "cache_write_tokens",
  "uncached_input_tokens",
  "usage_cache",
  "usage_web",
  "usage_file",
  "usage_upstream",
  "credits_usage",
  "response_cached_count",
] as const;

export const REQUEST_ERROR_METRICS = [
  "total_request_count",
  "gateway_5xx_count",
  "provider_5xx_count",
] as const;

export function addDerivedMetrics(row: RawAnalyticsRow): RawAnalyticsRow {
  const promptTokens = sanitizeMetricValue(row.tokens_prompt);
  const cachedTokens = sanitizeMetricValue(row.cached_tokens);
  const totalTokens = sanitizeMetricValue(row.tokens_total);
  const totalUsage = sanitizeMetricValue(row.total_usage);

  const result: RawAnalyticsRow = { ...row };
  result.cacheHitRate = promptTokens === 0 ? 0 : cachedTokens / promptTokens;
  result.blendedCostPerMillion =
    totalTokens === 0 ? 0 : (totalUsage / totalTokens) * 1_000_000;

  if (
    row.uncached_input_tokens === undefined &&
    (row.tokens_prompt !== undefined || row.cached_tokens !== undefined)
  ) {
    result.uncachedInputTokens = promptTokens - cachedTokens;
  }
  return result;
}

export function addDerivedMetricsToRows(
  rows: RawAnalyticsRow[],
): RawAnalyticsRow[] {
  return rows.map(addDerivedMetrics);
}

export interface GroupAndSumOptions {
  groupBy: string[];
  metrics: string[];
  rateMetrics?: Iterable<string>;
  onWarning?: (message: string) => void;
}

export function groupAndSumRows(
  rows: RawAnalyticsRow[],
  options: GroupAndSumOptions,
): RawAnalyticsRow[] {
  const rateMetrics = new Set(options.rateMetrics ?? []);
  const grouped = new Map<string, RawAnalyticsRow>();
  const warned = new Set<string>();

  for (const row of rows) {
    const key = JSON.stringify(
      options.groupBy.map((field) => row[field] ?? "Unknown"),
    );
    let target = grouped.get(key);
    if (!target) {
      target = {};
      for (const field of options.groupBy) {
        target[field] = row[field] ?? "Unknown";
      }
      for (const metric of options.metrics) {
        target[metric] = 0;
      }
      grouped.set(key, target);
    }

    for (const metric of options.metrics) {
      if (rateMetrics.has(metric)) {
        if (row[metric] !== undefined && row[metric] !== null) {
          if (target[metric] !== 0 && !warned.has(metric)) {
            warned.add(metric);
            options.onWarning?.(
              `Rate metric "${metric}" cannot be summed across groups; last observed value retained.`,
            );
          }
          target[metric] = sanitizeMetricValue(row[metric]);
        }
      } else {
        target[metric] =
          sanitizeMetricValue(target[metric]) +
          sanitizeMetricValue(row[metric]);
      }
    }
  }

  return [...grouped.values()].sort((left, right) =>
    JSON.stringify(options.groupBy.map((field) => left[field])).localeCompare(
      JSON.stringify(options.groupBy.map((field) => right[field])),
    ),
  );
}

export interface WeeklyRollupOptions {
  metrics: string[];
  dimensions?: string[];
  dateField?: string;
  rateMetrics?: Iterable<string>;
  onWarning?: (message: string) => void;
}

export function toWeeklyRows(
  dailyRows: RawAnalyticsRow[],
  options: WeeklyRollupOptions,
): RawAnalyticsRow[] {
  const dateField = options.dateField ?? "date";
  const dimensions = options.dimensions ?? [];
  const lastDate = detectDateCoverage(dailyRows, dateField).lastDate;
  const withWeek = dailyRows.map((row) => {
    const date = String(row[dateField] ?? "").slice(0, 10);
    const weekStart = /^\d{4}-\d{2}-\d{2}$/.test(date)
      ? getIsoWeekStart(date)
      : "Unknown";
    return {
      ...row,
      weekStart,
      weekEnd: weekStart === "Unknown" ? "Unknown" : getIsoWeekEnd(weekStart),
      isPartialWeek: isPartialIsoWeek(weekStart, lastDate),
    };
  });

  const rolled = groupAndSumRows(withWeek, {
    groupBy: ["weekStart", "weekEnd", "isPartialWeek", ...dimensions],
    metrics: options.metrics,
    rateMetrics: options.rateMetrics,
    onWarning: options.onWarning,
  });

  return rolled.map(addDerivedMetrics);
}

export interface CumulativeOptions {
  metrics: string[];
  dateField?: string;
}

export function toCumulativeRows(
  rows: RawAnalyticsRow[],
  options: CumulativeOptions,
): RawAnalyticsRow[] {
  const dateField = options.dateField ?? "date";
  const sorted = [...rows].sort((left, right) =>
    String(left[dateField] ?? "").localeCompare(String(right[dateField] ?? "")),
  );
  const running: Record<string, number> = {};
  for (const metric of options.metrics) {
    running[metric] = 0;
  }

  return sorted.map((row) => {
    const result: RawAnalyticsRow = { ...row };
    for (const metric of options.metrics) {
      running[metric] += sanitizeMetricValue(row[metric]);
      result[`cumulative_${metric}`] = running[metric];
    }
    return result;
  });
}

export interface MetricSummary {
  count: number;
  min: number;
  max: number;
  average: number;
  median: number;
  total: number;
}

export function summarizeValues(values: number[]): MetricSummary {
  const finite = values.filter((value) => Number.isFinite(value));
  if (finite.length === 0) {
    return { count: 0, min: 0, max: 0, average: 0, median: 0, total: 0 };
  }
  const sorted = [...finite].sort((left, right) => left - right);
  const total = sorted.reduce((sum, value) => sum + value, 0);
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 0
      ? (sorted[middle - 1] + sorted[middle]) / 2
      : sorted[middle];
  return {
    count: sorted.length,
    min: sorted[0],
    max: sorted[sorted.length - 1],
    average: total / sorted.length,
    median,
    total,
  };
}

export interface HistogramBucket {
  label: string;
  min: number;
  max: number;
  count: number;
}

export function computeHistogram(
  values: number[],
  bucketCount: number = 5,
): HistogramBucket[] {
  const finite = values.filter((value) => Number.isFinite(value));
  if (finite.length === 0 || bucketCount <= 0) {
    return [];
  }
  const min = Math.min(...finite);
  const max = Math.max(...finite);
  if (min === max) {
    return [
      {
        label: String(min),
        min,
        max,
        count: finite.length,
      },
    ];
  }
  const width = (max - min) / bucketCount;
  const buckets = Array.from({ length: bucketCount }, (_, index) => {
    const bucketMin = min + width * index;
    const bucketMax =
      index === bucketCount - 1 ? max : min + width * (index + 1);
    return {
      label: `${bucketMin.toFixed(2)}–${bucketMax.toFixed(2)}`,
      min: bucketMin,
      max: bucketMax,
      count: 0,
    };
  });

  for (const value of finite) {
    const index =
      value === max
        ? bucketCount - 1
        : Math.min(bucketCount - 1, Math.floor((value - min) / width));
    buckets[index].count += 1;
  }
  return buckets;
}

export interface WeeklyAgentUsage {
  weekStart: string;
  tokens: number;
  activeAgentUsers: number;
  isPartialWeek?: boolean;
}

export interface ProjectionScenario {
  base: "recent3" | "lastFullWeek";
  adoption: number;
  perAgentUserWeeklyTokens: number;
  perStudentTokens: number;
  cohortTokens: number;
  weeks: number;
}

export interface ProjectionOptions {
  weekly: WeeklyAgentUsage[];
  activeStudents: number;
  weeks: number;
  adoptions: number[];
}

export function computeProjectionScenarios(
  options: ProjectionOptions,
): ProjectionScenario[] {
  const fullWeeks = options.weekly.filter(
    (week) =>
      !week.isPartialWeek &&
      week.activeAgentUsers > 0 &&
      Number.isFinite(week.tokens),
  );
  const last = fullWeeks.at(-1);
  const recent = fullWeeks.slice(-3);
  const bases: Array<{
    name: "recent3" | "lastFullWeek";
    rate: number;
  }> = [];

  if (recent.length > 0) {
    const tokens = recent.reduce((sum, week) => sum + week.tokens, 0);
    const users = recent.reduce((sum, week) => sum + week.activeAgentUsers, 0);
    bases.push({
      name: "recent3",
      rate: users === 0 ? 0 : tokens / users,
    });
  }
  if (last) {
    bases.push({
      name: "lastFullWeek",
      rate: last.tokens / last.activeAgentUsers,
    });
  }

  const scenarios: ProjectionScenario[] = [];
  for (const base of bases) {
    for (const adoption of options.adoptions) {
      const perStudentTokens = base.rate * options.weeks * adoption;
      scenarios.push({
        base: base.name,
        adoption,
        perAgentUserWeeklyTokens: base.rate,
        perStudentTokens,
        cohortTokens: perStudentTokens * options.activeStudents,
        weeks: options.weeks,
      });
    }
  }
  return scenarios;
}

export function sumMetricColumns(
  rows: RawAnalyticsRow[],
  metrics: string[],
): Record<string, number> {
  const totals: Record<string, number> = {};
  for (const metric of metrics) {
    totals[metric] = 0;
  }
  for (const row of rows) {
    for (const metric of metrics) {
      totals[metric] += sanitizeMetricValue(row[metric]);
    }
  }
  return totals;
}

export { mergeAnalyticsRows };
