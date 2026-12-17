import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { ValidationError } from "../utils/errors.js";
import {
  analyticsCollect,
  type AnalyticsCollectOptions,
  type AnalyticsCollectResult,
} from "./analytics-collect.js";
import {
  assertAnonymizedOutput,
  collectIdentifiers,
} from "../lib/analytics/anonymize.js";
import { writePdfFromHtml } from "../lib/analytics/pdf.js";
import {
  buildAnalyticsReportData,
  renderAnalyticsReportHtml,
  type AnalyticsReportData,
  type ReportTheme,
} from "../lib/analytics/report.js";
import type { AnalyticsRange } from "../lib/analytics/range.js";
import type { OutlierDescriptor } from "../lib/analytics/outlier.js";
import type { AnalyticsCollectionManifest } from "./analytics-collect.js";

const REPORT_DATASETS = [
  "summary",
  "keys",
  "key-models",
  "key-apps",
  "app-models",
  "models",
  "apps",
  "daily",
  "weekly",
  "daily-key-app",
  "coding-agent-weekly",
  "coding-agent-models",
  "coding-agent-app-models",
  "students",
  "sections",
];

export interface AnalyticsReportOptions extends Omit<
  AnalyticsCollectOptions,
  "datasets" | "outDir" | "format" | "dryRun"
> {
  /** Optional directory for writing raw collection datasets alongside the report. */
  collectionDir?: string;
  output?: string;
  format?: "html" | "pdf";
  theme?: ReportTheme;
  anonymize?: boolean;
  includeIndividualRows?: boolean;
  excludeOutlier?: boolean;
  projectionWeeks?: number;
  adoptionScenarios?: number[] | string;
}

export interface AnalyticsReportResult {
  html: string;
  workspace: { id: string; name: string; slug: string };
  range: AnalyticsRange;
  anonymized: boolean;
  outlier: OutlierDescriptor | null;
  manifest: AnalyticsCollectionManifest;
  data: AnalyticsReportData;
  collection: AnalyticsCollectResult;
}

function parseAdoptionScenarios(
  input?: number[] | string,
): number[] | undefined {
  if (input === undefined) {
    return undefined;
  }
  const values = Array.isArray(input)
    ? input
    : input
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean)
        .map(Number);
  if (
    values.length === 0 ||
    values.some((value) => !Number.isFinite(value) || value <= 0 || value > 1)
  ) {
    throw new ValidationError(
      "Adoption scenarios must be comma-separated numbers between 0 and 1 (e.g. 0.25,0.75,1)",
    );
  }
  return values;
}

function anonymizedIdentifiers(collection: AnalyticsCollectResult): string[] {
  const extra: string[] = [...collection.manifest.keySummary.unmatchedKeyIds];
  if (collection.outlier) {
    extra.push(collection.outlier.apiKeyId);
    if (collection.outlier.email) {
      extra.push(collection.outlier.email);
    }
    extra.push(...collection.outlier.keyHashes);
    extra.push(...collection.outlier.keyNames);
  }
  return collectIdentifiers(collection.keySnapshots, extra);
}

export async function analyticsReport(
  options: AnalyticsReportOptions,
): Promise<AnalyticsReportResult> {
  const format = options.format ?? "html";
  if (format !== "html" && format !== "pdf") {
    throw new ValidationError("format must be one of: html, pdf");
  }
  const theme = options.theme ?? "light";
  if (!["light", "dark", "auto"].includes(theme)) {
    throw new ValidationError("theme must be one of: light, dark, auto");
  }
  const adoptionScenarios = parseAdoptionScenarios(options.adoptionScenarios);
  const collectOptions: AnalyticsCollectOptions = {
    ...options,
    datasets: REPORT_DATASETS,
    outDir: options.collectionDir,
    outlier: options.outlier ?? "auto",
    format: "both",
    dryRun: false,
  };
  const collection = await analyticsCollect(collectOptions);
  const data = buildAnalyticsReportData(collection, {
    excludeOutlier: options.excludeOutlier,
    classificationConfig: options.classificationConfig,
    projectionWeeks: options.projectionWeeks,
    adoptionScenarios,
  });
  const anonymized = options.anonymize ?? false;
  const html = renderAnalyticsReportHtml(data, {
    anonymize: anonymized,
    includeIndividualRows: options.includeIndividualRows,
    theme,
    generatedAt: new Date(),
  });

  if (anonymized) {
    assertAnonymizedOutput(html, anonymizedIdentifiers(collection));
  }

  return {
    html,
    workspace: collection.workspace,
    range: collection.range,
    anonymized,
    outlier: collection.outlier,
    manifest: collection.manifest,
    data,
    collection,
  };
}

export function getDefaultAnalyticsReportFilename(
  format: "html" | "pdf" = "html",
): string {
  const today = new Date();
  const year = today.getUTCFullYear();
  const month = String(today.getUTCMonth() + 1).padStart(2, "0");
  const day = String(today.getUTCDate()).padStart(2, "0");
  return `analytics-report-${year}-${month}-${day}.${format}`;
}

export async function writeAnalyticsReport(
  result: AnalyticsReportResult,
  options: {
    format?: "html" | "pdf";
    output?: string;
  } = {},
): Promise<string> {
  const format = options.format ?? "html";
  const outputFile =
    options.output ?? getDefaultAnalyticsReportFilename(format);
  if (format === "pdf") {
    await writePdfFromHtml(result.html, outputFile);
  } else {
    await mkdir(dirname(outputFile), { recursive: true });
    await writeFile(outputFile, result.html, "utf-8");
  }
  return outputFile;
}
