import { describe, expect, test } from "vitest";
import type { AnalyticsCollectResult } from "../../commands/analytics-collect.js";
import type { KeySnapshot } from "./identity.js";
import { collectIdentifiers, verifyAnonymizedOutput } from "./anonymize.js";
import {
  buildAnalyticsReportData,
  renderAnalyticsReportHtml,
} from "./report.js";

function snapshot(name: string, hash: string, email: string): KeySnapshot {
  return {
    name,
    label: name,
    hash,
    disabled: false,
    workspaceId: "ws",
    limit: 10,
    remaining: 8,
    limitRemaining: 8,
    limitReset: null,
    usage: 2,
    usageDaily: 1,
    usageWeekly: 1,
    usageMonthly: 2,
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
    email,
    section: "S1",
    tags: ["S1"],
    issuedDate: "2026-01-01",
  };
}

const metrics = [
  "request_count",
  "total_usage",
  "tokens_total",
  "tokens_prompt",
  "cached_tokens",
];

function dataset(
  name: string,
  rows: Array<Record<string, unknown>>,
  dimensions: string[] = [],
) {
  return {
    name,
    rows,
    columns: Object.keys(rows[0] ?? {}),
    metrics,
    dimensions,
    queryCount: 1,
    apiRequestCount: 1,
    cacheHits: 0,
    queryTimeMs: 10,
    truncated: false,
    warnings: [],
    coverage: { firstDate: "2026-01-01", lastDate: "2026-01-14" },
  };
}

const collection = {
  workspace: { id: "ws", name: "Course Workspace", slug: "course-workspace" },
  range: {
    start: "2026-01-01T00:00:00.000Z",
    end: "2026-01-15T00:00:00.000Z",
  },
  keySnapshots: [
    snapshot("alice@example.com S1 2026-01-01", "hash-a", "alice@example.com"),
    snapshot("bob@example.com S2 2026-01-01", "hash-b", "bob@example.com"),
  ],
  datasets: {
    summary: dataset("summary", [
      {
        workspaceId: "ws",
        workspaceName: "Course Workspace",
        keyCount: 2,
        keysWithUsage: 2,
        request_count: 10,
        total_usage: 5,
        tokens_total: 1000,
        tokens_prompt: 800,
        cached_tokens: 200,
        cacheHitRate: 0.25,
        blendedCostPerMillion: 5000,
      },
    ]),
    keys: dataset(
      "keys",
      [
        {
          api_key_id: "hash-a",
          keyHash: "hash-a",
          keyName: "alice@example.com S1 2026-01-01",
          email: "alice@example.com",
          section: "S1",
          request_count: 4,
          total_usage: 2,
          tokens_total: 400,
          tokens_prompt: 320,
          cached_tokens: 80,
          hasUsage: true,
        },
        {
          api_key_id: "hash-b",
          keyHash: "hash-b",
          keyName: "bob@example.com S2 2026-01-01",
          email: "bob@example.com",
          section: "S2",
          request_count: 6,
          total_usage: 3,
          tokens_total: 600,
          tokens_prompt: 480,
          cached_tokens: 120,
        },
      ],
      ["api_key_id"],
    ),
    students: dataset(
      "students",
      [
        {
          student: "alice@example.com",
          email: "alice@example.com",
          section: "S1",
          keyCount: 1,
          request_count: 4,
          total_usage: 2,
          tokens_total: 400,
          tokens_prompt: 320,
          cached_tokens: 80,
          topModel: "m1",
          topApp: "Codex",
          hasUsage: true,
        },
        {
          student: "bob@example.com",
          email: "bob@example.com",
          section: "S2",
          keyCount: 1,
          request_count: 6,
          total_usage: 3,
          tokens_total: 600,
          tokens_prompt: 480,
          cached_tokens: 120,
          topModel: "m2",
          topApp: "Lab Script",
          hasUsage: true,
        },
      ],
      ["student"],
    ),
    weekly: dataset(
      "weekly",
      [
        {
          weekStart: "2026-01-05",
          weekEnd: "2026-01-11",
          isPartialWeek: false,
          request_count: 6,
          total_usage: 3,
          tokens_total: 600,
          tokens_prompt: 480,
          cached_tokens: 120,
        },
        {
          weekStart: "2026-01-12",
          weekEnd: "2026-01-18",
          isPartialWeek: true,
          request_count: 4,
          total_usage: 2,
          tokens_total: 400,
          tokens_prompt: 320,
          cached_tokens: 80,
        },
      ],
      ["weekStart"],
    ),
    models: dataset(
      "models",
      [
        {
          model: "m1",
          request_count: 6,
          total_usage: 3,
          tokens_total: 700,
          tokens_prompt: 560,
          cached_tokens: 140,
          cacheHitRate: 0.25,
          blendedCostPerMillion: 4285.714,
        },
        {
          model: "m2",
          request_count: 4,
          total_usage: 2,
          tokens_total: 300,
          tokens_prompt: 240,
          cached_tokens: 60,
          cacheHitRate: 0.25,
          blendedCostPerMillion: 6666.667,
        },
      ],
      ["model"],
    ),
    apps: dataset(
      "apps",
      [
        {
          app: "Codex",
          request_count: 5,
          total_usage: 2.5,
          tokens_total: 600,
          tokens_prompt: 480,
          cached_tokens: 120,
        },
        {
          app: "Lab Script",
          request_count: 3,
          total_usage: 2,
          tokens_total: 300,
          tokens_prompt: 240,
          cached_tokens: 60,
        },
        {
          app: "Unknown",
          request_count: 2,
          total_usage: 0.5,
          tokens_total: 100,
          tokens_prompt: 80,
          cached_tokens: 20,
        },
      ],
      ["app"],
    ),
    sections: dataset(
      "sections",
      [
        {
          section: "S1",
          studentCount: 1,
          activeStudentCount: 1,
          keyCount: 1,
          request_count: 4,
          total_usage: 2,
          tokens_total: 400,
          tokens_prompt: 320,
          cached_tokens: 80,
        },
      ],
      ["section"],
    ),
    "coding-agent-weekly": dataset(
      "coding-agent-weekly",
      [
        {
          weekStart: "2026-01-05",
          weekEnd: "2026-01-11",
          isPartialWeek: false,
          activeAgentUsers: 1,
          request_count: 2,
          total_usage: 1,
          tokens_total: 100,
          tokens_prompt: 80,
          cached_tokens: 20,
        },
        {
          weekStart: "2026-01-12",
          weekEnd: "2026-01-18",
          isPartialWeek: true,
          activeAgentUsers: 2,
          request_count: 3,
          total_usage: 1.5,
          tokens_total: 200,
          tokens_prompt: 160,
          cached_tokens: 40,
        },
      ],
      ["weekStart"],
    ),
  },
  excludingOutlierDatasets: {
    summary: dataset("summary", [
      {
        workspaceId: "ws",
        workspaceName: "Course Workspace",
        keyCount: 1,
        keysWithUsage: 1,
        request_count: 4,
        total_usage: 2,
        tokens_total: 400,
        tokens_prompt: 320,
        cached_tokens: 80,
        cacheHitRate: 0.25,
        blendedCostPerMillion: 5000,
      },
    ]),
  },
  outlier: {
    apiKeyId: "hash-b",
    keyHashes: ["hash-b"],
    keyNames: ["bob@example.com S2 2026-01-01"],
    email: "bob@example.com",
    metric: "tokens_total",
    value: 600,
    total: 1000,
    share: 0.6,
  },
  manifest: {
    actualCoverage: { firstDate: "2026-01-01", lastDate: "2026-01-14" },
    notes: ["Additive metrics are summed across chunks."],
  },
} as unknown as AnalyticsCollectResult;

describe("analytics report data", () => {
  test("builds summaries, category totals, distributions, outlier comparison, and projections", () => {
    const data = buildAnalyticsReportData(collection, {});
    expect(data.summary.request_count).toBe(10);
    expect(data.appCategoryTotals["coding-agent"]).toMatchObject({
      requests: 5,
      tokens: 600,
      spend: 2.5,
    });
    expect(data.appCategoryTotals.unknown.tokens).toBe(100);
    expect(data.distributions[0]).toMatchObject({
      entity: "student",
      metric: "tokens_total",
    });
    expect(data.distributions[0].summary).toMatchObject({
      min: 400,
      max: 600,
      median: 500,
    });
    expect(data.outlierComparison).toEqual([
      { metric: "request_count", withOutlier: 10, withoutOutlier: 4 },
      { metric: "total_usage", withOutlier: 5, withoutOutlier: 2 },
      { metric: "tokens_total", withOutlier: 1000, withoutOutlier: 400 },
    ]);
    expect(data.projections.length).toBeGreaterThan(0);
    expect(
      data.projections.some(
        (scenario) =>
          scenario.base === "lastFullWeek" && scenario.adoption === 0.5,
      ),
    ).toBe(true);
  });

  test("uses excluding-outlier datasets when requested", () => {
    const data = buildAnalyticsReportData(collection, {
      excludeOutlier: true,
    });
    expect(data.summary.request_count).toBe(4);
    expect(data.summary.total_usage).toBe(2);
  });
});

describe("analytics report HTML", () => {
  test("renders charts, tables, themes, and comparisons", () => {
    const data = buildAnalyticsReportData(collection, {});
    const html = renderAnalyticsReportHtml(data, {
      theme: "dark",
      generatedAt: new Date("2026-01-15T00:00:00Z"),
    });
    expect(html).toContain('data-theme="dark"');
    expect(html).toContain("OpenRouter Analytics Report");
    expect(html).toContain("Weekly tokens");
    expect(html).toContain("<svg");
    expect(html).toContain("bob@example.com");
    expect(html).toContain("Outlier comparison");
    expect(html).toContain("Projection scenarios");
    expect(html).toContain("Section rollup");
    expect(html).toContain("Student rollup");
    expect(html).toContain("Coding-agent vs other usage");
  });

  test("anonymized report omits identifiers and individual rows and passes verification", () => {
    const data = buildAnalyticsReportData(collection, {});
    const html = renderAnalyticsReportHtml(data, {
      anonymize: true,
      theme: "auto",
      generatedAt: new Date("2026-01-15T00:00:00Z"),
    });
    const identifiers = collectIdentifiers(collection.keySnapshots, [
      collection.outlier!.apiKeyId,
      collection.outlier!.email!,
      ...collection.outlier!.keyNames,
    ]);
    expect(html).toContain("Anonymized");
    expect(html).toContain("Omitted in anonymized mode");
    expect(html).not.toContain("alice@example.com");
    expect(html).not.toContain("bob@example.com");
    expect(html).not.toContain("hash-a");
    expect(verifyAnonymizedOutput(html, identifiers)).toEqual({
      safe: true,
      findings: [],
    });
    expect(html).toContain("Outlier comparison");
    expect(html).not.toContain("Outlier: bob@example.com");
  });

  test("supports disabling individual rows without anonymizing", () => {
    const data = buildAnalyticsReportData(collection, {});
    const html = renderAnalyticsReportHtml(data, {
      includeIndividualRows: false,
    });
    expect(html).toContain("Individual rows were disabled");
    expect(html).not.toContain("Student rollup");
  });
});
