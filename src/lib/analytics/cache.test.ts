import { afterEach, describe, expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AnalyticsQuery, RawAnalyticsResult } from "../api-client.js";
import {
  analyticsCacheKey,
  createFileQueryCache,
  createMemoryQueryCache,
} from "./cache.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const query: AnalyticsQuery = {
  metrics: ["request_count"],
  dimensions: ["model"],
  timeRange: {
    start: new Date("2026-01-01T00:00:00Z"),
    end: new Date("2026-01-02T00:00:00Z"),
  },
  filters: [{ field: "workspace", operator: "eq", value: "ws-1" }],
};

const result: RawAnalyticsResult = {
  data: [{ model: "m", request_count: 1 }],
  metadata: { queryTimeMs: 5, rowCount: 1, truncated: false },
  warnings: [],
};

describe("analytics query cache", () => {
  test("hashes equivalent queries with stable key ordering", () => {
    const reordered: AnalyticsQuery = {
      filters: query.filters,
      timeRange: query.timeRange,
      dimensions: query.dimensions,
      metrics: query.metrics,
    };
    expect(analyticsCacheKey(query, 10000)).toBe(
      analyticsCacheKey(reordered, 10000),
    );
    expect(analyticsCacheKey(query, 10000)).not.toBe(
      analyticsCacheKey(query, 1000),
    );
  });

  test("stores and reloads results in a file cache", async () => {
    const directory = await mkdtemp(join(tmpdir(), "analytics-cache-"));
    tempDirs.push(directory);
    const cache = createFileQueryCache(directory);
    const key = analyticsCacheKey(query);

    expect(await cache.get(key)).toBeUndefined();
    await cache.set(key, result);
    expect(await cache.get(key)).toEqual(result);
  });

  test("stores and reloads results in an in-memory cache", async () => {
    const cache = createMemoryQueryCache();
    expect(await cache.get("missing")).toBeUndefined();
    await cache.set("key", result);
    expect(await cache.get("key")).toEqual(result);
  });
});
