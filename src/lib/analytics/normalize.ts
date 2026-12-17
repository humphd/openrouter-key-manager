import type { RawAnalyticsRow } from "../api-client.js";
import { detectDateCoverage } from "./range.js";

const DATE_FIELD_CANDIDATES = [
  "date__day",
  "created_at__day",
  "date__hour",
  "created_at__hour",
  "date__week",
  "created_at__week",
  "date__month",
  "created_at__month",
  "date",
  "created_at",
];

const DATE_FIELD_PATTERN = /^(date|created_at)(__[a-z]+)?$/;

export function findDateField(row: RawAnalyticsRow): string | undefined {
  for (const field of DATE_FIELD_CANDIDATES) {
    if (row[field] !== undefined && row[field] !== null && row[field] !== "") {
      return field;
    }
  }
  const dynamicField = Object.keys(row).find(
    (key) =>
      DATE_FIELD_PATTERN.test(key) &&
      row[key] !== undefined &&
      row[key] !== null &&
      row[key] !== "",
  );
  return dynamicField;
}

export function extractDateValue(row: RawAnalyticsRow): string | undefined {
  const field = findDateField(row);
  if (!field) {
    return undefined;
  }
  return normalizeDateBucket(row[field]);
}

export function normalizeDateBucket(
  value: unknown,
  granularity?: string,
): string {
  if (value === null || value === undefined || value === "") {
    return "Unknown";
  }

  let date: Date | undefined;
  if (value instanceof Date) {
    date = value;
  } else if (typeof value === "number" && Number.isFinite(value)) {
    date = new Date(value);
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return trimmed;
    }
    const normalized =
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(trimmed)
        ? `${trimmed}Z`
        : trimmed;
    const parsed = new Date(normalized);
    if (!Number.isNaN(parsed.getTime())) {
      date = parsed;
    } else {
      return trimmed;
    }
  }

  if (!date || Number.isNaN(date.getTime())) {
    return String(value);
  }

  if (granularity === "hour" || granularity === "minute") {
    return date.toISOString();
  }
  return date.toISOString().slice(0, 10);
}

export function sanitizeMetricValue(value: unknown): number {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : 0;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") {
      return 0;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }
  return 0;
}

export function normalizeDimensionValue(value: unknown): string {
  if (value === null || value === undefined) {
    return "Unknown";
  }
  const text = String(value);
  return text.trim() === "" ? "Unknown" : text;
}

export interface MergeAnalyticsOptions {
  metrics: string[];
  dimensions?: string[];
  includeDate?: boolean;
  dateOutputField?: string;
  rateMetrics?: Iterable<string>;
  onWarning?: (message: string) => void;
}

export interface MergedAnalyticsResult {
  rows: RawAnalyticsRow[];
  coverage: { firstDate: string | null; lastDate: string | null };
}

function compareRows(left: RawAnalyticsRow, right: RawAnalyticsRow): number {
  const leftKey = JSON.stringify(left);
  const rightKey = JSON.stringify(right);
  return leftKey.localeCompare(rightKey);
}

/**
 * Merge rows from multiple chunks/queries.
 *
 * Additive metrics are summed. Rate metrics are never summed; if the same
 * bucket appears more than once, the last observed value is retained and a
 * warning is emitted telling callers to recompute rates from raw numerators
 * and denominators when available.
 */
export function mergeAnalyticsRows(
  rows: RawAnalyticsRow[],
  options: MergeAnalyticsOptions,
): MergedAnalyticsResult {
  const dimensions = options.dimensions ?? [];
  const dateOutputField = options.dateOutputField ?? "date";
  const includeDate = options.includeDate ?? false;
  const rateMetrics = new Set(options.rateMetrics ?? []);
  const buckets = new Map<
    string,
    { row: Record<string, unknown>; count: number; rateSeen: Set<string> }
  >();
  const warnedRateMetrics = new Set<string>();

  for (const rawRow of rows) {
    const dimensionValues = dimensions.map((dimension) =>
      normalizeDimensionValue(rawRow[dimension]),
    );
    const dateValue = includeDate ? extractDateValue(rawRow) : undefined;
    const key = JSON.stringify(
      includeDate
        ? [dateValue ?? "Unknown", ...dimensionValues]
        : dimensionValues,
    );

    let bucket = buckets.get(key);
    if (!bucket) {
      const row: Record<string, unknown> = {};
      if (includeDate) {
        row[dateOutputField] = dateValue ?? "Unknown";
      }
      dimensions.forEach((dimension, index) => {
        row[dimension] = dimensionValues[index];
      });
      for (const metric of options.metrics) {
        const rate = rateMetrics.has(metric);
        row[metric] = rate ? sanitizeMetricValue(rawRow[metric]) : 0;
      }
      bucket = { row, count: 0, rateSeen: new Set() };
      buckets.set(key, bucket);
    }

    for (const metric of options.metrics) {
      if (rateMetrics.has(metric)) {
        if (rawRow[metric] !== undefined && rawRow[metric] !== null) {
          if (bucket.count > 0 && !warnedRateMetrics.has(metric)) {
            warnedRateMetrics.add(metric);
            options.onWarning?.(
              `Rate metric "${metric}" cannot be meaningfully summed across windows; the last observed value was retained. Recompute it from additive numerators/denominators when possible.`,
            );
          }
          bucket.row[metric] = sanitizeMetricValue(rawRow[metric]);
          bucket.rateSeen.add(metric);
        }
      } else {
        bucket.row[metric] =
          (bucket.row[metric] as number) + sanitizeMetricValue(rawRow[metric]);
      }
    }
    bucket.count += 1;
  }

  const mergedRows = [...buckets.values()].map((bucket) => bucket.row);
  mergedRows.sort(compareRows);

  return {
    rows: mergedRows,
    coverage: detectDateCoverage(mergedRows, dateOutputField),
  };
}

export function normalizeAnalyticsRows(
  rows: RawAnalyticsRow[],
  options: {
    metrics: string[];
    dimensions?: string[];
    includeDate?: boolean;
    dateOutputField?: string;
  },
): RawAnalyticsRow[] {
  return mergeAnalyticsRows(rows, options).rows;
}

export function rowMetrics(
  row: RawAnalyticsRow,
  metrics: string[],
): Record<string, number> {
  const result: Record<string, number> = {};
  for (const metric of metrics) {
    result[metric] = sanitizeMetricValue(row[metric]);
  }
  return result;
}
