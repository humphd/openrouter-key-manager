import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { RawAnalyticsRow } from "../api-client.js";

export function escapeCsvValue(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  const text = String(value);
  if (
    text.includes(",") ||
    text.includes('"') ||
    text.includes("\n") ||
    text.includes("\r")
  ) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function collectRowColumns(rows: RawAnalyticsRow[]): string[] {
  const columns: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) {
        seen.add(key);
        columns.push(key);
      }
    }
  }
  return columns;
}

export function rowsToCsv(
  rows: RawAnalyticsRow[],
  columns: string[] = collectRowColumns(rows),
): string {
  if (columns.length === 0) {
    return "";
  }
  const lines = [columns.map(escapeCsvValue).join(",")];
  for (const row of rows) {
    lines.push(columns.map((column) => escapeCsvValue(row[column])).join(","));
  }
  return lines.join("\n");
}

export async function writeTextFile(
  filePath: string,
  content: string,
): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, content, "utf-8");
}

export async function writeJsonFile(
  filePath: string,
  value: unknown,
): Promise<void> {
  await writeTextFile(filePath, JSON.stringify(value, null, 2));
}

export async function writeDatasetFiles(
  directory: string,
  name: string,
  rows: RawAnalyticsRow[],
  options: {
    formats?: "json" | "csv" | "both";
    columns?: string[];
  } = {},
): Promise<void> {
  const formats = options.formats ?? "both";
  await mkdir(directory, { recursive: true });
  if (formats === "json" || formats === "both") {
    await writeJsonFile(`${directory}/${name}.json`, rows);
  }
  if (formats === "csv" || formats === "both") {
    const columns = options.columns ?? collectRowColumns(rows);
    await writeTextFile(
      `${directory}/${name}.csv`,
      rowsToCsv(rows, columns) + (columns.length > 0 ? "\n" : ""),
    );
  }
}
