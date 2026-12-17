import { describe, expect, test } from "vitest";
import {
  DATASET_SPECS,
  deriveCodingAgentAppModels,
  deriveCodingAgentModels,
  deriveCodingAgentWeekly,
  deriveSectionRows,
  deriveStudentRows,
  deriveSummaryRows,
  deriveWeeklyRows,
  parseDatasetNames,
  parseMetricNames,
  resolveDatasetPlan,
} from "./datasets.js";

const METRICS = [
  "request_count",
  "total_usage",
  "tokens_total",
  "tokens_prompt",
  "cached_tokens",
];

describe("dataset plan resolution", () => {
  test("parses names, rejects unknown datasets, and resolves dependencies", () => {
    expect(parseDatasetNames("keys,key-models,keys")).toEqual([
      "keys",
      "key-models",
    ]);
    expect(() => parseDatasetNames("keys,not-a-dataset")).toThrow(
      "Unknown dataset",
    );
    expect(parseMetricNames("request_count,total_usage")).toEqual([
      "request_count",
      "total_usage",
    ]);

    const plan = resolveDatasetPlan(["sections", "weekly", "models"]);
    expect(plan.primary).toEqual(
      expect.arrayContaining([
        "keys",
        "key-models",
        "key-apps",
        "daily",
        "app-models",
      ]),
    );
    expect(plan.derived.indexOf("students")).toBeLessThan(
      plan.derived.indexOf("sections"),
    );
    expect(DATASET_SPECS["daily-key-app"].granularity).toBe("day");
  });
});

describe("derived datasets", () => {
  test("derives summary and grouped rows", () => {
    expect(
      deriveSummaryRows(
        [
          {
            api_key_id: "h1",
            request_count: 2,
            tokens_total: 100,
            tokens_prompt: 80,
            cached_tokens: 20,
            total_usage: 1,
          },
          {
            api_key_id: "h2",
            request_count: 0,
            tokens_total: 0,
            tokens_prompt: 0,
            cached_tokens: 0,
            total_usage: 0,
          },
        ],
        METRICS,
        { id: "ws", name: "Workspace" },
      )[0],
    ).toMatchObject({
      workspaceId: "ws",
      keyCount: 2,
      keysWithUsage: 1,
      request_count: 2,
      cacheHitRate: 0.25,
    });
  });

  test("derives weekly rows with partial week detection and key metadata", () => {
    const weekly = deriveWeeklyRows(
      [
        {
          date: "2026-09-14",
          api_key_id: "hash-a",
          keyHash: "hash-a",
          keyName: "alice@example.com A",
          email: "alice@example.com",
          section: "S1",
          request_count: 1,
          tokens_total: 10,
          tokens_prompt: 8,
          cached_tokens: 2,
          total_usage: 0.5,
        },
        {
          date: "2026-09-23",
          api_key_id: "hash-a",
          keyHash: "hash-a",
          keyName: "alice@example.com A",
          email: "alice@example.com",
          section: "S1",
          request_count: 2,
          tokens_total: 20,
          tokens_prompt: 16,
          cached_tokens: 4,
          total_usage: 1,
        },
      ],
      ["api_key_id"],
      METRICS,
    );

    expect(weekly).toHaveLength(2);
    expect(weekly[0]).toMatchObject({
      weekStart: "2026-09-14",
      weekEnd: "2026-09-20",
      isPartialWeek: false,
      api_key_id: "hash-a",
      email: "alice@example.com",
      request_count: 1,
    });
    expect(weekly[1]).toMatchObject({
      weekStart: "2026-09-21",
      isPartialWeek: true,
      request_count: 2,
    });
  });

  test("rolls up students and sections with duplicate keys and coding-agent stats", () => {
    const keyRows = [
      {
        api_key_id: "hash-a1",
        keyHash: "hash-a1",
        keyName: "alice@example.com S1 2026-01-01",
        email: "alice@example.com",
        section: "S1",
        request_count: 3,
        tokens_total: 300,
        tokens_prompt: 240,
        cached_tokens: 60,
        total_usage: 2,
      },
      {
        api_key_id: "hash-a2",
        keyHash: "hash-a2",
        keyName: "alice@example.com S1 2026-01-02",
        email: "alice@example.com",
        section: "S1",
        request_count: 0,
        tokens_total: 0,
        tokens_prompt: 0,
        cached_tokens: 0,
        total_usage: 0,
      },
      {
        api_key_id: "hash-b",
        keyHash: "hash-b",
        keyName: "bob@example.com S2 2026-01-01",
        email: "bob@example.com",
        section: "S2",
        request_count: 1,
        tokens_total: 100,
        tokens_prompt: 100,
        cached_tokens: 0,
        total_usage: 1,
      },
    ];
    const keyModelRows = [
      {
        api_key_id: "hash-a1",
        keyHash: "hash-a1",
        email: "alice@example.com",
        model: "model-a",
        request_count: 3,
        tokens_total: 300,
      },
      {
        api_key_id: "hash-b",
        keyHash: "hash-b",
        email: "bob@example.com",
        model: "model-b",
        request_count: 1,
        tokens_total: 100,
      },
    ];
    const keyAppRows = [
      {
        api_key_id: "hash-a1",
        keyHash: "hash-a1",
        email: "alice@example.com",
        app: "Codex",
        request_count: 2,
        tokens_total: 200,
        total_usage: 1,
      },
      {
        api_key_id: "hash-a1",
        keyHash: "hash-a1",
        email: "alice@example.com",
        app: "Lab Script",
        request_count: 1,
        tokens_total: 100,
        total_usage: 1,
      },
      {
        api_key_id: "hash-b",
        keyHash: "hash-b",
        email: "bob@example.com",
        app: "Unknown",
        request_count: 1,
        tokens_total: 100,
        total_usage: 1,
      },
    ];

    const students = deriveStudentRows({
      keyRows,
      keyModelRows,
      keyAppRows,
      metrics: METRICS,
    });

    expect(students).toHaveLength(2);
    expect(students[0]).toMatchObject({
      student: "alice@example.com",
      email: "alice@example.com",
      section: "S1",
      keyCount: 2,
      keyHashes: ["hash-a1", "hash-a2"],
      topModel: "model-a",
      topApp: "Codex",
      codingAgentRequests: 2,
      codingAgentTokens: 200,
      codingAgentShare: 2 / 3,
      hasUsage: true,
      request_count: 3,
    });

    const sections = deriveSectionRows(students, METRICS);
    expect(sections).toEqual([
      expect.objectContaining({
        section: "S1",
        studentCount: 1,
        activeStudentCount: 1,
        keyCount: 2,
        request_count: 3,
      }),
      expect.objectContaining({
        section: "S2",
        studentCount: 1,
        activeStudentCount: 1,
        keyCount: 1,
        request_count: 1,
      }),
    ]);
  });

  test("derives coding-agent model/app-model/weekly views", () => {
    const appModels = [
      {
        app: "pi",
        model: "m1",
        request_count: 2,
        tokens_total: 20,
        tokens_prompt: 10,
        cached_tokens: 5,
        total_usage: 1,
      },
      {
        app: "Other",
        model: "m2",
        request_count: 5,
        tokens_total: 50,
        tokens_prompt: 50,
        cached_tokens: 0,
        total_usage: 2,
      },
    ];
    expect(deriveCodingAgentAppModels(appModels)).toHaveLength(1);
    expect(deriveCodingAgentModels(appModels, METRICS)).toEqual([
      expect.objectContaining({
        model: "m1",
        request_count: 2,
        cacheHitRate: 0.5,
      }),
    ]);

    const weekly = deriveCodingAgentWeekly(
      [
        {
          date: "2026-09-14",
          api_key_id: "hash-a",
          keyHash: "hash-a",
          email: "alice@example.com",
          app: "pi",
          request_count: 2,
          tokens_total: 20,
          tokens_prompt: 10,
          cached_tokens: 5,
          total_usage: 1,
        },
        {
          date: "2026-09-15",
          api_key_id: "hash-a",
          keyHash: "hash-a",
          email: "alice@example.com",
          app: "Codex",
          request_count: 1,
          tokens_total: 10,
          tokens_prompt: 5,
          cached_tokens: 0,
          total_usage: 0.5,
        },
        {
          date: "2026-09-15",
          api_key_id: "hash-b",
          keyHash: "hash-b",
          email: "bob@example.com",
          app: "Other",
          request_count: 9,
          tokens_total: 90,
          tokens_prompt: 90,
          cached_tokens: 0,
          total_usage: 1,
        },
      ],
      METRICS,
    );
    expect(weekly).toEqual([
      expect.objectContaining({
        weekStart: "2026-09-14",
        weekEnd: "2026-09-20",
        isPartialWeek: true,
        activeAgentUsers: 1,
        request_count: 3,
        tokens_total: 30,
      }),
    ]);
  });
});
