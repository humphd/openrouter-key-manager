import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AnalyticsQuery, RawAnalyticsResult } from "../api-client.js";

export interface QueryCache {
  get(key: string): Promise<RawAnalyticsResult | undefined>;
  set(key: string, value: RawAnalyticsResult): Promise<void>;
}

function stableSerialize(value: unknown): string {
  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableSerialize).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entryValue]) => entryValue !== undefined)
      .sort(([left], [right]) => left.localeCompare(right));
    return `{${entries
      .map(
        ([key, entryValue]) =>
          `${JSON.stringify(key)}:${stableSerialize(entryValue)}`,
      )
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function analyticsCacheKey(
  query: AnalyticsQuery,
  limit?: number,
): string {
  const body = {
    ...query,
    ...(limit !== undefined ? { limit } : {}),
  };
  return createHash("sha256").update(stableSerialize(body)).digest("hex");
}

export function createFileQueryCache(directory: string): QueryCache {
  return {
    async get(key: string): Promise<RawAnalyticsResult | undefined> {
      try {
        const raw = await readFile(join(directory, `${key}.json`), "utf-8");
        const parsed = JSON.parse(raw) as RawAnalyticsResult;
        if (!parsed || !Array.isArray(parsed.data)) {
          return undefined;
        }
        return parsed;
      } catch (error) {
        if (
          error &&
          typeof error === "object" &&
          "code" in error &&
          (error as { code?: string }).code === "ENOENT"
        ) {
          return undefined;
        }
        return undefined;
      }
    },
    async set(key: string, value: RawAnalyticsResult): Promise<void> {
      await mkdir(directory, { recursive: true });
      await writeFile(
        join(directory, `${key}.json`),
        JSON.stringify(value, null, 2),
        "utf-8",
      );
    },
  };
}

export function createMemoryQueryCache(): QueryCache {
  const store = new Map<string, RawAnalyticsResult>();
  return {
    async get(key: string) {
      return store.get(key);
    },
    async set(key: string, value: RawAnalyticsResult) {
      store.set(key, value);
    },
  };
}
