import { afterEach, describe, expect, test, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AnalyticsCollectResult } from "./analytics-collect.js";

const mocks = vi.hoisted(() => ({
  analyticsCollect: vi.fn(),
  writePdfFromHtml: vi.fn(),
}));

vi.mock("./analytics-collect.js", () => ({
  analyticsCollect: mocks.analyticsCollect,
}));

vi.mock("../lib/analytics/pdf.js", () => ({
  writePdfFromHtml: mocks.writePdfFromHtml,
}));

import {
  analyticsReport,
  getDefaultAnalyticsReportFilename,
  writeAnalyticsReport,
} from "./analytics-report.js";

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const metrics = ["request_count", "total_usage", "tokens_total"];

function dataset(name: string, rows: Array<Record<string, unknown>>) {
  return {
    name,
    rows,
    columns: Object.keys(rows[0] ?? {}),
    metrics,
    dimensions: [],
    queryCount: 1,
    apiRequestCount: 1,
    cacheHits: 0,
    queryTimeMs: 5,
    truncated: false,
    warnings: [],
    coverage: { firstDate: "2026-01-01", lastDate: "2026-01-01" },
  };
}

function collectionFixture(): AnalyticsCollectResult {
  const summary = {
    request_count: 10,
    total_usage: 5,
    tokens_total: 1000,
    tokens_prompt: 800,
    cached_tokens: 200,
    cacheHitRate: 0.25,
    blendedCostPerMillion: 5000,
  };
  return {
    workspace: { id: "ws", name: "Course Workspace", slug: "course-workspace" },
    range: {
      start: "2026-01-01T00:00:00.000Z",
      end: "2026-01-02T00:00:00.000Z",
    },
    keySnapshots: [
      {
        name: "alice@example.com S1 2026-01-01",
        label: "alice@example.com S1 2026-01-01",
        hash: "hash-secret",
        email: "alice@example.com",
        section: "S1",
        disabled: false,
        workspaceId: "ws",
      } as never,
    ],
    datasets: {
      summary: dataset("summary", [summary]),
      keys: dataset("keys", [
        {
          keyHash: "hash-secret",
          keyName: "alice@example.com S1 2026-01-01",
          email: "alice@example.com",
          request_count: 10,
          total_usage: 5,
          tokens_total: 1000,
        },
      ]),
      students: dataset("students", [
        {
          student: "alice@example.com",
          email: "alice@example.com",
          section: "S1",
          hasUsage: true,
          request_count: 10,
          total_usage: 5,
          tokens_total: 1000,
        },
      ]),
      weekly: dataset("weekly", [
        {
          weekStart: "2025-12-29",
          weekEnd: "2026-01-04",
          isPartialWeek: true,
          request_count: 10,
          total_usage: 5,
          tokens_total: 1000,
        },
      ]),
      models: dataset("models", [
        {
          model: "m1",
          request_count: 10,
          total_usage: 5,
          tokens_total: 1000,
          cacheHitRate: 0.25,
          blendedCostPerMillion: 5000,
        },
      ]),
      apps: dataset("apps", [
        {
          app: "Codex",
          request_count: 10,
          total_usage: 5,
          tokens_total: 1000,
        },
      ]),
      sections: dataset("sections", [
        {
          section: "S1",
          studentCount: 1,
          activeStudentCount: 1,
          keyCount: 1,
          request_count: 10,
          total_usage: 5,
          tokens_total: 1000,
        },
      ]),
      "coding-agent-weekly": dataset("coding-agent-weekly", [
        {
          weekStart: "2025-12-29",
          weekEnd: "2026-01-04",
          isPartialWeek: false,
          activeAgentUsers: 1,
          request_count: 10,
          total_usage: 5,
          tokens_total: 1000,
        },
      ]),
    },
    excludingOutlierDatasets: {
      summary: dataset("summary", [
        {
          ...summary,
          request_count: 4,
          total_usage: 2,
          tokens_total: 400,
        },
      ]),
    },
    outlier: {
      apiKeyId: "hash-secret",
      keyHashes: ["hash-secret"],
      keyNames: ["alice@example.com S1 2026-01-01"],
      email: "alice@example.com",
      metric: "tokens_total",
      value: 600,
      total: 1000,
      share: 0.6,
    },
    manifest: {
      actualCoverage: { firstDate: "2026-01-01", lastDate: "2026-01-01" },
      notes: ["Chunked into 30-day windows."],
      keySummary: {
        unmatchedKeyIds: [],
      },
    } as never,
  } as unknown as AnalyticsCollectResult;
}

describe("analyticsReport", () => {
  test("collects report datasets with auto outlier and writes HTML/PDF output", async () => {
    mocks.analyticsCollect.mockResolvedValue(collectionFixture());
    mocks.writePdfFromHtml.mockResolvedValue(undefined);

    const result = await analyticsReport({
      provisioningKey: "test-key",
      from: "2026-01-01",
      to: "2026-01-02",
      theme: "dark",
      projectionWeeks: 14,
      adoptionScenarios: "0.5,1",
    });

    expect(mocks.analyticsCollect).toHaveBeenCalledWith(
      expect.objectContaining({
        datasets: expect.arrayContaining([
          "summary",
          "students",
          "sections",
          "coding-agent-weekly",
        ]),
        outlier: "auto",
        format: "both",
        dryRun: false,
      }),
    );
    expect(result.anonymized).toBe(false);
    expect(result.html).toContain('data-theme="dark"');
    expect(result.html).toContain("Outlier comparison");
    expect(result.data.projections.length).toBeGreaterThan(0);

    const directory = await mkdtemp(join(tmpdir(), "report-output-"));
    tempDirs.push(directory);
    const htmlPath = join(directory, "report.html");
    expect(await writeAnalyticsReport(result, { output: htmlPath })).toBe(
      htmlPath,
    );
    expect(await readFile(htmlPath, "utf-8")).toContain(
      "OpenRouter Analytics Report",
    );

    const pdfPath = join(directory, "report.pdf");
    expect(
      await writeAnalyticsReport(result, { format: "pdf", output: pdfPath }),
    ).toBe(pdfPath);
    expect(mocks.writePdfFromHtml).toHaveBeenCalledWith(result.html, pdfPath);
    expect(getDefaultAnalyticsReportFilename("pdf")).toMatch(
      /^analytics-report-\d{4}-\d{2}-\d{2}\.pdf$/,
    );
  });

  test("anonymizes output and verifies no identifiers leak", async () => {
    mocks.analyticsCollect.mockResolvedValue(collectionFixture());
    const result = await analyticsReport({
      provisioningKey: "test-key",
      from: "2026-01-01",
      to: "2026-01-02",
      anonymize: true,
    });
    expect(result.anonymized).toBe(true);
    expect(result.html).toContain("Anonymized");
    expect(result.html).not.toContain("alice@example.com");
    expect(result.html).not.toContain("hash-secret");
  });

  test("rejects invalid format, theme, and adoption scenarios", async () => {
    await expect(
      analyticsReport({
        provisioningKey: "test-key",
        from: "2026-01-01",
        to: "2026-01-02",
        format: "docx" as never,
      }),
    ).rejects.toThrow("format must be one of");
    await expect(
      analyticsReport({
        provisioningKey: "test-key",
        from: "2026-01-01",
        to: "2026-01-02",
        theme: "neon" as never,
      }),
    ).rejects.toThrow("theme must be one of");
    await expect(
      analyticsReport({
        provisioningKey: "test-key",
        from: "2026-01-01",
        to: "2026-01-02",
        adoptionScenarios: "0,2",
      }),
    ).rejects.toThrow("Adoption scenarios");
  });
});
