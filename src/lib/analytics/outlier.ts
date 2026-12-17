import type { ListData } from "@openrouter/sdk/models/operations";
import type { RawAnalyticsRow } from "../api-client.js";
import { ValidationError } from "../../utils/errors.js";
import { addDerivedMetrics } from "./derive.js";
import {
  buildKeyIdentityIndex,
  parseKeyIdentity,
  resolveApiKeyId,
  type KeyIdentityConfig,
} from "./identity.js";
import { normalizeDimensionValue, sanitizeMetricValue } from "./normalize.js";

export interface OutlierDescriptor {
  apiKeyId: string;
  keyHashes: string[];
  keyNames: string[];
  email?: string;
  metric: string;
  value: number;
  total: number;
  share: number;
}

export interface DetectOutlierOptions {
  metric?: string;
  keys?: ListData[];
  identityConfig?: KeyIdentityConfig;
}

export function detectOutlier(
  rows: RawAnalyticsRow[],
  options: DetectOutlierOptions = {},
): OutlierDescriptor | null {
  const metric = options.metric ?? "tokens_total";
  const total = rows.reduce(
    (sum, row) => sum + sanitizeMetricValue(row[metric]),
    0,
  );
  let topRow: RawAnalyticsRow | undefined;
  let topValue = 0;

  for (const row of rows) {
    const value = sanitizeMetricValue(row[metric]);
    if (value > topValue) {
      topValue = value;
      topRow = row;
    }
  }

  if (!topRow || topValue <= 0) {
    return null;
  }

  const apiKeyId = String(
    topRow.keyHash ??
      topRow.key_hash ??
      topRow.api_key_id ??
      topRow.keyName ??
      topRow.key_name ??
      "Unknown",
  );
  const keyHashes = new Set<string>();
  const keyNames = new Set<string>();
  let email: string | undefined;

  if (typeof topRow.keyHash === "string") {
    keyHashes.add(topRow.keyHash);
  }
  if (typeof topRow.key_hash === "string") {
    keyHashes.add(topRow.key_hash);
  }
  if (typeof topRow.keyName === "string") {
    keyNames.add(topRow.keyName);
    email =
      parseKeyIdentity(topRow.keyName, options.identityConfig).email ?? email;
  }

  if (options.keys && options.keys.length > 0) {
    const index = buildKeyIdentityIndex(options.keys);
    const resolution = resolveApiKeyId(
      topRow.keyHash ?? topRow.api_key_id ?? topRow.keyName,
      index,
    );
    for (const key of resolution.keys) {
      keyHashes.add(key.hash);
      keyNames.add(key.name);
      email = parseKeyIdentity(key.name, options.identityConfig).email ?? email;
    }
  }

  return {
    apiKeyId,
    keyHashes: [...keyHashes],
    keyNames: [...keyNames],
    ...(email ? { email } : {}),
    metric,
    value: topValue,
    total,
    share: total === 0 ? 0 : topValue / total,
  };
}

export interface ResolvedOutlierSelector {
  selector: string;
  keys: ListData[];
  hashes: string[];
  emails: string[];
}

export function resolveOutlierSelector(
  selector: string,
  keys: ListData[],
  identityConfig?: KeyIdentityConfig,
): ResolvedOutlierSelector {
  const normalized = selector.trim();
  if (!normalized) {
    throw new ValidationError("Outlier selector cannot be empty");
  }

  const matches = keys.filter((key) => {
    if (key.hash === normalized || key.name === normalized) {
      return true;
    }
    const email = parseKeyIdentity(key.name, identityConfig).email;
    return (
      email !== undefined && email.toLowerCase() === normalized.toLowerCase()
    );
  });

  if (matches.length === 0) {
    throw new ValidationError(
      `No keys matched outlier selector "${selector}". Use a key hash, key name, or email.`,
    );
  }

  const emails = [
    ...new Set(
      matches
        .map((key) => parseKeyIdentity(key.name, identityConfig).email)
        .filter((email): email is string => Boolean(email)),
    ),
  ];

  return {
    selector: normalized,
    keys: matches,
    hashes: matches.map((key) => key.hash),
    emails,
  };
}

export interface SubtractRowsOptions {
  metrics: string[];
  dimensions?: string[];
  includeDate?: boolean;
  dateField?: string;
  dropEmptyRows?: boolean;
}

function rowKey(
  row: RawAnalyticsRow,
  dimensions: string[],
  includeDate: boolean,
  dateField: string,
): string {
  const dimensionValues = dimensions.map((dimension) =>
    normalizeDimensionValue(row[dimension]),
  );
  const date = includeDate
    ? normalizeDimensionValue(row[dateField])
    : undefined;
  return JSON.stringify(
    includeDate ? [date, ...dimensionValues] : dimensionValues,
  );
}

/**
 * Subtract outlier rows from base rows by dimension tuple (and date).
 * Derived fields are recomputed after subtraction; derived values are never
 * subtracted directly.
 */
export function subtractOutlierRows(
  baseRows: RawAnalyticsRow[],
  outlierRows: RawAnalyticsRow[],
  options: SubtractRowsOptions,
): RawAnalyticsRow[] {
  const dimensions = options.dimensions ?? [];
  const includeDate = options.includeDate ?? false;
  const dateField = options.dateField ?? "date";
  const metrics = options.metrics;
  const dropEmptyRows = options.dropEmptyRows ?? true;

  const outlierTotals = new Map<string, Record<string, number>>();
  for (const row of outlierRows) {
    const key = rowKey(row, dimensions, includeDate, dateField);
    const existing =
      outlierTotals.get(key) ??
      Object.fromEntries(metrics.map((metric) => [metric, 0]));
    for (const metric of metrics) {
      existing[metric] += sanitizeMetricValue(row[metric]);
    }
    outlierTotals.set(key, existing);
  }

  const result: RawAnalyticsRow[] = [];
  for (const row of baseRows) {
    const key = rowKey(row, dimensions, includeDate, dateField);
    const outlier = outlierTotals.get(key);
    const next: RawAnalyticsRow = { ...row };
    // Remove stale derived fields before recomputing.
    delete next.cacheHitRate;
    delete next.blendedCostPerMillion;
    delete next.uncachedInputTokens;
    for (const metric of metrics) {
      const value = sanitizeMetricValue(row[metric]) - (outlier?.[metric] ?? 0);
      next[metric] = Math.abs(value) < 1e-12 ? 0 : value;
    }
    if (
      dropEmptyRows &&
      metrics.every((metric) => sanitizeMetricValue(next[metric]) === 0)
    ) {
      continue;
    }
    result.push(addDerivedMetrics(next));
  }

  return result;
}
