import { afterEach, describe, expect, test } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ListData } from "@openrouter/sdk/models/operations";
import {
  buildKeyFilterGroups,
  buildKeyIdentityIndex,
  duplicateNameKeys,
  loadKeyIdentityConfig,
  parseKeyIdentity,
  resolveApiKeyId,
  toKeySnapshot,
} from "./identity.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

function key(
  name: string,
  hash: string,
  extra: Partial<ListData> = {},
): ListData {
  return {
    name,
    label: name,
    hash,
    disabled: false,
    workspaceId: "ws",
    limit: 10,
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
    ...extra,
  } as ListData;
}

describe("key identity parsing", () => {
  test("parses generated names with email, tags, date, and optional section regex", () => {
    expect(
      parseKeyIdentity("alice@example.com CCP555 student 2026-01-15", {
        sectionPattern: "\\b(NAA|CCP555)\\b",
      }),
    ).toEqual({
      email: "alice@example.com",
      tags: ["CCP555", "student"],
      date: "2026-01-15",
      section: "CCP555",
    });
  });

  test("falls back to email/tokens/date for custom legacy names", () => {
    expect(parseKeyIdentity("bob@example.com lab-3 2026-02-01")).toEqual({
      email: "bob@example.com",
      tags: ["lab-3"],
      date: "2026-02-01",
    });
    expect(parseKeyIdentity("untagged-key")).toEqual({
      tags: ["untagged-key"],
    });
  });

  test("uses overrides when creating key snapshots", () => {
    const snapshot = toKeySnapshot(key("legacy", "hash-1"), {
      overrides: {
        "hash-1": { email: "override@example.com", section: "S1", tags: ["t"] },
      },
    });
    expect(snapshot).toMatchObject({
      hash: "hash-1",
      email: "override@example.com",
      section: "S1",
      tags: ["t"],
      limit: 10,
      remaining: 8,
      usage: 2,
    });
  });

  test("loads identity config JSON and validates it", async () => {
    const directory = await mkdtemp(join(tmpdir(), "identity-config-"));
    tempDirs.push(directory);
    const valid = join(directory, "valid.json");
    await writeFile(valid, JSON.stringify({ sectionPattern: "S\\d+" }));
    expect(await loadKeyIdentityConfig(valid)).toEqual({
      sectionPattern: "S\\d+",
    });

    const invalid = join(directory, "invalid.json");
    await writeFile(invalid, "{not json");
    await expect(loadKeyIdentityConfig(invalid)).rejects.toThrow(
      "Invalid identity config JSON",
    );
  });
});

describe("key identity resolution", () => {
  test("resolves by hash first, then unique name, and reports ambiguity/unknown", () => {
    const keys = [
      key("alice@example.com A", "hash-a"),
      key("duplicate", "hash-one"),
      key("duplicate", "hash-two"),
    ];
    const index = buildKeyIdentityIndex(keys);

    expect(resolveApiKeyId("hash-a", index)).toMatchObject({
      matchedBy: "hash",
      ambiguous: false,
    });
    expect(resolveApiKeyId("alice@example.com A", index)).toMatchObject({
      matchedBy: "name",
      ambiguous: false,
    });
    expect(resolveApiKeyId("duplicate", index)).toMatchObject({
      matchedBy: "ambiguous-name",
      ambiguous: true,
    });
    expect(resolveApiKeyId("deleted-key", index)).toMatchObject({
      matchedBy: "unknown",
      ambiguous: false,
      keys: [],
    });
  });

  test("builds disambiguated key hash groups", () => {
    const keys = [
      key("unique@example.com", "hash-u"),
      key("duplicate", "hash-one"),
      key("duplicate", "hash-two"),
    ];
    expect([...duplicateNameKeys(keys).keys()]).toEqual(["duplicate"]);

    expect(buildKeyFilterGroups(keys, false)).toEqual([
      { hashes: ["hash-u", "hash-one", "hash-two"] },
    ]);

    const groups = buildKeyFilterGroups(keys, true);
    expect(groups).toEqual([
      { hashes: ["hash-u"] },
      { hashes: ["hash-one"], forcedKey: keys[1] },
      { hashes: ["hash-two"], forcedKey: keys[2] },
    ]);
  });
});
