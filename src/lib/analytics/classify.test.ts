import { afterEach, describe, expect, test } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  annotateCodingAgentRows,
  classifyApp,
  loadCodingAgentConfig,
} from "./classify.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("coding-agent classification", () => {
  test("classifies default agents, other apps, and unknown buckets", () => {
    expect(classifyApp("Codex")).toMatchObject({
      category: "coding-agent",
      isCodingAgent: true,
    });
    expect(classifyApp("claude code")).toMatchObject({
      category: "coding-agent",
      isCodingAgent: true,
    });
    expect(classifyApp("Lab Script")).toMatchObject({
      category: "other",
      isCodingAgent: false,
    });
    expect(classifyApp(null)).toMatchObject({
      app: "Unknown",
      category: "unknown",
      isCodingAgent: false,
    });
    expect(classifyApp("Unknown")).toMatchObject({
      app: "Unknown",
      category: "unknown",
    });
  });

  test("supports glob, regex, case-sensitivity, and exclusions", () => {
    expect(
      classifyApp("OpenCode-CLI", {
        codingAgents: ["OpenCode-*"],
      }).isCodingAgent,
    ).toBe(true);
    expect(
      classifyApp("my-agent-v2", {
        codingAgents: ["/^my-agent-v\\d$/"],
      }).isCodingAgent,
    ).toBe(true);
    expect(
      classifyApp("Codex", {
        codingAgents: ["codex"],
        caseSensitive: true,
      }).isCodingAgent,
    ).toBe(false);
    expect(
      classifyApp("Codex", {
        codingAgents: ["Codex"],
        excludeApps: ["Codex"],
      }).isCodingAgent,
    ).toBe(false);
  });

  test("annotates rows and preserves unknown app label", () => {
    expect(
      annotateCodingAgentRows([
        { app: "pi", request_count: 1 },
        { app: null, request_count: 2 },
      ]),
    ).toEqual([
      {
        app: "pi",
        request_count: 1,
        isCodingAgent: true,
        appCategory: "coding-agent",
      },
      {
        app: "Unknown",
        request_count: 2,
        isCodingAgent: false,
        appCategory: "unknown",
      },
    ]);
  });

  test("loads and validates config JSON", async () => {
    const directory = await mkdtemp(join(tmpdir(), "classify-config-"));
    tempDirs.push(directory);
    const valid = join(directory, "valid.json");
    await writeFile(
      valid,
      JSON.stringify({ codingAgents: ["A", "B"], excludeApps: ["C"] }),
    );
    expect(await loadCodingAgentConfig(valid)).toEqual({
      codingAgents: ["A", "B"],
      excludeApps: ["C"],
    });

    const invalid = join(directory, "invalid.json");
    await writeFile(invalid, JSON.stringify({ codingAgents: "A" }));
    await expect(loadCodingAgentConfig(invalid)).rejects.toThrow(
      "array of strings",
    );
  });
});
