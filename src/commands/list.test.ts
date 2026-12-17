import { beforeEach, describe, expect, test, vi } from "vitest";
import type { ListData } from "@openrouter/sdk/models/operations";
import type { Workspace } from "@openrouter/sdk/models";

const mocks = vi.hoisted(() => ({
  listKeys: vi.fn(),
  resolveWorkspace: vi.fn(),
}));

vi.mock("../lib/api-client.js", () => ({
  OpenRouterClient: class {
    listKeys = mocks.listKeys;
  },
}));

vi.mock("../utils/workspaces.js", () => ({
  resolveWorkspace: mocks.resolveWorkspace,
}));

import { list } from "./list.js";

const workspace = {
  id: "ws",
  name: "Workspace",
  slug: "workspace",
} as Workspace;

function key(name: string, hash: string, disabled: boolean = false): ListData {
  return {
    name,
    label: name,
    hash,
    disabled,
    workspaceId: "ws",
    limit: 10,
    limitRemaining: 7.5,
    limitReset: null,
    usage: 2.5,
    usageDaily: 0.5,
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
    creatorUserId: "user-1",
    externalUser: null,
  } as ListData;
}

describe("list command", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveWorkspace.mockResolvedValue(workspace);
  });

  test("returns full key metadata and parsed identity fields", async () => {
    mocks.listKeys.mockResolvedValue([
      key("alice@example.com S1 2026-01-01", "hash-a"),
    ]);

    const result = await list({
      provisioningKey: "test-key",
      identityConfig: { sectionPattern: "\\b(S1)\\b" },
    });

    expect(mocks.listKeys).toHaveBeenCalledWith(false);
    expect(result[0]).toMatchObject({
      name: "alice@example.com S1 2026-01-01",
      hash: "hash-a",
      disabled: false,
      remaining: 7.5,
      limit: 10,
      usage: 2.5,
      usageDaily: 0.5,
      email: "alice@example.com",
      section: "S1",
      tags: ["S1"],
      issuedDate: "2026-01-01",
      creatorUserId: "user-1",
    });
  });

  test("filters by pattern and includes disabled only when requested", async () => {
    mocks.listKeys.mockResolvedValue([
      key("alice@example.com A 2026-01-01", "hash-a"),
      key("alice@example.com B 2026-01-02", "hash-b", true),
      key("bob@example.com C 2026-01-03", "hash-c"),
    ]);

    const active = await list({
      provisioningKey: "test-key",
      pattern: "alice@example.com*",
    });
    expect(active.map((item) => item.hash)).toEqual(["hash-a"]);

    const all = await list({
      provisioningKey: "test-key",
      pattern: "alice@example.com*",
      includeDisabled: true,
    });
    expect(all.map((item) => item.hash)).toEqual(["hash-a", "hash-b"]);
  });
});
