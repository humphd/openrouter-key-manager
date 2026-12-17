import { afterEach, describe, expect, test, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Workspace } from "@openrouter/sdk/models";

const mocks = vi.hoisted(() => ({
  queryAnalytics: vi.fn(),
  getAnalyticsMeta: vi.fn(),
  resolveWorkspaceRequired: vi.fn(),
}));

vi.mock("../lib/api-client.js", () => ({
  OpenRouterClient: class {
    queryAnalytics = mocks.queryAnalytics;
    getAnalyticsMeta = mocks.getAnalyticsMeta;
  },
}));

vi.mock("../utils/workspaces.js", () => ({
  resolveWorkspaceRequired: mocks.resolveWorkspaceRequired,
}));

import {
  analyticsQuery,
  buildAnalyticsQuery,
  formatAnalyticsQueryAsCsv,
  formatAnalyticsQueryAsJson,
  formatAnalyticsQueryAsTable,
  formatDryRunPlans,
  outputAnalyticsQueryResult,
  parseFilterExpression,
  parseOrderByExpression,
} from "./analytics-query.js";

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
  ],
  dimensions: [
    { name: "api_key_id", displayLabel: "Key" },
    { name: "model", displayLabel: "Model" },
    { name: "workspace", displayLabel: "Workspace" },
  ],
  granularities: [{ name: "day", displayLabel: "Day" }],
  operators: [
    { name: "eq", valueType: "scalar" },
    { name: "in", valueType: "array" },
  ],
};

function rawResult(data: Array<Record<string, unknown>>) {
  return {
    data,
    metadata: { queryTimeMs: 3, rowCount: data.length, truncated: false },
    warnings: [],
  };
}

describe("analytics query parsing", () => {
  test("parses scalar and array filter expressions", () => {
    expect(parseFilterExpression("workspace=eq:ws-1")).toEqual({
      field: "workspace",
      operator: "eq",
      value: "ws-1",
    });
    expect(parseFilterExpression("api_key_id=in:h1,h2")).toEqual({
      field: "api_key_id",
      operator: "in",
      value: ["h1", "h2"],
    });
    expect(
      parseFilterExpression('model=eq:["a","b"]'.replace("eq:", "in:")),
    ).toEqual({
      field: "model",
      operator: "in",
      value: ["a", "b"],
    });
    expect(() => parseFilterExpression("bad-filter")).toThrow("Invalid filter");
    expect(() => parseFilterExpression("api_key_id=in:")).toThrow("value");
  });

  test("parses order-by expressions", () => {
    expect(parseOrderByExpression("total_usage:desc")).toEqual({
      field: "total_usage",
      direction: "desc",
    });
    expect(parseOrderByExpression("request_count")).toEqual({
      field: "request_count",
      direction: "asc",
    });
    expect(() => parseOrderByExpression("x:sideways")).toThrow(
      "Invalid order-by direction",
    );
  });

  test("builds queries with workspace safety filter and CLI overrides", () => {
    const query = buildAnalyticsQuery(
      {
        from: "2026-01-01",
        to: "2026-02-01",
        metrics: "request_count,total_usage",
        dimensions: "model",
        granularity: "day",
        filters: ["model=eq:m1"],
        limit: 500,
        orderBy: "total_usage:desc",
      },
      {},
      workspace.id,
    );

    expect(query.metrics).toEqual(["request_count", "total_usage"]);
    expect(query.dimensions).toEqual(["model"]);
    expect(query.filters).toEqual([
      { field: "workspace", operator: "eq", value: workspace.id },
      { field: "model", operator: "eq", value: "m1" },
    ]);
    expect(query.timeRange?.start.toISOString()).toBe(
      "2026-01-01T00:00:00.000Z",
    );
    expect(query.timeRange?.end.toISOString()).toBe("2026-02-01T00:00:00.000Z");
    expect(query.limit).toBe(500);
    expect(query.orderBy).toEqual({
      field: "total_usage",
      direction: "desc",
    });
  });

  test("rejects missing metrics or custom ranges", () => {
    expect(() =>
      buildAnalyticsQuery({ from: "2026-01-01", to: "2026-01-02" }, {}, "ws"),
    ).toThrow("At least one metric");
    expect(() =>
      buildAnalyticsQuery({ metrics: "request_count" }, {}, "ws"),
    ).toThrow("time range is required");
  });
});

describe("analyticsQuery", () => {
  test("chunks, merges, validates, and returns manifest", async () => {
    mocks.resolveWorkspaceRequired.mockResolvedValue(workspace);
    mocks.getAnalyticsMeta.mockResolvedValue(meta);
    mocks.queryAnalytics.mockImplementation(async (query) =>
      rawResult([
        {
          date__day: "2026-01-01",
          model: "m1",
          request_count: query.timeRange.start.getUTCMonth() === 0 ? 2 : 3,
          total_usage: 1,
          tokens_total: 100,
        },
      ]),
    );

    const result = await analyticsQuery({
      provisioningKey: "test-key",
      from: "2026-01-01",
      to: "2026-03-01",
      metrics: "request_count,total_usage,tokens_total",
      dimensions: "model",
      granularity: "day",
    });

    expect(mocks.resolveWorkspaceRequired).toHaveBeenCalledWith(
      "test-key",
      undefined,
    );
    expect(mocks.queryAnalytics).toHaveBeenCalledTimes(2);
    expect(mocks.queryAnalytics.mock.calls[0][0].filters[0]).toEqual({
      field: "workspace",
      operator: "eq",
      value: "workspace-uuid",
    });
    expect(result.manifest).toMatchObject({
      workspace: {
        id: "workspace-uuid",
        name: "Course Workspace",
        slug: "course-workspace",
      },
      queryCount: 2,
      truncated: false,
    });
    expect(result.manifest.actualCoverage).toEqual({
      firstDate: "2026-01-01",
      lastDate: "2026-01-01",
    });
    expect(result.rows[0]).toMatchObject({
      date: "2026-01-01",
      model: "m1",
      request_count: 4,
      total_usage: 2,
      tokens_total: 200,
    });
  });

  test("loads query JSON files and does not duplicate a workspace filter", async () => {
    const directory = await mkdtemp(join(tmpdir(), "query-file-"));
    tempDirs.push(directory);
    const file = join(directory, "query.json");
    await writeFile(
      file,
      JSON.stringify({
        metrics: ["request_count"],
        dimensions: ["model"],
        filters: [
          { field: "workspace", operator: "eq", value: "workspace-uuid" },
        ],
        timeRange: {
          start: "2026-01-01T00:00:00Z",
          end: "2026-01-02T00:00:00Z",
        },
      }),
    );
    mocks.resolveWorkspaceRequired.mockResolvedValue(workspace);
    mocks.getAnalyticsMeta.mockResolvedValue(meta);
    mocks.queryAnalytics.mockResolvedValue(
      rawResult([{ model: "m1", request_count: 1 }]),
    );

    const result = await analyticsQuery({
      provisioningKey: "test-key",
      query: file,
      workspace: "Course Workspace",
    });

    expect(
      mocks.queryAnalytics.mock.calls[0][0].filters.filter(
        (filter) => filter.field === "workspace",
      ),
    ).toHaveLength(1);
    expect(result.rows[0].model).toBe("m1");
  });

  test("dry-run returns plans without API queries and formats output", async () => {
    mocks.resolveWorkspaceRequired.mockResolvedValue(workspace);
    mocks.getAnalyticsMeta.mockResolvedValue(meta);
    const result = await analyticsQuery({
      provisioningKey: "test-key",
      from: "2026-01-01",
      to: "2026-03-01",
      metrics: "request_count",
      dims: undefined,
      dryRun: true,
    } as never);

    expect(mocks.queryAnalytics).not.toHaveBeenCalled();
    expect(result.dryRun).toBe(true);
    expect(result.manifest.plans).toHaveLength(2);
    expect(formatDryRunPlans(result)).toContain("Query 1");

    const outputPath = join(
      await mkdtemp(join(tmpdir(), "query-output-")),
      "out.json",
    );
    tempDirs.push(join(outputPath, ".."));
    await outputAnalyticsQueryResult(result, "json", outputPath);
    expect(JSON.parse(await readFile(outputPath, "utf-8")).dryRun).toBe(true);
    expect(formatAnalyticsQueryAsJson(result)).toContain('"manifest"');
    expect(formatAnalyticsQueryAsTable(result)).toContain("Dry run");
    expect(formatAnalyticsQueryAsCsv(result)).toContain("request_count");
  });
});
