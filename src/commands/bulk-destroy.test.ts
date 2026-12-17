import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";

const { deleteKeyByHash, listKeys } = vi.hoisted(() => ({
  deleteKeyByHash: vi.fn(),
  listKeys: vi.fn(),
}));

vi.mock("../lib/api-client.js", () => ({
  OpenRouterClient: class {
    deleteKeyByHash = deleteKeyByHash;
    listKeys = listKeys;
  },
}));
vi.mock("../utils/config.js", () => ({
  getProvisioningKey: () => "test-key",
}));
vi.mock("../utils/workspaces.js", () => ({
  resolveWorkspace: async () => undefined,
}));
vi.mock("../lib/file-parser.js", () => ({
  parseKeyFile: async () => [
    { name: "alice@example.com key 2025-01-15", hash: "hash-1" },
    { name: "bob@example.com key 2025-01-15", hash: "hash-2" },
  ],
}));

import { bulkDestroy } from "./bulk-destroy.js";

describe("bulkDestroy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("prints each key as it is deleted", async () => {
    const events: string[] = [];
    deleteKeyByHash.mockImplementation(async (hash: string) => {
      events.push(`delete:${hash}`);
    });
    vi.spyOn(console, "error").mockImplementation((message?: unknown) => {
      events.push(`print:${String(message)}`);
    });

    const result = await bulkDestroy("keys.csv", {});

    expect(result.deleted).toEqual([
      "alice@example.com key 2025-01-15",
      "bob@example.com key 2025-01-15",
    ]);
    expect(events).toEqual([
      "delete:hash-1",
      'print:✓ Deleted key: "alice@example.com key 2025-01-15"',
      "delete:hash-2",
      'print:✓ Deleted key: "bob@example.com key 2025-01-15"',
    ]);
  });

  test("only deletes keys in an explicitly selected workspace", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    listKeys.mockResolvedValue([{ hash: "hash-1" }]);

    const result = await bulkDestroy("keys.csv", { workspace: "Course" });

    expect(listKeys).toHaveBeenCalledWith(true);
    expect(deleteKeyByHash).toHaveBeenCalledTimes(1);
    expect(deleteKeyByHash).toHaveBeenCalledWith("hash-1");
    expect(result.deleted).toEqual(["alice@example.com key 2025-01-15"]);
    expect(result.errors).toEqual([
      {
        key: "bob@example.com key 2025-01-15",
        error: 'Key not found in workspace "Course"',
      },
    ]);
  });
});
