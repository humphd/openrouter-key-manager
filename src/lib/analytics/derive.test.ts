import { describe, expect, test } from "vitest";
import {
  addDerivedMetrics,
  computeHistogram,
  computeProjectionScenarios,
  groupAndSumRows,
  summarizeValues,
  sumMetricColumns,
  toCumulativeRows,
  toWeeklyRows,
} from "./derive.js";

describe("derived metrics", () => {
  test("computes cache hit rate, blended cost, and uncached input tokens", () => {
    expect(
      addDerivedMetrics({
        request_count: 4,
        total_usage: 0.5,
        tokens_total: 1000,
        tokens_prompt: 800,
        cached_tokens: 200,
      }),
    ).toMatchObject({
      cacheHitRate: 0.25,
      blendedCostPerMillion: 500,
      uncachedInputTokens: 600,
    });
    expect(addDerivedMetrics({}).cacheHitRate).toBe(0);
  });
});

describe("grouping and rolling up rows", () => {
  test("sums additive metrics by group and keeps rate metrics unsummed", () => {
    const rows = groupAndSumRows(
      [
        { model: "a", request_count: 2, avg_latency: 10 },
        { model: "a", request_count: 3, avg_latency: 20 },
        { model: "b", request_count: 1 },
      ],
      {
        groupBy: ["model"],
        metrics: ["request_count", "avg_latency"],
        rateMetrics: ["avg_latency"],
      },
    );
    expect(rows).toEqual([
      { model: "a", request_count: 5, avg_latency: 20 },
      { model: "b", request_count: 1, avg_latency: 0 },
    ]);
  });

  test("computes cumulative rows in date order", () => {
    expect(
      toCumulativeRows(
        [
          { date: "2026-01-02", request_count: 3 },
          { date: "2026-01-01", request_count: 2 },
        ],
        { metrics: ["request_count"] },
      ),
    ).toEqual([
      {
        date: "2026-01-01",
        request_count: 2,
        cumulative_request_count: 2,
      },
      {
        date: "2026-01-02",
        request_count: 3,
        cumulative_request_count: 5,
      },
    ]);
  });

  test("rolls daily rows up to ISO weeks and flags partial weeks", () => {
    const weekly = toWeeklyRows(
      [
        { date: "2026-09-14", request_count: 1, tokens_total: 10 },
        { date: "2026-09-20", request_count: 2, tokens_total: 20 },
        { date: "2026-09-21", request_count: 4, tokens_total: 40 },
        { date: "2026-09-23", request_count: 8, tokens_total: 80 },
      ],
      { metrics: ["request_count", "tokens_total"] },
    );

    expect(weekly).toEqual([
      expect.objectContaining({
        weekStart: "2026-09-14",
        weekEnd: "2026-09-20",
        isPartialWeek: false,
        request_count: 3,
        tokens_total: 30,
      }),
      expect.objectContaining({
        weekStart: "2026-09-21",
        weekEnd: "2026-09-27",
        isPartialWeek: true,
        request_count: 12,
        tokens_total: 120,
      }),
    ]);
  });

  test("sums metric columns", () => {
    expect(
      sumMetricColumns(
        [
          { request_count: 2, total_usage: 1 },
          { request_count: 3, total_usage: 0.5 },
        ],
        ["request_count", "total_usage"],
      ),
    ).toEqual({ request_count: 5, total_usage: 1.5 });
  });
});

describe("distributions and projections", () => {
  test("summarizes values and computes histograms", () => {
    expect(summarizeValues([1, 2, 3, 4])).toEqual({
      count: 4,
      min: 1,
      max: 4,
      average: 2.5,
      median: 2.5,
      total: 10,
    });
    expect(summarizeValues([])).toEqual({
      count: 0,
      min: 0,
      max: 0,
      average: 0,
      median: 0,
      total: 0,
    });

    const histogram = computeHistogram([0, 0, 5, 10], 2);
    expect(histogram.map((bucket) => bucket.count)).toEqual([2, 2]);
    expect(computeHistogram([7], 3)).toEqual([
      { label: "7", min: 7, max: 7, count: 1 },
    ]);
  });

  test("projects cohort usage from full weeks only", () => {
    const scenarios = computeProjectionScenarios({
      weekly: [
        { weekStart: "2026-09-07", tokens: 100, activeAgentUsers: 2 },
        { weekStart: "2026-09-14", tokens: 200, activeAgentUsers: 4 },
        { weekStart: "2026-09-21", tokens: 300, activeAgentUsers: 3 },
        {
          weekStart: "2026-09-28",
          tokens: 999,
          activeAgentUsers: 1,
          isPartialWeek: true,
        },
      ],
      activeStudents: 10,
      weeks: 14,
      adoptions: [0.5, 1],
    });

    const lastFull = scenarios.find(
      (scenario) => scenario.base === "lastFullWeek" && scenario.adoption === 1,
    );
    expect(lastFull).toMatchObject({
      perAgentUserWeeklyTokens: 100,
      perStudentTokens: 1400,
      cohortTokens: 14000,
    });

    const recent = scenarios.find(
      (scenario) => scenario.base === "recent3" && scenario.adoption === 0.5,
    );
    expect(recent?.perAgentUserWeeklyTokens).toBeCloseTo(600 / 9);
    expect(recent?.cohortTokens).toBeCloseTo((600 / 9) * 14 * 0.5 * 10);
  });
});
