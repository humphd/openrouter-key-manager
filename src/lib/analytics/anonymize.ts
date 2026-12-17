import type { RawAnalyticsRow } from "../api-client.js";
import { ValidationError } from "../../utils/errors.js";
import type { KeySnapshot } from "./identity.js";

export const IDENTITY_COLUMNS = new Set([
  "api_key_id",
  "api_key_tag",
  "keyHash",
  "key_hash",
  "keyName",
  "key_name",
  "keyHashes",
  "keyNames",
  "name",
  "label",
  "email",
  "student",
  "keys",
  "user",
  "external_user",
]);

const EMAIL_REGEX = /\b[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+\b/i;

export function collectIdentifiers(
  snapshots: KeySnapshot[],
  extra: string[] = [],
): string[] {
  const identifiers = new Set<string>();
  for (const snapshot of snapshots) {
    if (snapshot.name) identifiers.add(snapshot.name);
    if (snapshot.label) identifiers.add(snapshot.label);
    if (snapshot.hash) identifiers.add(snapshot.hash);
    if (snapshot.email) identifiers.add(snapshot.email);
    if (snapshot.externalUser) identifiers.add(snapshot.externalUser);
    if (snapshot.creatorUserId) identifiers.add(snapshot.creatorUserId);
  }
  for (const value of extra) {
    if (value) identifiers.add(value);
  }
  return [...identifiers].sort((left, right) => right.length - left.length);
}

export function stripIdentityColumns(
  rows: RawAnalyticsRow[],
  columns: Iterable<string> = IDENTITY_COLUMNS,
): RawAnalyticsRow[] {
  const drop = new Set(columns);
  return rows.map((row) => {
    const result: RawAnalyticsRow = {};
    for (const [key, value] of Object.entries(row)) {
      if (!drop.has(key)) {
        result[key] = value;
      }
    }
    return result;
  });
}

export function redactText(text: string, identifiers: string[] = []): string {
  let result = text;
  for (const identifier of identifiers) {
    if (!identifier) continue;
    result = result.split(identifier).join("[redacted]");
  }
  result = result.replace(EMAIL_REGEX, "[redacted]");
  return result;
}

export function redactRows(
  rows: RawAnalyticsRow[],
  identifiers: string[] = [],
): RawAnalyticsRow[] {
  return rows.map((row) => {
    const result: RawAnalyticsRow = {};
    for (const [key, value] of Object.entries(row)) {
      if (
        key.toLowerCase().includes("hash") ||
        key.toLowerCase().includes("email")
      ) {
        result[key] = "[redacted]";
      } else if (typeof value === "string") {
        result[key] = redactText(value, identifiers);
      } else {
        result[key] = value;
      }
    }
    return result;
  });
}

export interface IdentifierVerification {
  safe: boolean;
  findings: string[];
}

export function verifyAnonymizedOutput(
  text: string,
  identifiers: string[] = [],
): IdentifierVerification {
  const findings: string[] = [];
  const haystack = text.toLowerCase();
  for (const identifier of identifiers) {
    if (identifier.length < 4) continue;
    if (haystack.includes(identifier.toLowerCase())) {
      findings.push(identifier);
    }
  }
  if (EMAIL_REGEX.test(text)) {
    findings.push("email-like value");
  }
  return { safe: findings.length === 0, findings };
}

export function assertAnonymizedOutput(
  text: string,
  identifiers: string[] = [],
): void {
  const verification = verifyAnonymizedOutput(text, identifiers);
  if (!verification.safe) {
    throw new ValidationError(
      `Anonymized output still contains identifier(s): ${verification.findings.slice(0, 5).join(", ")}`,
    );
  }
}
