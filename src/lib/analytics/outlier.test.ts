import { describe, expect, test } from "vitest";
import type { ListData } from "@openrouter/sdk/models/operations";
import {
  detectOutlier,
  resolveOutlierSelector,
  subtractOutlierRows,
} from "./outlier.js";

function key(name: string, hash: string): ListData {
  return { name, hash, disabled: false } as ListData;
}

describe("outlier detection and selectors", () => {
  test("detects the highest metric row and resolves identity metadata", () => {
    const rows = [
      { api_key_id: "alice@example.com A", tokens_total: 100, total_usage: 1 },
      { api_key_id: "bob@example.com B", tokens_total: 900, total_usage: 2 },
      { api_key_id: "carol@example.com C", tokens_total: 0, total_usage: 0 },
    ];
    const descriptor = detectOutlier(rows, {
      keys: [
        key("alice@example.com A", "hash-a"),
        key("bob@example.com B", "hash-b"),
      ],
    });

    expect(descriptor).toMatchObject({
      keyHashes: ["hash-b"],
      keyNames: ["bob@example.com B"],
      email: "bob@example.com",
      metric: "tokens_total",
      value: 900,
      total: 1000,
      share: 0.9,
    });
    expect(detectOutlier([{ tokens_total: 0 }])).toBeNull();
  });

  test("resolves selectors by hash, name, and email", () => {
    const keys = [
      key("alice@example.com A", "hash-a"),
      key("alice@example.com A", "hash-a2"),
      key("bob@example.com B", "hash-b"),
    ];
    expect(resolveOutlierSelector("hash-b", keys)).toMatchObject({
      hashes: ["hash-b"],
      emails: ["bob@example.com"],
    });
    expect(resolveOutlierSelector("ALICE@example.com", keys)).toMatchObject({
      hashes: ["hash-a", "hash-a2"],
    });
    expect(resolveOutlierSelector("alice@example.com A", keys)).toMatchObject({
      hashes: ["hash-a", "hash-a2"],
    });
    expect(() => resolveOutlierSelector("missing", keys)).toThrow(
      "No keys matched",
    );
  });
});

describe("outlier subtraction", () => {
  test("subtracts additive metrics by dimensions/date and recomputes derived metrics", () => {
    const base = [
      {
        date: "2026-01-01",
        app: "pi",
        request_count: 10,
        tokens_total: 1000,
        tokens_prompt: 800,
        cached_tokens: 200,
        total_usage: 2,
        cacheHitRate: 0.25,
      },
      {
        date: "2026-01-01",
        app: "other",
        request_count: 5,
        tokens_total: 500,
        tokens_prompt: 400,
        cached_tokens: 100,
        total_usage: 1,
      },
    ];
    const outlier = [
      {
        date: "2026-01-01",
        app: "pi",
        request_count: 4,
        tokens_total: 600,
        tokens_prompt: 400,
        cached_tokens: 100,
        total_usage: 0.5,
      },
    ];

    const result = subtractOutlierRows(base, outlier, {
      metrics: [
        "request_count",
        "tokens_total",
        "tokens_prompt",
        "cached_tokens",
        "total_usage",
      ],
      dimensions: ["app"],
      includeDate: true,
    });

    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({
      date: "2026-01-01",
      app: "pi",
      request_count: 6,
      tokens_total: 400,
      tokens_prompt: 400,
      cached_tokens: 100,
      total_usage: 1.5,
      cacheHitRate: 0.25,
      blendedCostPerMillion: 3750,
    });
    expect(result[1].app).toBe("other");
  });

  test("drops rows that become empty after subtraction", () => {
    const result = subtractOutlierRows(
      [{ model: "m", request_count: 2 }],
      [{ model: "m", request_count: 2 }],
      { metrics: ["request_count"], dimensions: ["model"] },
    );
    expect(result).toEqual([]);
  });
});
