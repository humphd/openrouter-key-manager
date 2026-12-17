import { afterEach, describe, expect, test } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectRowColumns, rowsToCsv, writeDatasetFiles } from "./export.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("analytics export", () => {
  test("collects columns and escapes CSV values", () => {
    const rows = [
      { name: 'alice, "class"', request_count: 2 },
      { model: "m", request_count: 3 },
    ];
    expect(collectRowColumns(rows)).toEqual(["name", "request_count", "model"]);
    expect(rowsToCsv(rows, ["name", "model", "request_count"])).toBe(
      'name,model,request_count\n"alice, ""class""",,2\n,m,3',
    );
  });

  test("writes JSON and CSV dataset files", async () => {
    const directory = await mkdtemp(join(tmpdir(), "analytics-export-"));
    tempDirs.push(directory);
    await writeDatasetFiles(directory, "models", [
      { model: "m", request_count: 1 },
    ]);

    expect(
      JSON.parse(await readFile(join(directory, "models.json"), "utf-8")),
    ).toEqual([{ model: "m", request_count: 1 }]);
    expect(await readFile(join(directory, "models.csv"), "utf-8")).toBe(
      "model,request_count\nm,1\n",
    );

    await writeDatasetFiles(directory, "empty", [], {
      formats: "csv",
      columns: ["model", "request_count"],
    });
    expect(await readFile(join(directory, "empty.csv"), "utf-8")).toBe(
      "model,request_count\n",
    );
  });
});
