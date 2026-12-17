import { describe, expect, test, vi } from "vitest";
import {
  extractDateValue,
  findDateField,
  mergeAnalyticsRows,
  normalizeDateBucket,
  sanitizeMetricValue,
} from "./normalize.js";

describe("analytics normalization", () => {
  test("finds varying date field names", () => {
    expect(findDateField({ date__day: "2026-09-01" })).toBe("date__day");
    expect(findDateField({ created_at__day: "2026-09-01" })).toBe(
      "created_at__day",
    );
    expect(extractDateValue({ created_at__day: "2026-09-01T12:00:00Z" })).toBe(
      "2026-09-01",
    );
    expect(extractDateValue({})).toBeUndefined();
  });

  test("normalizes date buckets and handles hour granularity", () => {
    expect(normalizeDateBucket("2026-09-01T12:34:00Z", "day")).toBe(
      "2026-09-01",
    );
    expect(normalizeDateBucket("2026-09-01T12:34:00Z", "hour")).toBe(
      "2026-09-01T12:34:00.000Z",
    );
    expect(normalizeDateBucket(null)).toBe("Unknown");
  });

  test("sanitizes strings, nulls, NaNs, and preserves negatives", () => {
    expect(sanitizeMetricValue("12.5")).toBe(12.5);
    expect(sanitizeMetricValue(null)).toBe(0);
    expect(sanitizeMetricValue(undefined)).toBe(0);
    expect(sanitizeMetricValue("not-a-number")).toBe(0);
    expect(sanitizeMetricValue(-0.25)).toBe(-0.25);
  });
});

describe("mergeAnalyticsRows", () => {
  test("sums additive metrics by dimensions and normalized date", () => {
    const result = mergeAnalyticsRows(
      [
        {
          date__day: "2026-09-01",
          api_key_id: "alice",
          app: null,
          request_count: "2",
          total_usage: 0.5,
          tokens_total: null,
        },
        {
          created_at__day: "2026-09-01T10:00:00Z",
          api_key_id: "alice",
          app: null,
          request_count: 3,
          total_usage: -0.25,
          tokens_total: "100",
        },
      ],
      {
        metrics: ["request_count", "total_usage", "tokens_total"],
        dimensions: ["api_key_id", "app"],
        includeDate: true,
      },
    );

    expect(result.rows).toEqual([
      {
        date: "2026-09-01",
        api_key_id: "alice",
        app: "Unknown",
        request_count: 5,
        total_usage: 0.25,
        tokens_total: 100,
      },
    ]);
    expect(result.coverage).toEqual({
      firstDate: "2026-09-01",
      lastDate: "2026-09-01",
    });
  });

  test("keeps separate dates and sorts deterministically", () => {
    const result = mergeAnalyticsRows(
      [
        { date: "2026-09-02", model: "b", request_count: 1 },
        { date: "2026-09-01", model: "a", request_count: 2 },
      ],
      {
        metrics: ["request_count"],
        dimensions: ["model"],
        includeDate: true,
      },
    );
    expect(result.rows.map((row) => [row.date, row.model])).toEqual([
      ["2026-09-01", "a"],
      ["2026-09-02", "b"],
    ]);
  });

  test("never sums rate metrics and warns", () => {
    const onWarning = vi.fn();
    const result = mergeAnalyticsRows(
      [
        { model: "m", avg_latency: 100, request_count: 1 },
        { model: "m", avg_latency: 200, request_count: 2 },
      ],
      {
        metrics: ["avg_latency", "request_count"],
        dimensions: ["model"],
        rateMetrics: ["avg_latency"],
        onWarning,
      },
    );

    expect(result.rows[0]).toMatchObject({
      avg_latency: 200,
      request_count: 3,
    });
    expect(onWarning).toHaveBeenCalledWith(
      expect.stringContaining("cannot be meaningfully summed"),
    );
  });

  test("fills missing additive metrics with zero", () => {
    const result = mergeAnalyticsRows([{ model: "m", request_count: 2 }], {
      metrics: ["request_count", "total_usage"],
      dimensions: ["model"],
    });
    expect(result.rows[0]).toEqual({
      model: "m",
      request_count: 2,
      total_usage: 0,
    });
  });
});
