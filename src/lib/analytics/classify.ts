import { readFile } from "node:fs/promises";
import { minimatch } from "minimatch";
import type { RawAnalyticsRow } from "../api-client.js";
import { ValidationError } from "../../utils/errors.js";
import { normalizeDimensionValue } from "./normalize.js";

export interface CodingAgentConfig {
  codingAgents?: string[];
  excludeApps?: string[];
  caseSensitive?: boolean;
}

export const DEFAULT_CODING_AGENT_APPS = [
  "pi",
  "OpenCode",
  "Codex",
  "Claude Code",
];

export type AppCategory = "coding-agent" | "other" | "unknown";

function normalizeText(value: string, caseSensitive: boolean): string {
  const trimmed = value.trim();
  return caseSensitive ? trimmed : trimmed.toLowerCase();
}

function matchesPattern(
  app: string,
  pattern: string,
  caseSensitive: boolean,
): boolean {
  const candidate = normalizeText(app, caseSensitive);
  const trimmedPattern = pattern.trim();

  if (
    trimmedPattern.length > 2 &&
    trimmedPattern.startsWith("/") &&
    trimmedPattern.endsWith("/")
  ) {
    try {
      const flags = caseSensitive ? "" : "i";
      return new RegExp(trimmedPattern.slice(1, -1), flags).test(app);
    } catch {
      return false;
    }
  }

  if (/[*?[\]{}]/.test(trimmedPattern)) {
    return minimatch(candidate, normalizeText(trimmedPattern, caseSensitive), {
      nocase: !caseSensitive,
    });
  }

  return candidate === normalizeText(trimmedPattern, caseSensitive);
}

export function isUnknownApp(app: unknown): boolean {
  if (app === null || app === undefined) {
    return true;
  }
  const text = String(app).trim().toLowerCase();
  return text === "" || text === "unknown" || text === "null";
}

export function classifyApp(
  appInput: unknown,
  config: CodingAgentConfig = {},
): {
  app: string;
  category: AppCategory;
  isCodingAgent: boolean;
  matchedPattern?: string;
} {
  const app = normalizeDimensionValue(appInput);
  if (isUnknownApp(appInput)) {
    return { app: "Unknown", category: "unknown", isCodingAgent: false };
  }

  const caseSensitive = config.caseSensitive ?? false;
  const coderPatterns = config.codingAgents ?? DEFAULT_CODING_AGENT_APPS;
  const exclusions = config.excludeApps ?? [];

  if (
    exclusions.some((pattern) => matchesPattern(app, pattern, caseSensitive))
  ) {
    return { app, category: "other", isCodingAgent: false };
  }

  const matched = coderPatterns.find((pattern) =>
    matchesPattern(app, pattern, caseSensitive),
  );
  if (matched) {
    return {
      app,
      category: "coding-agent",
      isCodingAgent: true,
      matchedPattern: matched,
    };
  }

  return { app, category: "other", isCodingAgent: false };
}

export function annotateCodingAgentRows(
  rows: RawAnalyticsRow[],
  config: CodingAgentConfig = {},
  appField: string = "app",
): RawAnalyticsRow[] {
  return rows.map((row) => {
    const classification = classifyApp(row[appField], config);
    return {
      ...row,
      [appField]: classification.app,
      isCodingAgent: classification.isCodingAgent,
      appCategory: classification.category,
    };
  });
}

export function loadCodingAgentConfig(
  filePath: string,
): Promise<CodingAgentConfig> {
  return readFile(filePath, "utf-8").then((text) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new ValidationError(
        `Invalid classification config JSON in ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new ValidationError("Classification config must be a JSON object");
    }
    const config = parsed as CodingAgentConfig;
    if (
      config.codingAgents !== undefined &&
      (!Array.isArray(config.codingAgents) ||
        config.codingAgents.some((value) => typeof value !== "string"))
    ) {
      throw new ValidationError(
        "codingAgents in classification config must be an array of strings",
      );
    }
    if (
      config.excludeApps !== undefined &&
      (!Array.isArray(config.excludeApps) ||
        config.excludeApps.some((value) => typeof value !== "string"))
    ) {
      throw new ValidationError(
        "excludeApps in classification config must be an array of strings",
      );
    }
    return config;
  });
}
