import { ValidationError } from "../../utils/errors.js";

export interface AnalyticsRange {
  start: string;
  end: string;
}

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_ISO_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;

function formatUtcDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function validateDateOnly(value: string, label: string): Date {
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));

  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() + 1 !== month ||
    parsed.getUTCDate() !== day
  ) {
    throw new ValidationError(`Invalid ${label}: ${value}`);
  }

  return parsed;
}

/**
 * Parse a CLI/API date input into a UTC Date.
 *
 * Date-only inputs are interpreted as UTC midnight. ISO inputs without an
 * explicit timezone are also interpreted as UTC so CLI behavior does not
 * depend on the machine's local timezone.
 */
export function parseAnalyticsDate(
  value: string | Date,
  label: string = "date",
): Date {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new ValidationError(`Invalid ${label}: ${String(value)}`);
    }
    return new Date(value);
  }

  const trimmed = value.trim();
  if (!trimmed) {
    throw new ValidationError(`${label} cannot be empty`);
  }

  if (DATE_ONLY_REGEX.test(trimmed)) {
    return validateDateOnly(trimmed, label);
  }

  const normalized = LOCAL_ISO_REGEX.test(trimmed) ? `${trimmed}Z` : trimmed;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) {
    throw new ValidationError(
      `Invalid ${label}: ${value}. Use YYYY-MM-DD or an ISO 8601 timestamp.`,
    );
  }
  return parsed;
}

export function parseAnalyticsRange(
  startInput: string | Date,
  endInput: string | Date,
  options: { allowEqual?: boolean } = {},
): AnalyticsRange {
  const start = parseAnalyticsDate(startInput, "start date");
  const end = parseAnalyticsDate(endInput, "end date");

  if (!options.allowEqual && end.getTime() <= start.getTime()) {
    throw new ValidationError(
      `End date must be after start date (range is half-open [start, end))`,
    );
  }

  return { start: start.toISOString(), end: end.toISOString() };
}

export function normalizeAnalyticsRange(range: {
  start: string | Date;
  end: string | Date;
}): { start: Date; end: Date } {
  const start = parseAnalyticsDate(range.start, "start date");
  const end = parseAnalyticsDate(range.end, "end date");
  if (end.getTime() <= start.getTime()) {
    throw new ValidationError("End date must be after start date");
  }
  return { start, end };
}

export function addUtcDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

export function addDateOnlyDays(date: string, days: number): string {
  return formatUtcDate(addUtcDays(parseAnalyticsDate(date), days));
}

export function splitAnalyticsRange(
  range: AnalyticsRange,
  maxDays: number = 30,
): AnalyticsRange[] {
  if (!Number.isFinite(maxDays) || maxDays <= 0) {
    throw new ValidationError("maxDays must be a positive number");
  }

  const { start, end } = normalizeAnalyticsRange(range);
  const chunks: AnalyticsRange[] = [];
  let cursor = start;

  while (cursor.getTime() < end.getTime()) {
    const candidate = addUtcDays(cursor, maxDays);
    const chunkEnd = candidate.getTime() > end.getTime() ? end : candidate;
    chunks.push({
      start: cursor.toISOString(),
      end: chunkEnd.toISOString(),
    });
    cursor = chunkEnd;
  }

  return chunks;
}

/** Split a range in half for truncation/limit recovery. */
export function splitAnalyticsRangeInHalf(
  range: AnalyticsRange,
): [AnalyticsRange, AnalyticsRange] | null {
  const { start, end } = normalizeAnalyticsRange(range);
  const midpointMs = start.getTime() + (end.getTime() - start.getTime()) / 2;
  if (
    midpointMs <= start.getTime() ||
    midpointMs >= end.getTime() ||
    midpointMs === start.getTime()
  ) {
    return null;
  }

  const middle = new Date(midpointMs);
  if (
    middle.getTime() <= start.getTime() ||
    middle.getTime() >= end.getTime()
  ) {
    return null;
  }

  return [
    { start: start.toISOString(), end: middle.toISOString() },
    { start: middle.toISOString(), end: end.toISOString() },
  ];
}

/** ISO week start (Monday) in UTC for a YYYY-MM-DD or ISO timestamp. */
export function getIsoWeekStart(dateInput: string | Date): string {
  const date = parseAnalyticsDate(dateInput, "date");
  const day = date.getUTCDay();
  const diff = day === 0 ? -6 : 1 - day;
  const monday = addUtcDays(
    new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
    ),
    diff,
  );
  return formatUtcDate(monday);
}

/** Inclusive Sunday date for an ISO week starting on Monday. */
export function getIsoWeekEnd(weekStart: string): string {
  return addDateOnlyDays(weekStart, 6);
}

export function isPartialIsoWeek(
  weekStart: string,
  lastObservedDate: string | null | undefined,
): boolean {
  if (!lastObservedDate) {
    return true;
  }
  return (
    parseAnalyticsDate(lastObservedDate, "last observed date") <
    parseAnalyticsDate(getIsoWeekEnd(weekStart), "week end")
  );
}

export function detectDateCoverage(
  rows: Array<Record<string, unknown>>,
  dateField: string = "date",
): { firstDate: string | null; lastDate: string | null } {
  const dates: string[] = [];
  for (const row of rows) {
    const value = row[dateField];
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) {
      dates.push(value.slice(0, 10));
    }
  }
  dates.sort();
  return {
    firstDate: dates[0] ?? null,
    lastDate: dates[dates.length - 1] ?? null,
  };
}

export function formatDateOnly(date: Date | string): string {
  if (typeof date === "string" && DATE_ONLY_REGEX.test(date)) {
    return date;
  }
  return formatUtcDate(parseAnalyticsDate(date));
}
