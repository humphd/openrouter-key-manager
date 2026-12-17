import { describe, expect, test, vi } from "vitest";
import type {
  AnalyticsMetadata,
  AnalyticsQuery,
  RawAnalyticsResult,
} from "../api-client.js";
import { ApiError } from "../../utils/errors.js";
import { createMemoryQueryCache } from "./cache.js";
import { executeAnalyticsQuery } from "./query.js";

const meta: AnalyticsMetadata = {
  metrics: [
    {
      name: "request_count",
      displayLabel: "Requests",
      displayFormat: "number",
      isRate: false,
    },
    {
      name: "total_usage",
      displayLabel: "Spend",
      displayFormat: "currency",
      isRate: false,
    },
    {
      name: "tokens_total",
      displayLabel: "Tokens",
      displayFormat: "number",
      isRate: false,
    },
    {
      name: "tokens_prompt",
      displayLabel: "Prompt",
      displayFormat: "number",
      isRate: false,
    },
    {
      name: "cached_tokens",
      displayLabel: "Cached",
      displayFormat: "number",
      isRate: false,
    },
    {
      name: "total_request_count",
      displayLabel: "Total Requests",
      displayFormat: "number",
      isRate: false,
    },
    {
      name: "gateway_5xx_count",
      displayLabel: "5xx",
      displayFormat: "number",
      isRate: false,
    },
    {
      name: "possible_cached_tokens",
      displayLabel: "Possible Cached",
      displayFormat: "number",
      isRate: false,
    },
    {
      name: "avg_latency",
      displayLabel: "Latency",
      displayFormat: "latency",
      isRate: true,
    },
  ],
  dimensions: [
    { name: "api_key_id", displayLabel: "Key" },
    { name: "model", displayLabel: "Model" },
    { name: "workspace", displayLabel: "Workspace" },
  ],
  granularities: [
    { name: "day", displayLabel: "Day" },
    { name: "hour", displayLabel: "Hour" },
  ],
  operators: [
    { name: "eq", valueType: "scalar" },
    { name: "in", valueType: "array" },
  ],
};

function rawResult(
  data: Array<Record<string, unknown>>,
  options: {
    queryTimeMs?: number;
    truncated?: boolean;
    warnings?: string[];
  } = {},
): RawAnalyticsResult {
  return {
    data,
    metadata: {
      queryTimeMs: options.queryTimeMs ?? 1,
      rowCount: data.length,
      truncated: options.truncated ?? false,
    },
    warnings: options.warnings ?? [],
  };
}

function baseQuery(overrides: Partial<AnalyticsQuery> = {}): AnalyticsQuery {
  return {
    metrics: [
      "request_count",
      "total_usage",
      "tokens_total",
      "tokens_prompt",
      "cached_tokens",
    ],
    dimensions: ["model"],
    timeRange: {
      start: new Date("2026-01-01T00:00:00Z"),
      end: new Date("2026-01-02T00:00:00Z"),
    },
    ...overrides,
  };
}

function makeClient(
  queryAnalytics: (query: AnalyticsQuery) => Promise<RawAnalyticsResult>,
  metadata: AnalyticsMetadata = meta,
) {
  return {
    getAnalyticsMeta: vi.fn().mockResolvedValue(metadata),
    queryAnalytics: vi.fn(queryAnalytics),
  };
}

describe("executeAnalyticsQuery", () => {
  test("chunks long ranges, merges additive metrics, and preserves metadata", async () => {
    const client = makeClient(async () => {
      const call = client.queryAnalytics.mock.calls.length;
      return rawResult(
        [
          {
            date__day: `2026-01-0${call}`,
            model: "openai/test",
            request_count: 1,
            total_usage: 0.5,
            tokens_total: 100,
            tokens_prompt: 80,
            cached_tokens: 20,
          },
        ],
        {
          queryTimeMs: call,
          warnings: call === 1 ? ["resolved warning"] : [],
        },
      );
    });

    const result = await executeAnalyticsQuery({
      client,
      query: baseQuery({
        granularity: "day",
        timeRange: {
          start: new Date("2026-01-01T00:00:00Z"),
          end: new Date("2026-04-01T00:00:00Z"),
        },
      }),
    });

    expect(client.queryAnalytics).toHaveBeenCalledTimes(3);
    expect(
      client.queryAnalytics.mock.calls.map(([query]) => query.limit),
    ).toEqual([10000, 10000, 10000]);
    expect(result.queryCount).toBe(3);
    expect(result.apiRequestCount).toBe(3);
    expect(result.cacheHits).toBe(0);
    expect(result.truncated).toBe(false);
    expect(result.rows).toHaveLength(3);
    expect(result.rows[0]).toMatchObject({
      date: "2026-01-01",
      model: "openai/test",
      cacheHitRate: 0.25,
      blendedCostPerMillion: 5000,
    });
    expect(result.coverage).toEqual({
      firstDate: "2026-01-01",
      lastDate: "2026-01-03",
    });
    expect(result.warnings).toContain("resolved warning");
  });

  test("validates against live metadata before querying", async () => {
    const client = makeClient(async () => rawResult([]));

    await expect(
      executeAnalyticsQuery({
        client,
        query: baseQuery({ metrics: ["not_a_metric"] }),
      }),
    ).rejects.toThrow("Unknown metric");

    expect(client.getAnalyticsMeta).toHaveBeenCalledOnce();
    expect(client.queryAnalytics).not.toHaveBeenCalled();
  });

  test("supports dry-run plans without executing queries", async () => {
    const client = makeClient(async () => rawResult([]));
    const result = await executeAnalyticsQuery({
      client,
      query: baseQuery({
        timeRange: {
          start: new Date("2026-01-01T00:00:00Z"),
          end: new Date("2026-03-01T00:00:00Z"),
        },
      }),
      meta,
      dryRun: true,
    });

    expect(client.queryAnalytics).not.toHaveBeenCalled();
    expect(result.dryRun).toBe(true);
    expect(result.plans).toHaveLength(2);
    expect(result.plans.every((plan) => plan.limit === 10000)).toBe(true);
  });

  test("splits incompatible request/error metrics into separate queries", async () => {
    const client = makeClient(async (query) => {
      if (query.metrics.includes("total_request_count")) {
        return rawResult([{ model: "m", total_request_count: 10 }]);
      }
      return rawResult([{ model: "m", request_count: 4 }]);
    });

    const result = await executeAnalyticsQuery({
      client,
      query: baseQuery({
        metrics: ["request_count", "total_request_count"],
        dimensions: ["model"],
      }),
      meta,
    });

    expect(client.queryAnalytics).toHaveBeenCalledTimes(2);
    expect(result.rows).toEqual([
      expect.objectContaining({
        model: "m",
        request_count: 4,
        total_request_count: 10,
      }),
    ]);
    expect(result.warnings.join(" ")).toContain("split into a separate query");
  });

  test("retries without possible-cache metrics when the API rejects them", async () => {
    const client = makeClient(async (query) => {
      if (query.metrics.includes("possible_cached_tokens")) {
        throw new ApiError(
          "Bad request: possible_cached_tokens is not supported for workspace-scoped management keys",
          400,
        );
      }
      return rawResult([{ model: "m", request_count: 2, cached_tokens: 5 }]);
    });

    const result = await executeAnalyticsQuery({
      client,
      query: baseQuery({
        metrics: ["request_count", "possible_cached_tokens", "cached_tokens"],
        dimensions: ["model"],
      }),
      meta,
    });

    expect(client.queryAnalytics).toHaveBeenCalledTimes(2);
    expect(result.rows[0]).toMatchObject({
      model: "m",
      request_count: 2,
      possible_cached_tokens: 0,
      cached_tokens: 5,
    });
    expect(result.warnings.join(" ")).toContain("possible-cache");
  });

  test("raises a lower requested limit after a limit-too-large error", async () => {
    const client = makeClient(async (query) => {
      if (query.limit !== 10000) {
        throw new ApiError(
          "Bad request: limit: Too big: expected number to be <=10000",
          400,
        );
      }
      return rawResult([{ model: "m", request_count: 1 }]);
    });

    const result = await executeAnalyticsQuery({
      client,
      query: baseQuery({ limit: 500 }),
      meta,
    });

    expect(client.queryAnalytics).toHaveBeenCalledTimes(2);
    expect(result.rows[0].request_count).toBe(1);
  });

  test("splits a window when the API returns time-range-too-long", async () => {
    const client = makeClient(async (query) => {
      const range =
        query.timeRange!.end.getTime() - query.timeRange!.start.getTime();
      if (range > 15 * 24 * 60 * 60 * 1000) {
        throw new ApiError(
          "Bad request: time_range exceeds maximum of 31 days for the requested metrics/dimensions.",
          400,
        );
      }
      return rawResult([{ model: "m", request_count: 1 }]);
    });

    const result = await executeAnalyticsQuery({
      client,
      query: baseQuery({
        timeRange: {
          start: new Date("2026-01-01T00:00:00Z"),
          end: new Date("2026-01-31T00:00:00Z"),
        },
      }),
      meta,
    });

    expect(client.queryAnalytics).toHaveBeenCalledTimes(3);
    expect(result.queryCount).toBe(3);
    expect(result.rows[0].request_count).toBe(2);
  });

  test("recovers from truncation by raising the limit or splitting the window", async () => {
    const limitClient = makeClient(async (query) =>
      rawResult([{ model: "m", request_count: query.limit }], {
        truncated: query.limit !== 10000,
      }),
    );

    const raised = await executeAnalyticsQuery({
      client: limitClient,
      query: baseQuery({ limit: 500 }),
      meta,
    });
    expect(raised.truncated).toBe(false);
    expect(raised.rows[0].request_count).toBe(10000);
    expect(raised.queryCount).toBe(2);

    const splitClient = makeClient(async () => {
      const call = splitClient.queryAnalytics.mock.calls.length;
      return {
        ...rawResult(
          [{ date__day: `2026-01-0${call}`, model: "m", request_count: 1 }],
          {
            truncated: call === 1,
          },
        ),
      };
    });

    const split = await executeAnalyticsQuery({
      client: splitClient,
      query: baseQuery({
        granularity: "day",
        timeRange: {
          start: new Date("2026-01-01T00:00:00Z"),
          end: new Date("2026-01-02T00:00:00Z"),
        },
      }),
      meta,
    });
    expect(split.truncated).toBe(false);
    expect(split.queryCount).toBe(3);
    expect(split.rows).toHaveLength(2);
  });

  test("warns when truncation cannot be recovered and leaves truncated set", async () => {
    const client = makeClient(async () =>
      rawResult([{ model: "m", request_count: 1 }], { truncated: true }),
    );

    const result = await executeAnalyticsQuery({
      client,
      query: baseQuery({
        timeRange: {
          start: new Date("2026-01-01T00:00:00Z"),
          end: new Date("2026-01-01T00:00:30Z"),
        },
      }),
      meta,
    });

    expect(result.truncated).toBe(true);
    expect(result.warnings.join(" ")).toContain("truncated even after");
  });

  test("uses cache on repeat runs and refreshes on demand", async () => {
    const cache = createMemoryQueryCache();
    const client = makeClient(async () =>
      rawResult([{ model: "m", request_count: 7 }]),
    );

    const first = await executeAnalyticsQuery({
      client,
      query: baseQuery(),
      meta,
      cache,
    });
    expect(first.cacheHits).toBe(0);
    expect(first.apiRequestCount).toBe(1);

    const second = await executeAnalyticsQuery({
      client,
      query: baseQuery(),
      meta,
      cache,
    });
    expect(second.cacheHits).toBe(1);
    expect(second.apiRequestCount).toBe(0);
    expect(second.rows[0].request_count).toBe(7);
    expect(client.queryAnalytics).toHaveBeenCalledTimes(1);

    await executeAnalyticsQuery({
      client,
      query: baseQuery(),
      meta,
      cache,
      refresh: true,
    });
    expect(client.queryAnalytics).toHaveBeenCalledTimes(2);
  });

  test("bounds concurrency across chunk queries", async () => {
    let active = 0;
    let maxActive = 0;
    const client = makeClient(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return rawResult([{ model: "m", request_count: 1 }]);
    });

    await executeAnalyticsQuery({
      client,
      query: baseQuery({
        timeRange: {
          start: new Date("2026-01-01T00:00:00Z"),
          end: new Date("2026-05-01T00:00:00Z"),
        },
      }),
      meta,
      concurrency: 2,
    });

    expect(client.queryAnalytics).toHaveBeenCalledTimes(4);
    expect(maxActive).toBeLessThanOrEqual(2);
  });

  test("rejects >2 dimensions and limits above 10000", async () => {
    const client = makeClient(async () => rawResult([]));
    await expect(
      executeAnalyticsQuery({
        client,
        query: baseQuery({ dimensions: ["model", "api_key_id", "workspace"] }),
        meta,
      }),
    ).rejects.toThrow("more than 2 dimensions");
    await expect(
      executeAnalyticsQuery({
        client,
        query: baseQuery({ limit: 20000 }),
        meta,
      }),
    ).rejects.toThrow("exceeds the OpenRouter maximum");
  });
});
