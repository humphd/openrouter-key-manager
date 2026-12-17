import { readFile } from "node:fs/promises";
import type { ListData } from "@openrouter/sdk/models/operations";
import { validateEmail } from "../validators.js";
import { parseKeyName as parseGeneratedKeyName } from "../key-formatter.js";
import { ValidationError } from "../../utils/errors.js";

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export interface IdentityOverride {
  email?: string;
  section?: string;
  tags?: string[];
}

export interface KeyIdentityConfig {
  /** Optional regex source used to extract a section/group from legacy key names. */
  sectionPattern?: string;
  /**
   * Optional overrides keyed by key hash or exact key name. Useful for legacy
   * names or for mapping rotated/deleted keys back to a person/group.
   */
  overrides?: Record<string, IdentityOverride>;
}

export interface ParsedKeyName {
  email?: string;
  tags: string[];
  date?: string;
  section?: string;
}

export interface KeySnapshot {
  name: string;
  label: string;
  hash: string;
  disabled: boolean;
  workspaceId: string;
  limit: number | null;
  remaining: number | null;
  limitRemaining: number | null;
  limitReset: string | null;
  usage: number;
  usageDaily: number;
  usageWeekly: number;
  usageMonthly: number;
  byokUsage: number;
  byokUsageDaily: number;
  byokUsageWeekly: number;
  byokUsageMonthly: number;
  includeByokInLimit: boolean;
  createdAt: string;
  updatedAt: string | null;
  expiresAt: string | null;
  lastUsedAt: string | null;
  creatorUserId: string | null;
  externalUser: string | null;
  email: string | null;
  section: string | null;
  tags: string[];
  issuedDate: string | null;
}

export function parseKeyIdentity(
  name: string,
  config: KeyIdentityConfig = {},
): ParsedKeyName {
  const generated = parseGeneratedKeyName(name);
  let email = generated?.email;
  let tags = generated?.tags ?? [];
  let date = generated?.date;

  if (!generated) {
    const tokens = name.trim().split(/\s+/).filter(Boolean);
    const emailIndex = tokens.findIndex((token) => {
      try {
        validateEmail(token);
        return true;
      } catch {
        return false;
      }
    });
    if (emailIndex >= 0) {
      email = tokens[emailIndex];
    }
    const last = tokens.at(-1);
    if (last && DATE_ONLY_REGEX.test(last)) {
      date = last;
    }
    tags = tokens.filter((token, index) => {
      if (index === emailIndex) {
        return false;
      }
      if (tokens.length > 1 && index === tokens.length - 1 && date) {
        return false;
      }
      return true;
    });
  }

  let section: string | undefined;
  if (config.sectionPattern) {
    const match = new RegExp(config.sectionPattern).exec(name);
    section = match?.[1] ?? match?.[0];
  }

  return {
    ...(email ? { email } : {}),
    tags,
    ...(date ? { date } : {}),
    ...(section ? { section } : {}),
  };
}

export function loadKeyIdentityConfig(
  filePath: string,
): Promise<KeyIdentityConfig> {
  return readFile(filePath, "utf-8").then((text) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new ValidationError(
        `Invalid identity config JSON in ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new ValidationError("Identity config must be a JSON object");
    }
    const config = parsed as KeyIdentityConfig;
    if (config.sectionPattern) {
      try {
        new RegExp(config.sectionPattern);
      } catch (error) {
        throw new ValidationError(
          `Invalid sectionPattern in identity config: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return config;
  });
}

function overrideFor(
  key: Pick<ListData, "hash" | "name">,
  config?: KeyIdentityConfig,
): IdentityOverride | undefined {
  if (!config?.overrides) {
    return undefined;
  }
  return config.overrides[key.hash] ?? config.overrides[key.name];
}

export function toKeySnapshot(
  key: ListData,
  config?: KeyIdentityConfig,
): KeySnapshot {
  const parsed = parseKeyIdentity(key.name, config);
  const override = overrideFor(key, config);

  return {
    name: key.name,
    label: key.label ?? key.name,
    hash: key.hash,
    disabled: key.disabled,
    workspaceId: key.workspaceId ?? "",
    limit: key.limit ?? null,
    remaining: key.limitRemaining ?? null,
    limitRemaining: key.limitRemaining ?? null,
    limitReset: key.limitReset ?? null,
    usage: key.usage ?? 0,
    usageDaily: key.usageDaily ?? 0,
    usageWeekly: key.usageWeekly ?? 0,
    usageMonthly: key.usageMonthly ?? 0,
    byokUsage: key.byokUsage ?? 0,
    byokUsageDaily: key.byokUsageDaily ?? 0,
    byokUsageWeekly: key.byokUsageWeekly ?? 0,
    byokUsageMonthly: key.byokUsageMonthly ?? 0,
    includeByokInLimit: Boolean(key.includeByokInLimit),
    createdAt: key.createdAt ?? "",
    updatedAt: key.updatedAt ?? null,
    expiresAt:
      key.expiresAt instanceof Date
        ? key.expiresAt.toISOString()
        : key.expiresAt
          ? String(key.expiresAt)
          : null,
    lastUsedAt:
      key.lastUsedAt instanceof Date
        ? key.lastUsedAt.toISOString()
        : key.lastUsedAt
          ? String(key.lastUsedAt)
          : null,
    creatorUserId: key.creatorUserId ?? null,
    externalUser: key.externalUser ?? null,
    email: override?.email ?? parsed.email ?? null,
    section: override?.section ?? parsed.section ?? null,
    tags: override?.tags ?? parsed.tags,
    issuedDate: parsed.date ?? null,
  };
}

export interface KeyIdentityIndex {
  byHash: Map<string, ListData>;
  byName: Map<string, ListData[]>;
}

export function buildKeyIdentityIndex(keys: ListData[]): KeyIdentityIndex {
  const byHash = new Map<string, ListData>();
  const byName = new Map<string, ListData[]>();
  for (const key of keys) {
    byHash.set(key.hash, key);
    const named = byName.get(key.name) ?? [];
    named.push(key);
    byName.set(key.name, named);
  }
  return { byHash, byName };
}

export type KeyMatchType = "hash" | "name" | "ambiguous-name" | "unknown";

export interface KeyResolution {
  apiKeyId: string;
  keys: ListData[];
  matchedBy: KeyMatchType;
  ambiguous: boolean;
}

export function resolveApiKeyId(
  apiKeyId: unknown,
  index: KeyIdentityIndex,
): KeyResolution {
  const id =
    apiKeyId === null || apiKeyId === undefined ? "" : String(apiKeyId);
  const byHash = index.byHash.get(id);
  if (byHash) {
    return {
      apiKeyId: id,
      keys: [byHash],
      matchedBy: "hash",
      ambiguous: false,
    };
  }

  const byName = index.byName.get(id);
  if (byName && byName.length === 1) {
    return {
      apiKeyId: id,
      keys: byName,
      matchedBy: "name",
      ambiguous: false,
    };
  }
  if (byName && byName.length > 1) {
    return {
      apiKeyId: id,
      keys: byName,
      matchedBy: "ambiguous-name",
      ambiguous: true,
    };
  }

  return {
    apiKeyId: id,
    keys: [],
    matchedBy: "unknown",
    ambiguous: false,
  };
}

export function duplicateNameKeys(keys: ListData[]): Map<string, ListData[]> {
  const index = buildKeyIdentityIndex(keys);
  return new Map(
    [...index.byName.entries()].filter(([, namedKeys]) => namedKeys.length > 1),
  );
}

export interface KeyFilterGroup {
  hashes: string[];
  /** When set, all rows returned by this query belong to this specific key. */
  forcedKey?: ListData;
}

/**
 * Build API key-hash filter groups. Duplicate key names are ambiguous in
 * analytics result rows, so each duplicate key is queried individually when
 * disambiguation is enabled.
 */
export function buildKeyFilterGroups(
  keys: ListData[],
  disambiguateDuplicateNames: boolean = true,
): KeyFilterGroup[] {
  if (!disambiguateDuplicateNames) {
    return keys.length > 0 ? [{ hashes: keys.map((key) => key.hash) }] : [];
  }

  const duplicates = duplicateNameKeys(keys);
  const groups: KeyFilterGroup[] = [];
  const uniqueNameHashes = keys
    .filter((key) => !duplicates.has(key.name))
    .map((key) => key.hash);

  if (uniqueNameHashes.length > 0) {
    groups.push({ hashes: uniqueNameHashes });
  }

  for (const namedKeys of duplicates.values()) {
    for (const key of namedKeys) {
      groups.push({ hashes: [key.hash], forcedKey: key });
    }
  }

  return groups;
}

export function buildIdentityIndexFromSnapshots(
  snapshots: KeySnapshot[],
): Map<string, KeySnapshot> {
  return new Map(snapshots.map((snapshot) => [snapshot.hash, snapshot]));
}
