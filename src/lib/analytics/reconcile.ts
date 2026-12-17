import type { RawAnalyticsRow } from "../api-client.js";
import type { KeySnapshot } from "./identity.js";
import { sanitizeMetricValue } from "./normalize.js";
import type { AnalyticsRange } from "./range.js";

export interface ReconciliationCheck {
  checkedKeys: number;
  mismatchedKeys: number;
  maxAbsoluteDelta: number;
}

export interface ReconciliationReport {
  analyticsSpend: number;
  keyMetadataUsage: number;
  keyLimitConsumed: number;
  spendDifferenceVsMetadataUsage: number;
  spendDifferenceVsLimitConsumed: number;
  coverage: {
    requestedStart: string;
    requestedEnd: string;
    firstDate: string | null;
    lastDate: string | null;
    coverageStartsAfterRequestedStart: boolean;
    coverageEndsBeforeRequestedEnd: boolean;
  };
  keyModels?: ReconciliationCheck;
  keyApps?: ReconciliationCheck;
  notes: string[];
}

function keyIdForRow(row: RawAnalyticsRow): string {
  return String(row.keyHash ?? row.api_key_id ?? row.keyName ?? "Unknown");
}

function sumByKey(
  rows: RawAnalyticsRow[],
  metrics: string[],
): Map<string, Record<string, number>> {
  const totals = new Map<string, Record<string, number>>();
  for (const row of rows) {
    const id = keyIdForRow(row);
    const existing =
      totals.get(id) ??
      Object.fromEntries(metrics.map((metric) => [metric, 0]));
    for (const metric of metrics) {
      existing[metric] += sanitizeMetricValue(row[metric]);
    }
    totals.set(id, existing);
  }
  return totals;
}

export function reconcilePerKeyDataset(
  keysRows: RawAnalyticsRow[],
  breakdownRows: RawAnalyticsRow[],
  metrics: string[],
  tolerance: number = 1e-4,
): ReconciliationCheck {
  const keyTotals = sumByKey(keysRows, metrics);
  const breakdownTotals = sumByKey(breakdownRows, metrics);
  const ids = new Set([...keyTotals.keys(), ...breakdownTotals.keys()]);
  let mismatchedKeys = 0;
  let maxAbsoluteDelta = 0;

  for (const id of ids) {
    const expected = keyTotals.get(id);
    const actual = breakdownTotals.get(id);
    let mismatch = false;
    for (const metric of metrics) {
      const delta = Math.abs(
        (expected?.[metric] ?? 0) - (actual?.[metric] ?? 0),
      );
      maxAbsoluteDelta = Math.max(maxAbsoluteDelta, delta);
      if (delta > tolerance) {
        mismatch = true;
      }
    }
    if (mismatch) {
      mismatchedKeys += 1;
    }
  }

  return {
    checkedKeys: ids.size,
    mismatchedKeys,
    maxAbsoluteDelta,
  };
}

export interface ReconcileCollectionInput {
  requestedRange: AnalyticsRange;
  firstDate: string | null;
  lastDate: string | null;
  analyticsSpend: number;
  snapshots: KeySnapshot[];
  keysRows?: RawAnalyticsRow[];
  keyModelRows?: RawAnalyticsRow[];
  keyAppRows?: RawAnalyticsRow[];
  metrics?: string[];
}

export function buildReconciliationReport(
  input: ReconcileCollectionInput,
): ReconciliationReport {
  const keyMetadataUsage = input.snapshots.reduce(
    (sum, snapshot) => sum + snapshot.usage,
    0,
  );
  const keyLimitConsumed = input.snapshots.reduce((sum, snapshot) => {
    if (snapshot.limit === null || snapshot.remaining === null) {
      return sum;
    }
    return sum + (snapshot.limit - snapshot.remaining);
  }, 0);

  const metrics = input.metrics ?? [];
  const keyModels =
    input.keysRows && input.keyModelRows
      ? reconcilePerKeyDataset(input.keysRows, input.keyModelRows, metrics)
      : undefined;
  const keyApps =
    input.keysRows && input.keyAppRows
      ? reconcilePerKeyDataset(input.keysRows, input.keyAppRows, metrics)
      : undefined;

  const firstDate = input.firstDate;
  const lastDate = input.lastDate;
  const requestedStartDate = input.requestedRange.start.slice(0, 10);
  const requestedEndDate = input.requestedRange.end.slice(0, 10);

  return {
    analyticsSpend: input.analyticsSpend,
    keyMetadataUsage,
    keyLimitConsumed,
    spendDifferenceVsMetadataUsage: input.analyticsSpend - keyMetadataUsage,
    spendDifferenceVsLimitConsumed: input.analyticsSpend - keyLimitConsumed,
    coverage: {
      requestedStart: input.requestedRange.start,
      requestedEnd: input.requestedRange.end,
      firstDate,
      lastDate,
      coverageStartsAfterRequestedStart: firstDate
        ? firstDate > requestedStartDate
        : false,
      coverageEndsBeforeRequestedEnd: lastDate
        ? lastDate < requestedEndDate
        : false,
    },
    ...(keyModels ? { keyModels } : {}),
    ...(keyApps ? { keyApps } : {}),
    notes: [
      "Analytics spend covers the requested range; key metadata usage and limit consumption are all-time snapshot values.",
      "Per-key model/app reconciliation checks that grouped additive totals match key totals within floating tolerance.",
    ],
  };
}
