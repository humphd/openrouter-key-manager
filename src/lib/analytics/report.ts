import type { RawAnalyticsRow } from "../api-client.js";
import type { Workspace } from "@openrouter/sdk/models";
import type {
  AnalyticsCollectResult,
  AnalyticsDatasetResult,
} from "../../commands/analytics-collect.js";
import type { CodingAgentConfig } from "./classify.js";
import { classifyApp, type AppCategory } from "./classify.js";
import {
  addDerivedMetrics,
  computeHistogram,
  computeProjectionScenarios,
  summarizeValues,
  sumMetricColumns,
  toCumulativeRows,
  type HistogramBucket,
  type MetricSummary,
  type ProjectionScenario,
} from "./derive.js";
import type { OutlierDescriptor } from "./outlier.js";
import { sanitizeMetricValue } from "./normalize.js";
import type { AnalyticsRange } from "./range.js";

export type ReportTheme = "light" | "dark" | "auto";

export interface AnalyticsReportData {
  workspace: Pick<Workspace, "id" | "name" | "slug">;
  range: AnalyticsRange;
  coverage: { firstDate: string | null; lastDate: string | null };
  summary: RawAnalyticsRow;
  summaryMetrics: string[];
  weekly: RawAnalyticsRow[];
  cumulative: RawAnalyticsRow[];
  models: RawAnalyticsRow[];
  apps: Array<
    RawAnalyticsRow & { appCategory: AppCategory; isCodingAgent: boolean }
  >;
  appCategoryTotals: Record<
    AppCategory,
    { requests: number; tokens: number; spend: number; tokenShare: number }
  >;
  cacheCostMetrics: Array<{ metric: string; value: number }>;
  outlier: OutlierDescriptor | null;
  outlierComparison: Array<{
    metric: string;
    withOutlier: number;
    withoutOutlier: number;
  }>;
  projections: ProjectionScenario[];
  distributions: Array<{
    entity: string;
    metric: string;
    summary: MetricSummary;
    histogram: HistogramBucket[];
  }>;
  sections: RawAnalyticsRow[];
  studentsRows: RawAnalyticsRow[];
  keysRows: RawAnalyticsRow[];
  studentsMetrics: string[];
  keysMetrics: string[];
  notes: string[];
}

function rowsFor(
  collection: AnalyticsCollectResult,
  name: string,
  excludeOutlier: boolean,
): AnalyticsDatasetResult | undefined {
  if (excludeOutlier && collection.excludingOutlierDatasets?.[name]) {
    return collection.excludingOutlierDatasets[name];
  }
  return collection.datasets[name];
}

function defaultSource(
  collection: AnalyticsCollectResult,
  name: string,
  excludeOutlier: boolean,
): AnalyticsDatasetResult | undefined {
  return (
    rowsFor(collection, name, excludeOutlier) ??
    rowsFor(collection, name, false)
  );
}

function sumRows(rows: RawAnalyticsRow[], metrics: string[]): RawAnalyticsRow {
  return addDerivedMetrics(sumMetricColumns(rows, metrics));
}

export function buildAnalyticsReportData(
  collection: AnalyticsCollectResult,
  options: {
    excludeOutlier?: boolean;
    classificationConfig?: CodingAgentConfig;
    projectionWeeks?: number;
    adoptionScenarios?: number[];
  } = {},
): AnalyticsReportData {
  const excludeOutlier = Boolean(
    options.excludeOutlier && collection.excludingOutlierDatasets,
  );
  const summaryDataset = defaultSource(collection, "summary", excludeOutlier);
  const keysDataset = defaultSource(collection, "keys", excludeOutlier);
  const studentsDataset = defaultSource(collection, "students", excludeOutlier);
  const weeklyDataset = defaultSource(collection, "weekly", excludeOutlier);
  const modelsDataset = defaultSource(collection, "models", excludeOutlier);
  const appsDataset = defaultSource(collection, "apps", excludeOutlier);
  const sectionsDataset = defaultSource(collection, "sections", excludeOutlier);
  const codingWeeklyDataset = defaultSource(
    collection,
    "coding-agent-weekly",
    excludeOutlier,
  );

  const summaryMetrics = summaryDataset?.metrics ??
    keysDataset?.metrics ?? [
      "request_count",
      "total_usage",
      "tokens_total",
      "tokens_prompt",
      "cached_tokens",
    ];
  const summaryRow =
    summaryDataset?.rows[0] ??
    (keysDataset
      ? sumRows(keysDataset.rows, summaryMetrics)
      : addDerivedMetrics(
          Object.fromEntries(summaryMetrics.map((metric) => [metric, 0])),
        ));

  const weeklyRows = weeklyDataset?.rows ?? [];
  const cumulativeRows = toCumulativeRows(weeklyRows, {
    metrics: ["request_count", "total_usage", "tokens_total"].filter((metric) =>
      weeklyRows.some((row) => metric in row),
    ),
    dateField: "weekStart",
  });

  const modelRows = [...(modelsDataset?.rows ?? [])].sort(
    (left, right) =>
      sanitizeMetricValue(right.tokens_total) -
        sanitizeMetricValue(left.tokens_total) ||
      sanitizeMetricValue(right.total_usage) -
        sanitizeMetricValue(left.total_usage),
  );

  const apps: AnalyticsReportData["apps"] = (appsDataset?.rows ?? []).map(
    (row) => {
      const classification = classifyApp(row.app, options.classificationConfig);
      return {
        ...row,
        app: classification.app,
        appCategory: classification.category,
        isCodingAgent: classification.isCodingAgent,
      } as AnalyticsReportData["apps"][number];
    },
  );
  apps.sort(
    (left, right) =>
      sanitizeMetricValue(right.tokens_total) -
      sanitizeMetricValue(left.tokens_total),
  );

  const categoryTotals: Record<
    AppCategory,
    { requests: number; tokens: number; spend: number; tokenShare: number }
  > = {
    "coding-agent": { requests: 0, tokens: 0, spend: 0, tokenShare: 0 },
    other: { requests: 0, tokens: 0, spend: 0, tokenShare: 0 },
    unknown: { requests: 0, tokens: 0, spend: 0, tokenShare: 0 },
  };
  for (const row of apps) {
    const target = categoryTotals[row.appCategory];
    target.requests += sanitizeMetricValue(row.request_count);
    target.tokens += sanitizeMetricValue(row.tokens_total);
    target.spend += sanitizeMetricValue(row.total_usage);
  }
  const totalAppTokens = Object.values(categoryTotals).reduce(
    (sum, category) => sum + category.tokens,
    0,
  );
  for (const category of Object.values(categoryTotals)) {
    category.tokenShare =
      totalAppTokens === 0 ? 0 : category.tokens / totalAppTokens;
  }

  const cacheCostMetricNames = [
    "tokens_total",
    "tokens_prompt",
    "tokens_completion",
    "reasoning_tokens",
    "cached_tokens",
    "cache_write_tokens",
    "uncached_input_tokens",
    "usage_cache",
    "usage_web",
    "usage_file",
    "usage_upstream",
    "credits_usage",
  ];
  const cacheCostMetrics = cacheCostMetricNames
    .filter((metric) => metric in summaryRow)
    .map((metric) => ({
      metric,
      value: sanitizeMetricValue(summaryRow[metric]),
    }));

  let outlierComparison: AnalyticsReportData["outlierComparison"] = [];
  if (collection.outlier && collection.excludingOutlierDatasets) {
    const baseSummary = collection.datasets.summary?.rows[0];
    const excludingSummary =
      collection.excludingOutlierDatasets.summary?.rows[0];
    if (baseSummary && excludingSummary) {
      outlierComparison = ["request_count", "total_usage", "tokens_total"]
        .filter((metric) => metric in baseSummary || metric in excludingSummary)
        .map((metric) => ({
          metric,
          withOutlier: sanitizeMetricValue(baseSummary[metric]),
          withoutOutlier: sanitizeMetricValue(excludingSummary[metric]),
        }));
    }
  }

  const studentRows = studentsDataset?.rows ?? [];
  const keyRows = keysDataset?.rows ?? [];
  const distributionSource = studentRows.length > 0 ? studentRows : keyRows;
  const entity = studentRows.length > 0 ? "student" : "key";
  const distributions = ["tokens_total", "total_usage", "request_count"].map(
    (metric) => {
      const values = distributionSource.map((row) =>
        sanitizeMetricValue(row[metric]),
      );
      return {
        entity,
        metric,
        summary: summarizeValues(values),
        histogram: computeHistogram(values, 5),
      };
    },
  );

  const codingWeeklyRows = codingWeeklyDataset?.rows ?? [];
  const activeStudents =
    studentRows.length > 0
      ? studentRows.filter((row) => Boolean(row.hasUsage)).length
      : keyRows.filter((row) => sanitizeMetricValue(row.request_count) > 0)
          .length;
  const fullCodingWeeks = codingWeeklyRows.filter(
    (row) =>
      !row.isPartialWeek && sanitizeMetricValue(row.activeAgentUsers) > 0,
  );
  const latestFullWeek = fullCodingWeeks.at(-1);
  const observedAdoption =
    latestFullWeek && activeStudents > 0
      ? Math.min(
          1,
          sanitizeMetricValue(latestFullWeek.activeAgentUsers) / activeStudents,
        )
      : 0;
  const adoptionScenarios =
    options.adoptionScenarios ??
    [Number(observedAdoption.toFixed(4)), 0.75, 0.9, 1].filter(
      (value) => value > 0 && value <= 1,
    );
  const uniqueAdoptions = [
    ...new Set(adoptionScenarios.map((value) => Number(value.toFixed(4)))),
  ].sort((left, right) => left - right);

  const projections =
    activeStudents > 0
      ? computeProjectionScenarios({
          weekly: codingWeeklyRows.map((row) => ({
            weekStart: String(row.weekStart ?? ""),
            tokens: sanitizeMetricValue(row.tokens_total),
            activeAgentUsers: sanitizeMetricValue(row.activeAgentUsers),
            isPartialWeek: Boolean(row.isPartialWeek),
          })),
          activeStudents,
          weeks: options.projectionWeeks ?? 14,
          adoptions: uniqueAdoptions,
        })
      : [];

  return {
    workspace: collection.workspace,
    range: collection.range,
    coverage: collection.manifest.actualCoverage,
    summary: summaryRow,
    summaryMetrics,
    weekly: weeklyRows,
    cumulative: cumulativeRows,
    models: modelRows,
    apps,
    appCategoryTotals: categoryTotals,
    cacheCostMetrics,
    outlier: collection.outlier,
    outlierComparison,
    projections,
    distributions,
    sections: sectionsDataset?.rows ?? [],
    studentsRows: studentRows,
    keysRows: keyRows,
    studentsMetrics: studentsDataset?.metrics ?? summaryMetrics,
    keysMetrics: keysDataset?.metrics ?? summaryMetrics,
    notes: collection.manifest.notes,
  };
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function numberValue(value: unknown): number {
  return sanitizeMetricValue(value);
}

function fmtNumber(value: unknown): string {
  const numeric = numberValue(value);
  return numeric.toLocaleString("en-US", {
    maximumFractionDigits: 0,
  });
}

function fmtDecimal(value: unknown, digits: number = 4): string {
  return numberValue(value).toFixed(digits);
}

function fmtCurrency(value: unknown): string {
  return `$${numberValue(value).toFixed(4)}`;
}

function fmtPercent(value: unknown): string {
  return `${(numberValue(value) * 100).toFixed(2)}%`;
}

function renderBarChartSvg(
  rows: RawAnalyticsRow[],
  labelField: string,
  valueField: string,
  options: { height?: number; width?: number; partialField?: string } = {},
): string {
  if (rows.length === 0) {
    return `<p class="muted">No chart data available.</p>`;
  }
  const width = options.width ?? 860;
  const height = options.height ?? 220;
  const padding = { top: 18, right: 18, bottom: 30, left: 58 };
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = height - padding.top - padding.bottom;
  const values = rows.map((row) => numberValue(row[valueField]));
  const max = Math.max(...values, 1);
  const slot = chartWidth / rows.length;
  const barWidth = Math.max(3, slot * 0.68);

  const bars = rows
    .map((row, index) => {
      const value = values[index];
      const barHeight = (value / max) * chartHeight;
      const x = padding.left + index * slot + (slot - barWidth) / 2;
      const y = padding.top + chartHeight - barHeight;
      const label = String(row[labelField] ?? "");
      const partial = options.partialField
        ? Boolean(row[options.partialField])
        : false;
      return `<g><title>${escapeHtml(label)}: ${fmtNumber(value)}${partial ? " (partial)" : ""}</title><rect class="bar${partial ? " partial" : ""}" x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${barWidth.toFixed(2)}" height="${barHeight.toFixed(2)}" rx="2"/></g>`;
    })
    .join("");

  const labelStep = Math.max(1, Math.ceil(rows.length / 8));
  const labels = rows
    .map((row, index) => {
      if (index % labelStep !== 0 && index !== rows.length - 1) {
        return "";
      }
      const x = padding.left + index * slot + slot / 2;
      return `<text class="chart-label" x="${x.toFixed(2)}" y="${height - 10}" text-anchor="middle">${escapeHtml(row[labelField])}</text>`;
    })
    .join("");

  return `<svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(valueField)} by ${escapeHtml(labelField)}">
    <line class="axis" x1="${padding.left}" y1="${padding.top + chartHeight}" x2="${width - padding.right}" y2="${padding.top + chartHeight}"/>
    <text class="chart-axis-label" x="4" y="${padding.top + 4}">${fmtNumber(max)}</text>
    ${bars}
    ${labels}
  </svg>`;
}

function renderLineChartSvg(
  rows: RawAnalyticsRow[],
  labelField: string,
  valueField: string,
  options: { height?: number; width?: number } = {},
): string {
  if (rows.length === 0) {
    return `<p class="muted">No chart data available.</p>`;
  }
  const width = options.width ?? 860;
  const height = options.height ?? 220;
  const padding = { top: 18, right: 18, bottom: 30, left: 66 };
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = height - padding.top - padding.bottom;
  const values = rows.map((row) => numberValue(row[valueField]));
  const max = Math.max(...values, 1);
  const stepX = rows.length > 1 ? chartWidth / (rows.length - 1) : 0;

  const points = rows.map((row, index) => {
    const x =
      rows.length > 1
        ? padding.left + index * stepX
        : padding.left + chartWidth / 2;
    const y = padding.top + chartHeight - (values[index] / max) * chartHeight;
    return {
      x,
      y,
      label: String(row[labelField] ?? ""),
      value: values[index],
    };
  });
  const polyline = points
    .map((point) => `${point.x.toFixed(2)},${point.y.toFixed(2)}`)
    .join(" ");

  const labels = points
    .map((point, index) => {
      const labelStep = Math.max(1, Math.ceil(points.length / 8));
      if (index % labelStep !== 0 && index !== points.length - 1) {
        return "";
      }
      return `<text class="chart-label" x="${point.x.toFixed(2)}" y="${height - 10}" text-anchor="middle">${escapeHtml(point.label)}</text>`;
    })
    .join("");
  const dots = points
    .map(
      (point) =>
        `<g><title>${escapeHtml(point.label)}: ${fmtNumber(point.value)}</title><circle class="dot" cx="${point.x.toFixed(2)}" cy="${point.y.toFixed(2)}" r="3"/></g>`,
    )
    .join("");

  return `<svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="cumulative ${escapeHtml(valueField)} by ${escapeHtml(labelField)}">
    <line class="axis" x1="${padding.left}" y1="${padding.top + chartHeight}" x2="${width - padding.right}" y2="${padding.top + chartHeight}"/>
    <text class="chart-axis-label" x="4" y="${padding.top + 4}">${fmtNumber(max)}</text>
    <polyline class="line" points="${polyline}"/>
    ${dots}
    ${labels}
  </svg>`;
}

function renderMetricTable(
  rows: RawAnalyticsRow[],
  columns: Array<{
    key: string;
    label: string;
    format?: (value: unknown) => string;
  }>,
): string {
  if (rows.length === 0) {
    return `<p class="muted">No data available.</p>`;
  }
  const head = columns
    .map((column) => `<th>${escapeHtml(column.label)}</th>`)
    .join("");
  const body = rows
    .map(
      (row) =>
        `<tr>${columns
          .map((column) => {
            const raw = row[column.key];
            const display = column.format
              ? column.format(raw)
              : typeof raw === "number"
                ? fmtNumber(raw)
                : escapeHtml(raw ?? "");
            return `<td>${display}</td>`;
          })
          .join("")}</tr>`,
    )
    .join("");
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

export interface RenderAnalyticsReportOptions {
  anonymize?: boolean;
  includeIndividualRows?: boolean;
  theme?: ReportTheme;
  generatedAt?: Date;
}

export function renderAnalyticsReportHtml(
  data: AnalyticsReportData,
  options: RenderAnalyticsReportOptions = {},
): string {
  const anonymize = options.anonymize ?? false;
  const includeIndividualRows = options.includeIndividualRows ?? !anonymize;
  const theme = options.theme ?? "light";
  const generatedAt = (options.generatedAt ?? new Date()).toISOString();

  const totalRequests = numberValue(data.summary.request_count);
  const totalSpend = numberValue(data.summary.total_usage);
  const totalTokens = numberValue(data.summary.tokens_total);
  const cacheHitRate = numberValue(data.summary.cacheHitRate);
  const blended = numberValue(data.summary.blendedCostPerMillion);
  const activeStudents = data.studentsRows.filter((row) =>
    Boolean(row.hasUsage),
  ).length;
  const activeKeys = data.keysRows.filter(
    (row) => numberValue(row.request_count) > 0,
  ).length;
  const entityCount = anonymize
    ? activeStudents > 0
      ? `${activeStudents} active students`
      : `${activeKeys} active keys`
    : `${data.studentsRows.length} students / ${data.keysRows.length} keys`;

  const outlierSection = data.outlier
    ? `<section class="card">
      <h2>Outlier comparison</h2>
      <p class="muted">${
        anonymize
          ? `An outlier (${escapeHtml(data.outlier.metric)} share ${fmtPercent(data.outlier.share)}) was detected${
              data.outlierComparison.length > 0
                ? " and excluded from the comparison totals."
                : "."
            }`
          : `Outlier: ${escapeHtml(
              data.outlier.email ??
                data.outlier.keyNames[0] ??
                data.outlier.apiKeyId,
            )} — ${escapeHtml(data.outlier.metric)} share ${fmtPercent(data.outlier.share)}.${
              data.outlierComparison.length > 0
                ? " Comparison includes with/without outlier totals."
                : ""
            }`
      }</p>
      ${
        data.outlierComparison.length > 0
          ? renderMetricTable(data.outlierComparison, [
              { key: "metric", label: "Metric" },
              { key: "withOutlier", label: "With outlier", format: fmtNumber },
              {
                key: "withoutOutlier",
                label: "Without outlier",
                format: fmtNumber,
              },
            ])
          : ""
      }
    </section>`
    : "";

  const weeklyChart = renderBarChartSvg(
    data.weekly,
    "weekStart",
    "tokens_total",
    { partialField: "isPartialWeek" },
  );
  const requestsChart = renderBarChartSvg(
    data.weekly,
    "weekStart",
    "request_count",
    { partialField: "isPartialWeek", height: 170 },
  );
  const cumulativeChart = renderLineChartSvg(
    data.cumulative,
    "weekStart",
    "cumulative_tokens_total",
  );

  const modelTable = renderMetricTable(data.models.slice(0, 15), [
    { key: "model", label: "Model" },
    { key: "request_count", label: "Requests", format: fmtNumber },
    { key: "tokens_total", label: "Tokens", format: fmtNumber },
    { key: "total_usage", label: "Spend", format: fmtCurrency },
    { key: "cacheHitRate", label: "Cache hit", format: fmtPercent },
    {
      key: "blendedCostPerMillion",
      label: "Blended $/1M",
      format: (value) => `$${fmtDecimal(value, 2)}`,
    },
  ]);

  const appRows = data.apps.map((row) => ({
    ...row,
    category: row.appCategory,
  }));
  const appTable = renderMetricTable(appRows.slice(0, 15), [
    { key: "app", label: "App" },
    { key: "category", label: "Category" },
    { key: "request_count", label: "Requests", format: fmtNumber },
    { key: "tokens_total", label: "Tokens", format: fmtNumber },
    { key: "total_usage", label: "Spend", format: fmtCurrency },
  ]);

  const categoryRows = (
    ["coding-agent", "other", "unknown"] as AppCategory[]
  ).map((category) => ({
    category,
    ...data.appCategoryTotals[category],
  }));
  const categoryTable = renderMetricTable(categoryRows, [
    { key: "category", label: "Category" },
    { key: "requests", label: "Requests", format: fmtNumber },
    { key: "tokens", label: "Tokens", format: fmtNumber },
    { key: "spend", label: "Spend", format: fmtCurrency },
    { key: "tokenShare", label: "Token share", format: fmtPercent },
  ]);

  const cacheCostTable = renderMetricTable(data.cacheCostMetrics, [
    { key: "metric", label: "Metric" },
    { key: "value", label: "Value", format: (value) => fmtDecimal(value, 4) },
  ]);

  const projectionTable = renderMetricTable(
    data.projections as unknown as RawAnalyticsRow[],
    [
      { key: "base", label: "Base" },
      { key: "adoption", label: "Adoption", format: fmtPercent },
      {
        key: "perAgentUserWeeklyTokens",
        label: "Tokens / agent user / week",
        format: fmtNumber,
      },
      { key: "perStudentTokens", label: "Tokens / student", format: fmtNumber },
      { key: "cohortTokens", label: "Cohort tokens", format: fmtNumber },
      { key: "weeks", label: "Weeks" },
    ],
  );

  const distributionTable = renderMetricTable(
    data.distributions.map((entry) => ({
      entity: entry.entity,
      metric: entry.metric,
      count: entry.summary.count,
      min: entry.summary.min,
      average: entry.summary.average,
      median: entry.summary.median,
      max: entry.summary.max,
    })),
    [
      { key: "entity", label: "Entity" },
      { key: "metric", label: "Metric" },
      { key: "count", label: "Count", format: fmtNumber },
      { key: "min", label: "Min", format: fmtDecimal },
      { key: "average", label: "Average", format: fmtDecimal },
      { key: "median", label: "Median", format: fmtDecimal },
      { key: "max", label: "Max", format: fmtDecimal },
    ],
  );

  const histogramHtml = data.distributions
    .map((entry) => {
      const maxCount = Math.max(
        ...entry.histogram.map((bucket) => bucket.count),
        1,
      );
      const bars = entry.histogram
        .map(
          (bucket) =>
            `<div class="hist-row"><span class="hist-label">${escapeHtml(bucket.label)}</span><span class="hist-track"><span class="hist-fill" style="width:${((bucket.count / maxCount) * 100).toFixed(1)}%"></span></span><span class="hist-count">${bucket.count}</span></div>`,
        )
        .join("");
      return `<div class="histogram"><h3>${escapeHtml(entry.metric)} (${escapeHtml(entry.entity)})</h3>${bars}</div>`;
    })
    .join("");

  const sectionsTable =
    data.sections.length > 0
      ? renderMetricTable(data.sections, [
          { key: "section", label: "Section" },
          { key: "studentCount", label: "Students", format: fmtNumber },
          {
            key: "activeStudentCount",
            label: "Active",
            format: fmtNumber,
          },
          { key: "keyCount", label: "Keys", format: fmtNumber },
          { key: "request_count", label: "Requests", format: fmtNumber },
          { key: "tokens_total", label: "Tokens", format: fmtNumber },
          { key: "total_usage", label: "Spend", format: fmtCurrency },
        ])
      : `<p class="muted">No section rollup available.</p>`;

  let individualHtml: string;
  if (anonymize) {
    individualHtml = `<section class="card"><h2>Individual rows</h2><p class="muted">Omitted in anonymized mode. Only aggregate totals, distributions, and group rollups are included.</p></section>`;
  } else if (!includeIndividualRows) {
    individualHtml = `<section class="card"><h2>Individual rows</h2><p class="muted">Individual rows were disabled for this report.</p></section>`;
  } else {
    const studentTable = renderMetricTable(data.studentsRows.slice(0, 200), [
      { key: "student", label: "Student" },
      { key: "section", label: "Section" },
      { key: "keyCount", label: "Keys", format: fmtNumber },
      { key: "topModel", label: "Top model" },
      { key: "topApp", label: "Top app" },
      { key: "request_count", label: "Requests", format: fmtNumber },
      { key: "tokens_total", label: "Tokens", format: fmtNumber },
      { key: "total_usage", label: "Spend", format: fmtCurrency },
    ]);
    const keyTable = renderMetricTable(data.keysRows.slice(0, 200), [
      { key: "keyName", label: "Key" },
      { key: "keyHash", label: "Hash" },
      { key: "request_count", label: "Requests", format: fmtNumber },
      { key: "tokens_total", label: "Tokens", format: fmtNumber },
      { key: "total_usage", label: "Spend", format: fmtCurrency },
    ]);
    individualHtml = `<section class="card"><h2>Student rollup</h2>${studentTable}</section>
      <section class="card"><h2>Key usage</h2>${keyTable}</section>`;
  }

  const methodologyNotes = [
    `Requested range: ${escapeHtml(data.range.start)} → ${escapeHtml(data.range.end)} (UTC, half-open).`,
    `Actual observed coverage: ${escapeHtml(data.coverage.firstDate ?? "n/a")} → ${escapeHtml(data.coverage.lastDate ?? "n/a")}.`,
    `Weekly rollups use ISO weeks starting Monday UTC; partial weeks are flagged.`,
    ...data.notes.map((note) => escapeHtml(note)),
  ];

  return `<!DOCTYPE html>
<html lang="en" data-theme="${escapeHtml(theme)}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>OpenRouter Analytics Report${anonymize ? " (Anonymized)" : ""}</title>
  <style>
    :root {
      --bg: #f5f7fb;
      --panel: #ffffff;
      --text: #1f2937;
      --muted: #6b7280;
      --border: #e5e7eb;
      --accent: #2563eb;
      --accent-2: #7c3aed;
      --good: #059669;
      --warn: #d97706;
      --bar: #93c5fd;
      --bar-partial: #fbbf24;
    }
    html[data-theme="dark"] {
      --bg: #0b1120;
      --panel: #111827;
      --text: #e5e7eb;
      --muted: #9ca3af;
      --border: #1f2937;
      --accent: #60a5fa;
      --accent-2: #a78bfa;
      --good: #34d399;
      --warn: #fbbf24;
      --bar: #3b82f6;
      --bar-partial: #f59e0b;
    }
    html[data-theme="auto"] {
      color-scheme: light dark;
    }
    @media (prefers-color-scheme: dark) {
      html[data-theme="auto"] {
        --bg: #0b1120;
        --panel: #111827;
        --text: #e5e7eb;
        --muted: #9ca3af;
        --border: #1f2937;
        --accent: #60a5fa;
        --accent-2: #a78bfa;
        --good: #34d399;
        --warn: #fbbf24;
        --bar: #3b82f6;
        --bar-partial: #f59e0b;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      line-height: 1.5;
    }
    .container { max-width: 1280px; margin: 0 auto; }
    h1 { margin: 0 0 4px; font-size: 1.8rem; }
    h2 { margin: 0 0 14px; font-size: 1.2rem; }
    h3 { margin: 0 0 8px; font-size: 0.95rem; color: var(--muted); }
    .muted { color: var(--muted); font-size: 0.9rem; }
    .header { margin-bottom: 20px; }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 20px;
      margin-bottom: 20px;
      box-shadow: 0 1px 2px rgba(0,0,0,0.04);
    }
    .kpis {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
      gap: 14px;
    }
    .kpi {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 16px;
    }
    .kpi-value { font-size: 1.6rem; font-weight: 700; color: var(--accent); }
    .kpi-label { font-size: 0.75rem; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
    table { width: 100%; border-collapse: collapse; font-size: 0.88rem; }
    th, td { padding: 8px 10px; border-bottom: 1px solid var(--border); text-align: left; }
    th { color: var(--muted); font-weight: 600; white-space: nowrap; }
    td { font-variant-numeric: tabular-nums; }
    .chart { width: 100%; height: auto; display: block; margin-top: 8px; }
    .axis { stroke: var(--border); stroke-width: 1; }
    .bar { fill: var(--bar); }
    .bar.partial { fill: var(--bar-partial); }
    .line { fill: none; stroke: var(--accent-2); stroke-width: 2.5; }
    .dot { fill: var(--accent-2); }
    .chart-label, .chart-axis-label { fill: var(--muted); font-size: 11px; }
    .histogram { margin-bottom: 14px; }
    .hist-row { display: grid; grid-template-columns: 120px 1fr 40px; gap: 8px; align-items: center; font-size: 0.82rem; margin-bottom: 4px; }
    .hist-track { height: 12px; background: var(--border); border-radius: 6px; overflow: hidden; display: block; }
    .hist-fill { height: 100%; background: var(--accent); display: block; }
    .hist-count { text-align: right; color: var(--muted); }
    footer { color: var(--muted); font-size: 0.8rem; margin-top: 10px; }
    @media print {
      :root, html[data-theme="dark"], html[data-theme="auto"] {
        --bg: #ffffff; --panel: #ffffff; --text: #000000; --muted: #555555; --border: #dddddd; --bar: #93c5fd; --bar-partial: #fbbf24;
      }
      body { padding: 0; background: #fff; }
      .card { break-inside: avoid; box-shadow: none; }
      .chart { break-inside: avoid; }
    }
  </style>
</head>
<body>
  <div class="container">
    <header class="header">
      <h1>OpenRouter Analytics Report${anonymize ? " — Anonymized" : ""}</h1>
      <div class="muted">Workspace: ${escapeHtml(data.workspace.name)} (${escapeHtml(data.workspace.slug)})</div>
      <div class="muted">Range: ${escapeHtml(data.range.start)} → ${escapeHtml(data.range.end)} · Observed: ${escapeHtml(data.coverage.firstDate ?? "n/a")} → ${escapeHtml(data.coverage.lastDate ?? "n/a")}</div>
      <div class="muted">Generated: ${escapeHtml(generatedAt)}</div>
    </header>

    <section class="kpis">
      <div class="kpi"><div class="kpi-value">${fmtNumber(totalRequests)}</div><div class="kpi-label">Requests</div></div>
      <div class="kpi"><div class="kpi-value">${fmtCurrency(totalSpend)}</div><div class="kpi-label">Total Spend</div></div>
      <div class="kpi"><div class="kpi-value">${fmtNumber(totalTokens)}</div><div class="kpi-label">Tokens</div></div>
      <div class="kpi"><div class="kpi-value">${fmtPercent(cacheHitRate)}</div><div class="kpi-label">Cache Hit Rate</div></div>
      <div class="kpi"><div class="kpi-value">$${fmtDecimal(blended, 2)}</div><div class="kpi-label">Blended $/1M</div></div>
      <div class="kpi"><div class="kpi-value">${escapeHtml(entityCount)}</div><div class="kpi-label">Population</div></div>
    </section>

    ${outlierSection}

    <section class="card">
      <h2>Weekly tokens</h2>
      <p class="muted">Bars marked as partial represent incomplete ISO weeks.</p>
      ${weeklyChart}
    </section>

    <section class="card">
      <h2>Weekly requests</h2>
      ${requestsChart}
    </section>

    <section class="card">
      <h2>Cumulative tokens</h2>
      ${cumulativeChart}
    </section>

    <section class="card">
      <h2>Models</h2>
      ${modelTable}
    </section>

    <section class="card">
      <h2>Apps</h2>
      ${appTable}
      <h2 style="margin-top:20px">Coding-agent vs other usage</h2>
      ${categoryTable}
    </section>

    <section class="card">
      <h2>Cache and cost detail</h2>
      ${cacheCostTable}
    </section>

    <section class="card">
      <h2>Projection scenarios</h2>
      <p class="muted">Derived from full weeks of coding-agent usage and active student counts. Partial weeks are excluded.</p>
      ${projectionTable}
    </section>

    <section class="card">
      <h2>Usage distributions</h2>
      ${distributionTable}
      ${histogramHtml}
    </section>

    <section class="card">
      <h2>Section rollup</h2>
      ${sectionsTable}
    </section>

    ${individualHtml}

    <section class="card">
      <h2>Methodology</h2>
      <ul>
        ${methodologyNotes.map((note) => `<li>${note}</li>`).join("")}
      </ul>
    </section>

    <footer>Generated by openrouter-key-manager analytics report. All timestamps and ranges are UTC.</footer>
  </div>
</body>
</html>`;
}
