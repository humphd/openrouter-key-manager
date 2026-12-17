import { describe, test, expect, vi } from "vitest";
import type { OpenRouterClient } from "./api-client.js";
import { getSelectedKeys, getWorkspaceKeyHashes } from "./key-selector.js";

function fakeClient(
  keys: Array<{ hash: string; name: string; limit: number }>,
) {
  return {
    listKeys: vi.fn().mockResolvedValue(keys),
  } as unknown as OpenRouterClient;
}

describe("key selector", () => {
  test("selects every key with --all", async () => {
    const client = fakeClient([
      { hash: "hash-1", name: "alice@example.com", limit: 10 },
      { hash: "hash-2", name: "bob@example.com", limit: 20 },
    ]);

    await expect(getSelectedKeys({ all: true }, client)).resolves.toEqual([
      { hash: "hash-1", name: "alice@example.com", limit: 10 },
      { hash: "hash-2", name: "bob@example.com", limit: 20 },
    ]);
    expect((client as unknown as { listKeys: unknown }).listKeys).toBeDefined();
  });

  test("errors when --all finds no keys", async () => {
    await expect(
      getSelectedKeys({ all: true }, fakeClient([])),
    ).rejects.toThrow("No keys found");
  });

  test("rejects combining --all with other selectors", async () => {
    await expect(
      getSelectedKeys({ all: true, pattern: "*" }, fakeClient([])),
    ).rejects.toThrow("Cannot specify --all with --pattern or --hash");
    await expect(
      getSelectedKeys({ all: true, hash: "hash-1" }, fakeClient([])),
    ).rejects.toThrow("Cannot specify --all with --pattern or --hash");
  });

  test("returns workspace key hashes only when a workspace is specified", async () => {
    const client = fakeClient([
      { hash: "hash-1", name: "alice@example.com", limit: 10 },
    ]);

    await expect(getWorkspaceKeyHashes(client)).resolves.toBeUndefined();

    await expect(getWorkspaceKeyHashes(client, "Course")).resolves.toEqual(
      new Set(["hash-1"]),
    );
  });
});
