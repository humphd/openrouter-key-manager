import { describe, expect, test } from "vitest";
import {
  addDateOnlyDays,
  detectDateCoverage,
  formatDateOnly,
  getIsoWeekEnd,
  getIsoWeekStart,
  isPartialIsoWeek,
  parseAnalyticsDate,
  parseAnalyticsRange,
  splitAnalyticsRange,
  splitAnalyticsRangeInHalf,
} from "./range.js";

describe("analytics date parsing", () => {
  test("treats date-only and timezone-less ISO values as UTC", () => {
    expect(parseAnalyticsDate("2026-09-01").toISOString()).toBe(
      "2026-09-01T00:00:00.000Z",
    );
    expect(parseAnalyticsDate("2026-09-01T12:34:56").toISOString()).toBe(
      "2026-09-01T12:34:56.000Z",
    );
    expect(parseAnalyticsDate("2026-09-01T12:34:56-05:00").toISOString()).toBe(
      "2026-09-01T17:34:56.000Z",
    );
  });

  test("rejects invalid dates and reversed ranges", () => {
    expect(() => parseAnalyticsDate("2025-02-30")).toThrow("Invalid");
    expect(() => parseAnalyticsRange("2026-02-01", "2026-01-01")).toThrow(
      "half-open",
    );
  });
});

describe("analytics range chunking", () => {
  test("splits long ranges into contiguous 30-day half-open chunks", () => {
    const chunks = splitAnalyticsRange(
      parseAnalyticsRange("2026-09-01", "2026-12-16"),
      30,
    );

    expect(chunks).toEqual([
      {
        start: "2026-09-01T00:00:00.000Z",
        end: "2026-10-01T00:00:00.000Z",
      },
      {
        start: "2026-10-01T00:00:00.000Z",
        end: "2026-10-31T00:00:00.000Z",
      },
      {
        start: "2026-10-31T00:00:00.000Z",
        end: "2026-11-30T00:00:00.000Z",
      },
      {
        start: "2026-11-30T00:00:00.000Z",
        end: "2026-12-16T00:00:00.000Z",
      },
    ]);

    for (let index = 1; index < chunks.length; index += 1) {
      expect(chunks[index].start).toBe(chunks[index - 1].end);
    }
    expect(chunks.at(-1)?.end).toBe("2026-12-16T00:00:00.000Z");
  });

  test("keeps short ranges as one chunk and handles month/leap boundaries", () => {
    expect(
      splitAnalyticsRange(parseAnalyticsRange("2024-02-20", "2024-03-05"), 30),
    ).toEqual([
      {
        start: "2024-02-20T00:00:00.000Z",
        end: "2024-03-05T00:00:00.000Z",
      },
    ]);
  });

  test("splits a range in half for truncation recovery", () => {
    const split = splitAnalyticsRangeInHalf(
      parseAnalyticsRange("2026-01-01", "2026-01-03"),
    );
    expect(split).toEqual([
      {
        start: "2026-01-01T00:00:00.000Z",
        end: "2026-01-02T00:00:00.000Z",
      },
      {
        start: "2026-01-02T00:00:00.000Z",
        end: "2026-01-03T00:00:00.000Z",
      },
    ]);
    expect(
      splitAnalyticsRangeInHalf({
        start: "2026-01-01T00:00:00Z",
        end: "2026-01-01T00:00:01Z",
      }),
    ).not.toBeNull();
  });
});

describe("ISO week helpers", () => {
  test("starts weeks on Monday UTC and handles Sunday", () => {
    expect(getIsoWeekStart("2026-09-14")).toBe("2026-09-14");
    expect(getIsoWeekStart("2026-09-20")).toBe("2026-09-14");
    expect(getIsoWeekStart("2026-09-21")).toBe("2026-09-21");
    expect(getIsoWeekEnd("2026-09-14")).toBe("2026-09-20");
    expect(addDateOnlyDays("2026-09-14", 7)).toBe("2026-09-21");
  });

  test("detects partial weeks relative to last observed data date", () => {
    expect(isPartialIsoWeek("2026-09-14", "2026-09-18")).toBe(true);
    expect(isPartialIsoWeek("2026-09-14", "2026-09-20")).toBe(false);
    expect(isPartialIsoWeek("2026-09-14", null)).toBe(true);
  });
});

describe("coverage and formatting", () => {
  test("finds first and last dates from rows", () => {
    expect(
      detectDateCoverage([{ date: "2026-09-15" }, { date: "2026-09-13" }, {}]),
    ).toEqual({ firstDate: "2026-09-13", lastDate: "2026-09-15" });
    expect(formatDateOnly("2026-09-14T12:00:00Z")).toBe("2026-09-14");
  });
});
