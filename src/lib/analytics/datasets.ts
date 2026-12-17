import type { RawAnalyticsRow } from "../api-client.js";
import { ValidationError } from "../../utils/errors.js";
import {
  annotateCodingAgentRows,
  classifyApp,
  type CodingAgentConfig,
} from "./classify.js";
import {
  addDerivedMetrics,
  DEFAULT_ANALYTICS_METRICS,
  groupAndSumRows,
  REQUEST_ERROR_METRICS,
  sumMetricColumns,
  toWeeklyRows,
} from "./derive.js";
import { parseKeyIdentity, type KeyIdentityConfig } from "./identity.js";
import { sanitizeMetricValue } from "./normalize.js";
import { getIsoWeekEnd, getIsoWeekStart, isPartialIsoWeek } from "./range.js";

export interface DatasetQuerySpec {
  dimensions: string[];
  granularity?: string;
  metrics?: string[];
  limit?: number;
}

export const DATASET_SPECS: Record<string, DatasetQuerySpec> = {
  keys: { dimensions: ["api_key_id"], limit: 10000 },
  "key-models": { dimensions: ["api_key_id", "model"], limit: 10000 },
  "key-apps": { dimensions: ["api_key_id", "app"], limit: 10000 },
  "app-models": { dimensions: ["app", "model"], limit: 10000 },
  daily: { dimensions: [], granularity: "day", limit: 10000 },
  "daily-key": {
    dimensions: ["api_key_id"],
    granularity: "day",
    limit: 10000,
  },
  "daily-app": {
    dimensions: ["app"],
    granularity: "day",
    limit: 10000,
  },
  "daily-model": {
    dimensions: ["model"],
    granularity: "day",
    limit: 10000,
  },
  "daily-key-app": {
    dimensions: ["api_key_id", "app"],
    granularity: "day",
    limit: 10000,
  },
  "daily-app-model": {
    dimensions: ["app", "model"],
    granularity: "day",
    limit: 10000,
  },
  skins: { dimensions: ["skin"], limit: 10000 },
  origins: { dimensions: ["origin"], limit: 10000 },
  errors: {
    dimensions: ["model"],
    metrics: [...REQUEST_ERROR_METRICS],
    limit: 10000,
  },
};

export const OPTIONAL_PRIMARY_DATASETS = new Set([
  "skins",
  "origins",
  "errors",
]);

/** Derived dataset name -> derived/primary datasets it depends on. */
export const DATASET_DEPENDENCIES: Record<string, string[]> = {
  summary: ["keys"],
  models: ["app-models"],
  apps: ["app-models"],
  weekly: ["daily"],
  "weekly-key": ["daily-key"],
  "weekly-app": ["daily-app"],
  "weekly-model": ["daily-model"],
  "weekly-key-app": ["daily-key-app"],
  "weekly-app-model": ["daily-app-model"],
  students: ["keys", "key-models", "key-apps"],
  sections: ["students"],
  "coding-agent-app-models": ["app-models"],
  "coding-agent-models": ["app-models"],
  "coding-agent-weekly": ["daily-key-app"],
};

export const PRIMARY_DATASET_NAMES = Object.keys(DATASET_SPECS);
export const DERIVED_DATASET_NAMES = Object.keys(DATASET_DEPENDENCIES);
export const ALL_DATASET_NAMES = [
  ...PRIMARY_DATASET_NAMES,
  ...DERIVED_DATASET_NAMES,
];

export const DEFAULT_COLLECT_DATASETS = [
  "keys",
  "key-models",
  "key-apps",
  "app-models",
  "models",
  "apps",
  "daily",
  "daily-key",
  "daily-app",
  "daily-model",
  "daily-key-app",
  "daily-app-model",
  "weekly",
  "weekly-key",
  "weekly-app",
  "weekly-model",
  "weekly-key-app",
  "weekly-app-model",
  "skins",
  "origins",
  "summary",
  "students",
  "sections",
  "coding-agent-app-models",
  "coding-agent-models",
  "coding-agent-weekly",
];

export const DEFAULT_COLLECT_METRICS = [...DEFAULT_ANALYTICS_METRICS];

export function parseDatasetNames(input?: string[] | string): string[] {
  if (!input) {
    return [...DEFAULT_COLLECT_DATASETS];
  }
  const values = Array.isArray(input) ? input : input.split(",");
  const names = values
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter(Boolean);
  if (names.length === 0) {
    return [...DEFAULT_COLLECT_DATASETS];
  }
  const unique = [...new Set(names)];
  const unknown = unique.filter((name) => !ALL_DATASET_NAMES.includes(name));
  if (unknown.length > 0) {
    throw new ValidationError(
      `Unknown dataset(s): ${unknown.join(", ")}. Available: ${ALL_DATASET_NAMES.join(", ")}`,
    );
  }
  return unique;
}

export function parseMetricNames(
  input?: string[] | string,
  defaults: string[] = DEFAULT_COLLECT_METRICS,
): string[] {
  if (!input) {
    return [...defaults];
  }
  const values = Array.isArray(input) ? input : [input];
  const names = values
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter(Boolean);
  return names.length > 0 ? [...new Set(names)] : [...defaults];
}

export interface ResolvedDatasetPlan {
  requested: string[];
  primary: string[];
  derived: string[];
}

export function resolveDatasetPlan(requested: string[]): ResolvedDatasetPlan {
  const primary = new Set<string>();
  const derivedOrder: string[] = [];
  const visited = new Set<string>();

  function add(name: string): void {
    if (primary.has(name) || derivedOrder.includes(name)) {
      return;
    }
    if (PRIMARY_DATASET_NAMES.includes(name)) {
      primary.add(name);
      return;
    }
    if (!DERIVED_DATASET_NAMES.includes(name)) {
      throw new ValidationError(`Unknown dataset: ${name}`);
    }
    if (visited.has(name)) {
      return;
    }
    visited.add(name);
    for (const dependency of DATASET_DEPENDENCIES[name] ?? []) {
      add(dependency);
    }
    derivedOrder.push(name);
  }

  for (const name of requested) {
    add(name);
  }

  return {
    requested: [...requested],
    primary: [...primary],
    derived: derivedOrder,
  };
}

function studentKeyForRow(
  row: RawAnalyticsRow,
  hashToStudent?: Map<string, string>,
  nameToStudent?: Map<string, string>,
): string {
  if (typeof row.email === "string" && row.email.length > 0) {
    return row.email;
  }
  if (typeof row.student === "string" && row.student.length > 0) {
    return row.student;
  }
  if (typeof row.keyHash === "string" && hashToStudent?.has(row.keyHash)) {
    return hashToStudent.get(row.keyHash)!;
  }
  if (typeof row.api_key_id === "string") {
    if (hashToStudent?.has(row.api_key_id)) {
      return hashToStudent.get(row.api_key_id)!;
    }
    if (nameToStudent?.has(row.api_key_id)) {
      return nameToStudent.get(row.api_key_id)!;
    }
  }
  if (typeof row.keyName === "string" && nameToStudent?.has(row.keyName)) {
    return nameToStudent.get(row.keyName)!;
  }
  return String(
    row.email ?? row.keyName ?? row.keyHash ?? row.api_key_id ?? "Unknown",
  );
}

function pickTop(
  rows: RawAnalyticsRow[],
  field: string,
  metric: string,
): string | null {
  const totals = new Map<string, number>();
  for (const row of rows) {
    const value = row[field];
    if (value === null || value === undefined || value === "") {
      continue;
    }
    const key = String(value);
    totals.set(key, (totals.get(key) ?? 0) + sanitizeMetricValue(row[metric]));
  }
  let top: string | null = null;
  let topValue = -Infinity;
  for (const [key, value] of totals) {
    if (value > topValue || (value === topValue && top !== null && key < top)) {
      top = key;
      topValue = value;
    }
  }
  return top;
}

export function deriveSummaryRows(
  keyRows: RawAnalyticsRow[],
  metrics: string[],
  workspace?: { id: string; name: string; slug?: string },
): RawAnalyticsRow[] {
  const totals = sumMetricColumns(keyRows, metrics);
  const row: RawAnalyticsRow = {
    ...(workspace
      ? { workspaceId: workspace.id, workspaceName: workspace.name }
      : {}),
    keyCount: keyRows.length,
    keysWithUsage: keyRows.filter(
      (keyRow) => sanitizeMetricValue(keyRow.request_count) > 0,
    ).length,
    ...totals,
  };
  return [addDerivedMetrics(row)];
}

export function deriveGroupedRows(
  rows: RawAnalyticsRow[],
  groupBy: string[],
  metrics: string[],
): RawAnalyticsRow[] {
  return groupAndSumRows(rows, { groupBy, metrics }).map(addDerivedMetrics);
}

export function deriveWeeklyRows(
  sourceRows: RawAnalyticsRow[],
  dimensions: string[],
  metrics: string[],
): RawAnalyticsRow[] {
  const extraFields = ["keyHash", "keyName", "email", "section"].filter(
    (field) => sourceRows.some((row) => field in row),
  );
  return toWeeklyRows(sourceRows, {
    metrics,
    dimensions: [...dimensions, ...extraFields],
  }).map(addDerivedMetrics);
}

export interface StudentDerivationInput {
  keyRows: RawAnalyticsRow[];
  keyModelRows?: RawAnalyticsRow[];
  keyAppRows?: RawAnalyticsRow[];
  metrics: string[];
  classificationConfig?: CodingAgentConfig;
  identityConfig?: KeyIdentityConfig;
}

export function deriveStudentRows(
  input: StudentDerivationInput,
): RawAnalyticsRow[] {
  const {
    keyRows,
    keyModelRows = [],
    keyAppRows = [],
    metrics,
    classificationConfig,
    identityConfig,
  } = input;

  const hashToStudent = new Map<string, string>();
  const nameToStudent = new Map<string, string>();
  const students = new Map<
    string,
    {
      student: string;
      email: string | null;
      section: string | null;
      keyHashes: Set<string>;
      keyNames: Set<string>;
      keyIds: Set<string>;
      totals: Record<string, number>;
    }
  >();

  for (const row of keyRows) {
    const email =
      typeof row.email === "string" && row.email.length > 0 ? row.email : null;
    const keyName =
      typeof row.keyName === "string" && row.keyName.length > 0
        ? row.keyName
        : null;
    const student = email ?? keyName ?? String(row.api_key_id ?? "Unknown");
    const parsed =
      email || keyName
        ? null
        : parseKeyIdentity(String(row.api_key_id ?? ""), identityConfig);
    const resolvedEmail = email ?? parsed?.email ?? null;

    let entry = students.get(student);
    if (!entry) {
      entry = {
        student,
        email: resolvedEmail,
        section: typeof row.section === "string" ? row.section : null,
        keyHashes: new Set(),
        keyNames: new Set(),
        keyIds: new Set(),
        totals: Object.fromEntries(metrics.map((metric) => [metric, 0])),
      };
      students.set(student, entry);
    }
    if (resolvedEmail && !entry.email) {
      entry.email = resolvedEmail;
    }
    if (typeof row.section === "string" && row.section && !entry.section) {
      entry.section = row.section;
    }
    if (typeof row.keyHash === "string" && row.keyHash) {
      entry.keyHashes.add(row.keyHash);
    }
    if (keyName) {
      entry.keyNames.add(keyName);
    }
    const keyId = String(row.keyHash ?? keyName ?? row.api_key_id ?? "Unknown");
    entry.keyIds.add(keyId);
    for (const metric of metrics) {
      entry.totals[metric] += sanitizeMetricValue(row[metric]);
    }
  }

  for (const [student, entry] of students) {
    if (entry.email) {
      hashToStudent.set(student, entry.student);
      nameToStudent.set(entry.student, entry.student);
    }
    for (const hash of entry.keyHashes) {
      hashToStudent.set(hash, entry.student);
    }
    for (const name of entry.keyNames) {
      nameToStudent.set(name, entry.student);
    }
    void student;
  }

  const modelRowsByStudent = new Map<string, RawAnalyticsRow[]>();
  for (const row of keyModelRows) {
    const student = studentKeyForRow(row, hashToStudent, nameToStudent);
    const list = modelRowsByStudent.get(student) ?? [];
    list.push(row);
    modelRowsByStudent.set(student, list);
  }

  const appRowsByStudent = new Map<string, RawAnalyticsRow[]>();
  const codingTotals = new Map<
    string,
    { requests: number; tokens: number; spend: number }
  >();
  for (const row of keyAppRows) {
    const student = studentKeyForRow(row, hashToStudent, nameToStudent);
    const list = appRowsByStudent.get(student) ?? [];
    list.push(row);
    appRowsByStudent.set(student, list);

    const classification = classifyApp(row.app, classificationConfig);
    if (classification.isCodingAgent) {
      const totals = codingTotals.get(student) ?? {
        requests: 0,
        tokens: 0,
        spend: 0,
      };
      totals.requests += sanitizeMetricValue(row.request_count);
      totals.tokens += sanitizeMetricValue(row.tokens_total);
      totals.spend += sanitizeMetricValue(row.total_usage);
      codingTotals.set(student, totals);
    }
  }

  return [...students.values()]
    .map((entry) => {
      const studentModels = modelRowsByStudent.get(entry.student) ?? [];
      const studentApps = appRowsByStudent.get(entry.student) ?? [];
      const coding = codingTotals.get(entry.student) ?? {
        requests: 0,
        tokens: 0,
        spend: 0,
      };
      const totalTokens = sanitizeMetricValue(entry.totals.tokens_total);
      const row: RawAnalyticsRow = {
        student: entry.student,
        email: entry.email,
        section: entry.section,
        keyCount: entry.keyIds.size,
        keyHashes: [...entry.keyHashes],
        keyNames: [...entry.keyNames],
        topModel: pickTop(studentModels, "model", "tokens_total"),
        topApp: pickTop(studentApps, "app", "tokens_total"),
        codingAgentRequests: coding.requests,
        codingAgentTokens: coding.tokens,
        codingAgentSpend: coding.spend,
        codingAgentShare: totalTokens === 0 ? 0 : coding.tokens / totalTokens,
        hasUsage:
          sanitizeMetricValue(entry.totals.request_count) > 0 ||
          totalTokens > 0,
        ...entry.totals,
      };
      return addDerivedMetrics(row);
    })
    .sort((left, right) =>
      String(left.student).localeCompare(String(right.student)),
    );
}

export function deriveSectionRows(
  studentRows: RawAnalyticsRow[],
  metrics: string[],
): RawAnalyticsRow[] {
  const grouped = new Map<string, RawAnalyticsRow[]>();
  for (const row of studentRows) {
    const section =
      typeof row.section === "string" && row.section.length > 0
        ? row.section
        : "Unassigned";
    const list = grouped.get(section) ?? [];
    list.push(row);
    grouped.set(section, list);
  }

  return [...grouped.entries()]
    .map(([section, rows]) => {
      const totals = sumMetricColumns(rows, metrics);
      return addDerivedMetrics({
        section,
        studentCount: rows.length,
        activeStudentCount: rows.filter((row) => Boolean(row.hasUsage)).length,
        keyCount: rows.reduce(
          (sum, row) => sum + sanitizeMetricValue(row.keyCount),
          0,
        ),
        ...totals,
      });
    })
    .sort((left, right) =>
      String(left.section).localeCompare(String(right.section)),
    );
}

export function deriveCodingAgentAppModels(
  appModelRows: RawAnalyticsRow[],
  classificationConfig?: CodingAgentConfig,
): RawAnalyticsRow[] {
  return annotateCodingAgentRows(appModelRows, classificationConfig, "app")
    .filter((row) => row.isCodingAgent)
    .map(addDerivedMetrics);
}

export function deriveCodingAgentModels(
  appModelRows: RawAnalyticsRow[],
  metrics: string[],
  classificationConfig?: CodingAgentConfig,
): RawAnalyticsRow[] {
  return deriveGroupedRows(
    deriveCodingAgentAppModels(appModelRows, classificationConfig),
    ["model"],
    metrics,
  );
}

export function deriveCodingAgentWeekly(
  dailyKeyAppRows: RawAnalyticsRow[],
  metrics: string[],
  classificationConfig?: CodingAgentConfig,
): RawAnalyticsRow[] {
  const dates = dailyKeyAppRows
    .map((row) => String(row.date ?? "").slice(0, 10))
    .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))
    .sort();
  const lastDate = dates.at(-1);

  const weeks = new Map<
    string,
    {
      totals: Record<string, number>;
      users: Set<string>;
    }
  >();

  for (const row of dailyKeyAppRows) {
    const classification = classifyApp(row.app, classificationConfig);
    if (!classification.isCodingAgent) {
      continue;
    }
    const date = String(row.date ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      continue;
    }
    const weekStart = getIsoWeekStart(date);
    let bucket = weeks.get(weekStart);
    if (!bucket) {
      bucket = {
        totals: Object.fromEntries(metrics.map((metric) => [metric, 0])),
        users: new Set(),
      };
      weeks.set(weekStart, bucket);
    }
    for (const metric of metrics) {
      bucket.totals[metric] += sanitizeMetricValue(row[metric]);
    }
    bucket.users.add(
      String(
        row.email ?? row.keyHash ?? row.keyName ?? row.api_key_id ?? "Unknown",
      ),
    );
  }

  return [...weeks.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([weekStart, bucket]) =>
      addDerivedMetrics({
        weekStart,
        weekEnd: getIsoWeekEnd(weekStart),
        isPartialWeek: isPartialIsoWeek(weekStart, lastDate),
        activeAgentUsers: bucket.users.size,
        ...bucket.totals,
      }),
    );
}
