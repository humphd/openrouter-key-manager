import { describe, expect, test } from "vitest";
import type { KeySnapshot } from "./identity.js";
import {
  assertAnonymizedOutput,
  collectIdentifiers,
  redactRows,
  redactText,
  stripIdentityColumns,
  verifyAnonymizedOutput,
} from "./anonymize.js";

function snapshot(overrides: Partial<KeySnapshot> = {}): KeySnapshot {
  return {
    name: "alice@example.com CCP555 2026-01-15",
    label: "alice@example.com CCP555 2026-01-15",
    hash: "hash-secret-alice",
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
    creatorUserId: "user-123",
    externalUser: null,
    email: "alice@example.com",
    section: "CCP555",
    tags: ["CCP555"],
    issuedDate: "2026-01-15",
    ...overrides,
  };
}

describe("anonymization helpers", () => {
  test("collects identifiers from key snapshots", () => {
    expect(collectIdentifiers([snapshot()])).toEqual(
      expect.arrayContaining([
        "alice@example.com CCP555 2026-01-15",
        "hash-secret-alice",
        "alice@example.com",
        "user-123",
      ]),
    );
  });

  test("strips identity columns and keeps aggregates", () => {
    expect(
      stripIdentityColumns([
        {
          api_key_id: "alice",
          keyHash: "hash",
          app: "pi",
          request_count: 4,
        },
      ]),
    ).toEqual([{ app: "pi", request_count: 4 }]);
  });

  test("redacts text and row values", () => {
    expect(
      redactText("Key hash-secret-alice for alice@example.com", [
        "hash-secret-alice",
      ]),
    ).toBe("Key [redacted] for [redacted]");

    expect(
      redactRows(
        [
          {
            name: "alice@example.com",
            keyHash: "hash-secret-alice",
            note: "used by alice@example.com",
            request_count: 2,
          },
        ],
        ["hash-secret-alice", "alice@example.com"],
      ),
    ).toEqual([
      {
        name: "[redacted]",
        keyHash: "[redacted]",
        note: "used by [redacted]",
        request_count: 2,
      },
    ]);
  });

  test("verifies and asserts absence of identifiers and emails", () => {
    const identifiers = collectIdentifiers([snapshot()]);
    expect(
      verifyAnonymizedOutput("<html>Total requests: 42</html>", identifiers),
    ).toEqual({ safe: true, findings: [] });
    expect(
      verifyAnonymizedOutput("<html>hash-secret-alice</html>", identifiers)
        .safe,
    ).toBe(false);
    expect(() =>
      assertAnonymizedOutput("<html>alice@example.com</html>", identifiers),
    ).toThrow("still contains identifier");
  });
});
