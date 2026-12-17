import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ListData } from "@openrouter/sdk/models/operations";
import type { Workspace } from "@openrouter/sdk/models";
import type {
  AnalyticsMetadata,
  AnalyticsQuery,
  RawAnalyticsResult,
} from "../lib/api-client.js";

const mocks = vi.hoisted(() => ({
  listKeys: vi.fn(),
  queryAnalytics: vi.fn(),
  getAnalyticsMeta: vi.fn(),
  resolveWorkspaceRequired: vi.fn(),
}));

vi.mock("../lib/api-client.js", () => ({
  OpenRouterClient: class {
    listKeys = mocks.listKeys;
    queryAnalytics = mocks.queryAnalytics;
    getAnalyticsMeta = mocks.getAnalyticsMeta;
  },
}));

vi.mock("../utils/workspaces.js", () => ({
  resolveWorkspaceRequired: mocks.resolveWorkspaceRequired,
}));

import { analyticsCollect } from "./analytics-collect.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const workspace = {
  id: "workspace-uuid",
  name: "Course Workspace",
  slug: "course-workspace",
} as Workspace;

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
      name: "tokens_completion",
      displayLabel: "Completion",
      displayFormat: "number",
      isRate: false,
    },
    {
      name: "reasoning_tokens",
      displayLabel: "Reasoning",
      displayFormat: "number",
      isRate: false,
    },
    {
      name: "cache_write_tokens",
      displayLabel: "Cache Write",
      displayFormat: "number",
      isRate: false,
    },
    {
      name: "uncached_input_tokens",
      displayLabel: "Uncached Input",
      displayFormat: "number",
      isRate: false,
    },
    {
      name: "usage_cache",
      displayLabel: "Cache Usage",
      displayFormat: "currency",
      isRate: false,
    },
    {
      name: "usage_web",
      displayLabel: "Web Usage",
      displayFormat: "currency",
      isRate: false,
    },
    {
      name: "usage_file",
      displayLabel: "File Usage",
      displayFormat: "currency",
      isRate: false,
    },
    {
      name: "usage_upstream",
      displayLabel: "Upstream Usage",
      displayFormat: "currency",
      isRate: false,
    },
    {
      name: "credits_usage",
      displayLabel: "Credits",
      displayFormat: "currency",
      isRate: false,
    },
    {
      name: "response_cached_count",
      displayLabel: "Cached Responses",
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
      name: "provider_5xx_count",
      displayLabel: "Provider 5xx",
      displayFormat: "number",
      isRate: false,
    },
  ],
  dimensions: [
    { name: "api_key_id", displayLabel: "Key" },
    { name: "model", displayLabel: "Model" },
    { name: "app", displayLabel: "App" },
    { name: "workspace", displayLabel: "Workspace" },
    { name: "skin", displayLabel: "Skin" },
    { name: "origin", displayLabel: "Origin" },
  ],
  granularities: [{ name: "day", displayLabel: "Day" }],
  operators: [
    { name: "eq", valueType: "scalar" },
    { name: "in", valueType: "array" },
  ],
};

function key(name: string, hash: string, disabled: boolean = false): ListData {
  return {
    name,
    label: name,
    hash,
    disabled,
    workspaceId: workspace.id,
    limit: 10,
    limitRemaining: 7,
    limitReset: null,
    usage: 3,
    usageDaily: 1,
    usageWeekly: 1,
    usageMonthly: 3,
    byokUsage: 0,
    byokUsageDaily: 0,
    byokUsageWeekly: 0,
    byokUsageMonthly: 0,
    includeByokInLimit: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: null,
    expiresAt: null,
    lastUsedAt: null,
    creatorUserId: null,
    externalUser: null,
  } as ListData;
}

function rawResult(
  data: Array<Record<string, unknown>>,
  queryTimeMs: number = 2,
): RawAnalyticsResult {
  return {
    data,
    metadata: {
      queryTimeMs,
      rowCount: data.length,
      truncated: false,
    },
    warnings: [],
  };
}

function filtersOf(query: AnalyticsQuery) {
  return query.filters ?? [];
}

function hashFilter(query: AnalyticsQuery): string[] | null {
  const filter = filtersOf(query).find((entry) => entry.field === "api_key_id");
  return filter && Array.isArray(filter.value)
    ? (filter.value as string[])
    : null;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveWorkspaceRequired.mockResolvedValue(workspace);
  mocks.getAnalyticsMeta.mockResolvedValue(meta);
});

describe("analyticsCollect", () => {
  test("collects workspace-wide datasets with derived views, manifest, and files", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "analytics-collect-"));
    tempDirs.push(outDir);
    mocks.listKeys.mockResolvedValue([
      key("alice@example.com S1 2026-01-01", "hash-a"),
      key("bob@example.com S2 2026-01-02", "hash-b"),
    ]);

    mocks.queryAnalytics.mockImplementation(async (query: AnalyticsQuery) => {
      const dims = query.dimensions ?? [];
      const isDaily = Boolean(query.granularity);
      const dimKey = dims.join(",");

      if (dimKey === "api_key_id" && !isDaily) {
        return rawResult([
          {
            api_key_id: "alice@example.com S1 2026-01-01",
            request_count: 3,
            total_usage: 1.5,
            tokens_total: 300,
            tokens_prompt: 200,
            cached_tokens: 50,
          },
          {
            api_key_id: "deleted@example.com Old 2025-09-01",
            request_count: 1,
            total_usage: 0.1,
            tokens_total: 10,
            tokens_prompt: 5,
            cached_tokens: 0,
          },
        ]);
      }
      if (dimKey === "api_key_id,model") {
        return rawResult([
          {
            api_key_id: "alice@example.com S1 2026-01-01",
            model: "m1",
            request_count: 2,
            total_usage: 1,
            tokens_total: 200,
            tokens_prompt: 130,
            cached_tokens: 30,
          },
          {
            api_key_id: "bob@example.com S2 2026-01-02",
            model: "m2",
            request_count: 1,
            total_usage: 0.5,
            tokens_total: 100,
            tokens_prompt: 70,
            cached_tokens: 20,
          },
        ]);
      }
      if (dimKey === "api_key_id,app" && !isDaily) {
        return rawResult([
          {
            api_key_id: "alice@example.com S1 2026-01-01",
            app: "Codex",
            request_count: 2,
            total_usage: 1,
            tokens_total: 200,
            tokens_prompt: 130,
            cached_tokens: 30,
          },
          {
            api_key_id: "alice@example.com S1 2026-01-01",
            app: "Lab Script",
            request_count: 1,
            total_usage: 0.5,
            tokens_total: 100,
            tokens_prompt: 70,
            cached_tokens: 20,
          },
          {
            api_key_id: "bob@example.com S2 2026-01-02",
            app: "Other",
            request_count: 1,
            total_usage: 0.5,
            tokens_total: 100,
            tokens_prompt: 70,
            cached_tokens: 20,
          },
        ]);
      }
      if (dimKey === "app,model") {
        return rawResult([
          {
            app: "Codex",
            model: "m1",
            request_count: 2,
            total_usage: 1,
            tokens_total: 200,
            tokens_prompt: 130,
            cached_tokens: 30,
          },
          {
            app: "Lab Script",
            model: "m2",
            request_count: 1,
            total_usage: 0.5,
            tokens_total: 100,
            tokens_prompt: 70,
            cached_tokens: 20,
          },
        ]);
      }
      if (dims.length === 0 && isDaily) {
        return rawResult([
          {
            date__day: "2026-01-01",
            request_count: 3,
            total_usage: 1.5,
            tokens_total: 300,
            tokens_prompt: 200,
            cached_tokens: 50,
          },
          {
            date__day: "2026-01-02",
            request_count: 1,
            total_usage: 0.1,
            tokens_total: 10,
            tokens_prompt: 5,
            cached_tokens: 0,
          },
        ]);
      }
      if (dimKey === "api_key_id,app" && isDaily) {
        return rawResult([
          {
            created_at__day: "2026-01-01",
            api_key_id: "alice@example.com S1 2026-01-01",
            app: "Codex",
            request_count: 2,
            total_usage: 1,
            tokens_total: 200,
            tokens_prompt: 130,
            cached_tokens: 30,
          },
          {
            created_at__day: "2026-01-01",
            api_key_id: "bob@example.com S2 2026-01-02",
            app: "Other",
            request_count: 1,
            total_usage: 0.5,
            tokens_total: 100,
            tokens_prompt: 70,
            cached_tokens: 20,
          },
        ]);
      }
      return rawResult([]);
    });

    const result = await analyticsCollect({
      provisioningKey: "test-key",
      from: "2026-01-01",
      to: "2026-01-10",
      datasets: [
        "keys",
        "key-models",
        "key-apps",
        "app-models",
        "models",
        "summary",
        "daily",
        "weekly",
        "daily-key-app",
        "weekly-key-app",
        "students",
        "sections",
        "coding-agent-app-models",
        "coding-agent-models",
        "coding-agent-weekly",
      ],
      outDir,
      identityConfig: { sectionPattern: "\\b(S1|S2)\\b" },
    });

    expect(result.workspace).toEqual({
      id: "workspace-uuid",
      name: "Course Workspace",
      slug: "course-workspace",
    });
    expect(
      mocks.queryAnalytics.mock.calls.some(
        ([query]) => hashFilter(query)?.length,
      ),
    ).toBe(false);

    const keysRows = result.datasets.keys.rows;
    expect(keysRows).toHaveLength(2);
    expect(keysRows.find((row) => row.keyHash === "hash-a")).toMatchObject({
      api_key_id: "hash-a",
      keyHash: "hash-a",
      email: "alice@example.com",
      section: "S1",
      request_count: 3,
    });
    expect(
      keysRows.find(
        (row) => row.api_key_id === "deleted@example.com Old 2025-09-01",
      ),
    ).toMatchObject({
      keyHash: null,
      email: "deleted@example.com",
      unmatched: true,
      request_count: 1,
    });

    expect(result.manifest.keySummary).toMatchObject({
      listed: 2,
      selected: 2,
      unmatchedKeyIds: ["deleted@example.com Old 2025-09-01"],
    });
    expect(result.manifest.actualCoverage).toEqual({
      firstDate: "2026-01-01",
      lastDate: "2026-01-02",
    });

    expect(result.datasets.summary.rows[0]).toMatchObject({
      keyCount: 2,
      request_count: 4,
      total_usage: 1.6,
    });
    expect(result.datasets.models.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ model: "m1", tokens_total: 200 }),
        expect.objectContaining({ model: "m2", tokens_total: 100 }),
      ]),
    );
    expect(result.datasets.weekly.rows[0]).toMatchObject({
      weekStart: "2025-12-29",
      isPartialWeek: true,
      request_count: 4,
    });
    expect(result.datasets.students.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          email: "alice@example.com",
          section: "S1",
          topModel: "m1",
          topApp: "Codex",
          codingAgentRequests: 2,
        }),
      ]),
    );
    expect(result.datasets.sections.rows.map((row) => row.section)).toEqual([
      "S1",
      "Unassigned",
    ]);
    expect(result.datasets["coding-agent-models"].rows).toEqual([
      expect.objectContaining({ model: "m1", request_count: 2 }),
    ]);
    expect(result.datasets["coding-agent-weekly"].rows).toEqual([
      expect.objectContaining({
        weekStart: "2025-12-29",
        activeAgentUsers: 1,
        request_count: 2,
      }),
    ]);

    const manifestFile = JSON.parse(
      await readFile(join(outDir, "manifest.json"), "utf-8"),
    );
    expect(manifestFile.workspace.id).toBe("workspace-uuid");
    expect(
      JSON.parse(await readFile(join(outDir, "keys.json"), "utf-8")),
    ).toHaveLength(2);
    expect(await readFile(join(outDir, "keys.csv"), "utf-8")).toContain(
      "hash-a",
    );
    expect(await readFile(join(outDir, "all-keys.json"), "utf-8")).toContain(
      "hash-a",
    );
  });

  test("disambiguates duplicate key names in current-key mode", async () => {
    mocks.listKeys.mockResolvedValue([
      key("dup@example.com S1 2026-01-01", "hash-d1"),
      key("dup@example.com S1 2026-01-01", "hash-d2"),
      key("unique@example.com S2 2026-01-02", "hash-u"),
    ]);

    mocks.queryAnalytics.mockImplementation(async (query: AnalyticsQuery) => {
      const hashes = hashFilter(query) ?? [];
      return rawResult(
        hashes.map((hash) => ({
          api_key_id:
            hash === "hash-u"
              ? "unique@example.com S2 2026-01-02"
              : "dup@example.com S1 2026-01-01",
          request_count: hash === "hash-u" ? 5 : hash === "hash-d1" ? 1 : 2,
          total_usage: 1,
          tokens_total: 100,
          tokens_prompt: 50,
          cached_tokens: 10,
        })),
      );
    });

    const result = await analyticsCollect({
      provisioningKey: "test-key",
      from: "2026-01-01",
      to: "2026-01-02",
      datasets: ["keys"],
      keyFilter: "current",
      outDir: undefined,
    });

    expect(mocks.queryAnalytics).toHaveBeenCalledTimes(3);
    const byHash = Object.fromEntries(
      result.datasets.keys.rows.map((row) => [row.keyHash, row.request_count]),
    );
    expect(byHash).toEqual({
      "hash-d1": 1,
      "hash-d2": 2,
      "hash-u": 5,
    });
    expect(result.datasets.keys.rows.every((row) => !row.ambiguous)).toBe(true);
  });

  test("detects an outlier and writes excluding-outlier views", async () => {
    const outDir = await mkdtemp(join(tmpdir(), "analytics-outlier-"));
    tempDirs.push(outDir);
    mocks.listKeys.mockResolvedValue([
      key("alice@example.com S1 2026-01-01", "hash-a"),
      key("bob@example.com S2 2026-01-02", "hash-b"),
    ]);

    mocks.queryAnalytics.mockImplementation(async (query: AnalyticsQuery) => {
      const dims = query.dimensions ?? [];
      const hashes = hashFilter(query) ?? [];
      const dimKey = dims.join(",");

      if (dimKey === "api_key_id") {
        return rawResult([
          {
            api_key_id: "alice@example.com S1 2026-01-01",
            request_count: 1,
            total_usage: 1,
            tokens_total: 100,
            tokens_prompt: 80,
            cached_tokens: 20,
          },
          {
            api_key_id: "bob@example.com S2 2026-01-02",
            request_count: 2,
            total_usage: 2,
            tokens_total: 900,
            tokens_prompt: 800,
            cached_tokens: 100,
          },
        ]);
      }

      if (dimKey === "app,model") {
        if (hashes.length === 1 && hashes[0] === "hash-b") {
          return rawResult([
            {
              app: "Codex",
              model: "m1",
              request_count: 2,
              total_usage: 2,
              tokens_total: 900,
              tokens_prompt: 800,
              cached_tokens: 100,
            },
          ]);
        }
        return rawResult([
          {
            app: "Codex",
            model: "m1",
            request_count: 2,
            total_usage: 2,
            tokens_total: 900,
            tokens_prompt: 800,
            cached_tokens: 100,
          },
          {
            app: "Other",
            model: "m2",
            request_count: 1,
            total_usage: 1,
            tokens_total: 100,
            tokens_prompt: 80,
            cached_tokens: 20,
          },
        ]);
      }

      return rawResult([]);
    });

    const result = await analyticsCollect({
      provisioningKey: "test-key",
      from: "2026-01-01",
      to: "2026-01-10",
      datasets: ["keys", "app-models", "summary"],
      keyFilter: "current",
      outlier: "auto",
      outDir,
    });

    expect(result.outlier).toMatchObject({
      keyHashes: ["hash-b"],
      email: "bob@example.com",
      metric: "tokens_total",
      value: 900,
    });
    expect(result.excludingOutlierDatasets).toBeDefined();
    expect(result.excludingOutlierDatasets?.["app-models"].rows).toEqual([
      expect.objectContaining({
        app: "Other",
        model: "m2",
        tokens_total: 100,
      }),
    ]);
    expect(result.excludingOutlierDatasets?.summary.rows[0]).toMatchObject({
      keyCount: 1,
      tokens_total: 100,
    });

    await expect(
      readFile(join(outDir, "app-models-excluding-outlier.json"), "utf-8"),
    ).resolves.toContain("Other");
    await expect(
      readFile(join(outDir, "summary-excluding-outlier.csv"), "utf-8"),
    ).resolves.toContain("100");
  });

  test("supports dry-run plans and skips optional datasets missing from metadata", async () => {
    mocks.listKeys.mockResolvedValue([
      key("alice@example.com S1 2026-01-01", "hash-a"),
    ]);
    const metaWithoutOptional = {
      ...meta,
      dimensions: meta.dimensions.filter(
        (dimension) => dimension.name !== "skin",
      ),
    };
    mocks.getAnalyticsMeta.mockResolvedValue(metaWithoutOptional);

    const result = await analyticsCollect({
      provisioningKey: "test-key",
      from: "2026-01-01",
      to: "2026-03-01",
      datasets: ["keys", "skins"],
      dryRun: true,
    });

    expect(mocks.queryAnalytics).not.toHaveBeenCalled();
    expect(result.plans?.length).toBeGreaterThan(0);
    expect(result.manifest.warnings.join(" ")).toContain("Dry run");
    expect(result.manifest.warnings.join(" ")).toContain(
      "Skipping optional dataset",
    );
  });
});
