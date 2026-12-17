import { describe, expect, test } from "vitest";
import type { KeySnapshot } from "./identity.js";
import {
  buildReconciliationReport,
  reconcilePerKeyDataset,
} from "./reconcile.js";

function snapshot(overrides: Partial<KeySnapshot> = {}): KeySnapshot {
  return {
    name: "key",
    label: "key",
    hash: "hash-a",
    disabled: false,
    workspaceId: "ws",
    limit: 10,
    remaining: 8,
    limitRemaining: 8,
    limitReset: null,
    usage: 2,
    usageDaily: 0,
    usageWeekly: 0,
    usageMonthly: 0,
    byokUsage: 0,
    byokUsageDaily: 0,
    byokUsageWeekly: 0,
    byokUsageMonthly: 0,
    includeByokInLimit: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: null,
    expiresAt: null,
    lastUsedAt: null,
    creatorUserId: null,
    externalUser: null,
    email: "a@example.com",
    section: null,
    tags: [],
    issuedDate: "2026-01-01",
    ...overrides,
  };
}

describe("analytics reconciliation", () => {
  test("checks per-key breakdown totals within tolerance", () => {
    const keysRows = [
      { keyHash: "hash-a", request_count: 5, tokens_total: 500 },
      { keyHash: "hash-b", request_count: 2, tokens_total: 200 },
    ];
    expect(
      reconcilePerKeyDataset(
        keysRows,
        [
          { keyHash: "hash-a", request_count: 3, tokens_total: 300 },
          { keyHash: "hash-a", request_count: 2, tokens_total: 200 },
          { keyHash: "hash-b", request_count: 2, tokens_total: 199.99999 },
        ],
        ["request_count", "tokens_total"],
      ),
    ).toMatchObject({
      checkedKeys: 2,
      mismatchedKeys: 0,
    });
    expect(
      reconcilePerKeyDataset(
        keysRows,
        [
          { keyHash: "hash-a", request_count: 3, tokens_total: 300 },
          { keyHash: "hash-a", request_count: 2, tokens_total: 200 },
          { keyHash: "hash-b", request_count: 2, tokens_total: 200 },
        ],
        ["request_count", "tokens_total"],
      ).maxAbsoluteDelta,
    ).toBe(0);

    expect(
      reconcilePerKeyDataset(
        keysRows,
        [{ keyHash: "hash-a", request_count: 4, tokens_total: 400 }],
        ["request_count", "tokens_total"],
      ),
    ).toMatchObject({
      checkedKeys: 2,
      mismatchedKeys: 2,
      maxAbsoluteDelta: 200,
    });
  });

  test("builds spend, coverage, and per-key reconciliation report", () => {
    const report = buildReconciliationReport({
      requestedRange: {
        start: "2026-01-01T00:00:00.000Z",
        end: "2026-02-01T00:00:00.000Z",
      },
      firstDate: "2026-01-05",
      lastDate: "2026-01-20",
      analyticsSpend: 3,
      snapshots: [
        snapshot(),
        snapshot({ hash: "hash-b", usage: 1, limit: null, remaining: null }),
      ],
      keysRows: [{ keyHash: "hash-a", total_usage: 3 }],
      keyModelRows: [{ keyHash: "hash-a", total_usage: 3 }],
      metrics: ["total_usage"],
    });

    expect(report).toMatchObject({
      analyticsSpend: 3,
      keyMetadataUsage: 3,
      keyLimitConsumed: 2,
      spendDifferenceVsMetadataUsage: 0,
      spendDifferenceVsLimitConsumed: 1,
      coverage: {
        coverageStartsAfterRequestedStart: true,
        coverageEndsBeforeRequestedEnd: true,
      },
      keyModels: { checkedKeys: 1, mismatchedKeys: 0 },
    });
  });
});
