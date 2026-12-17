import { describe, expect, test } from "vitest";
import type { QueryAnalyticsRequestBody } from "@openrouter/sdk/models/operations";
import {
  classifyAnalyticsError,
  describeAnalyticsError,
  planMetricFamilies,
} from "./errors.js";
import {
  assertValidAnalyticsQuery,
  validateAnalyticsQuery,
  type AnalyticsMeta,
} from "./meta.js";

const meta = {
  metrics: [
    {
      name: "request_count",
      displayLabel: "Requests",
      displayFormat: "number",
      isRate: false,
    },
    {
      name: "total_usage",
      displayLabel: "Usage",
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
    { name: "app", displayLabel: "App" },
    { name: "workspace", displayLabel: "Workspace" },
  ],
  granularities: [
    { name: "day", displayLabel: "Day" },
    { name: "week", displayLabel: "Week" },
  ],
  operators: [
    { name: "eq", valueType: "scalar" },
    { name: "in", valueType: "array" },
  ],
} as AnalyticsMeta;

function query(
  overrides: Partial<QueryAnalyticsRequestBody> = {},
): QueryAnalyticsRequestBody {
  return {
    metrics: ["request_count"],
    dimensions: ["model"],
    timeRange: {
      start: new Date("2026-01-01T00:00:00Z"),
      end: new Date("2026-01-02T00:00:00Z"),
    },
    ...overrides,
  };
}

describe("analytics error classification", () => {
  test.each([
    [
      "Bad request: limit: Too big: expected number to be <=10000",
      "limit-too-large",
    ],
    [
      "Bad request: time_range exceeds maximum of 31 days for the requested metrics/dimensions. Use daily-MV-compatible fields (granularity >= day) for longer ranges.",
      "time-range-too-long",
    ],
    [
      'Bad request: Grouping by more than 2 dimensions is only available for metrics, dimensions and filters served from the activity rollups. Incompatible: dimension "origin", dimension "skin".',
      "too-many-dimensions",
    ],
    [
      'Bad request: total_request_count, gateway_5xx_count, provider_5xx_count can only be combined with each other and the model, api_key_id, api_key_tag, provider, workspace, user dimensions. Incompatible: metric "request_count".',
      "incompatible-metrics",
    ],
    [
      "Bad request: possible_cached_tokens is not supported for workspace-scoped management keys",
      "possible-cache",
    ],
    ["Something else", "unknown"],
  ] as const)("classifies %s", (message, kind) => {
    expect(classifyAnalyticsError(message)).toBe(kind);
  });

  test("adds actionable suggestions", () => {
    expect(describeAnalyticsError("Bad request: limit: Too big")).toContain(
      "<= 10000",
    );
    expect(
      describeAnalyticsError(
        "Bad request: time_range exceeds maximum of 31 days",
      ),
    ).toContain("30-day");
  });
});

describe("metric family planning", () => {
  test("keeps compatible usage metrics together", () => {
    expect(
      planMetricFamilies(["request_count", "total_usage"], ["model"]),
    ).toEqual({
      groups: [{ metrics: ["request_count", "total_usage"], kind: "standard" }],
      errors: [],
      warnings: [],
    });
  });

  test("splits request/error metrics from usage metrics when dimensions allow", () => {
    const plan = planMetricFamilies(
      ["request_count", "total_request_count", "gateway_5xx_count"],
      ["model"],
    );
    expect(plan.errors).toEqual([]);
    expect(plan.groups).toEqual([
      { metrics: ["request_count"], kind: "standard" },
      { metrics: ["total_request_count", "gateway_5xx_count"], kind: "error" },
    ]);
    expect(plan.warnings[0]).toContain("split");
  });

  test("reports incompatible dimensions for request/error metrics", () => {
    expect(
      planMetricFamilies(["total_request_count"], ["app"]).errors[0],
    ).toContain("cannot be grouped by");
    expect(
      planMetricFamilies(["request_count", "total_request_count"], ["app"])
        .errors[0],
    ).toContain("incompatible");
  });
});

describe("metadata validation", () => {
  test("accepts valid queries and warns about possible-cache metrics", () => {
    const result = validateAnalyticsQuery(
      query({ metrics: ["possible_cached_tokens"] }),
      meta,
    );
    expect(result.errors).toEqual([]);
    expect(result.warnings.join(" ")).toContain("possible-cache");
  });

  test("reports unknown metrics, dimensions, granularity, operators, and field/value mismatches", () => {
    const result = validateAnalyticsQuery(
      query({
        metrics: ["does_not_exist"],
        dimensions: ["model", "app", "origin"],
        granularity: "minute",
        filters: [
          { field: "workspace", operator: "in", value: "not-array" },
          { field: "bad_field", operator: "eq", value: "x" },
        ],
        limit: 10001,
      }),
      meta,
    );

    const text = result.errors.join("\n");
    expect(text).toContain("Unknown metric");
    expect(text).toContain("Unknown dimension");
    expect(text).toContain("more than 2 dimensions");
    expect(text).toContain("Unsupported granularity");
    expect(text).toContain("Unknown filter field");
    expect(text).toContain("expects an array");
    expect(text).toContain("exceeds the OpenRouter maximum");
  });

  test("throws ValidationError when asserted", () => {
    expect(() =>
      assertValidAnalyticsQuery(query({ metrics: ["nope"] }), meta),
    ).toThrow("Unknown metric");
  });

  test("accepts compatible error metric query", () => {
    expect(
      assertValidAnalyticsQuery(
        query({
          metrics: ["total_request_count", "gateway_5xx_count"],
          dimensions: ["model"],
        }),
        meta,
      ).errors,
    ).toEqual([]);
  });
});
