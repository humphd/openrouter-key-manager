export * from "./utils/errors.js";

export type * from "./types.js";

export { create } from "./commands/create.js";
export { bulkCreate } from "./commands/bulk-create.js";
export { destroy } from "./commands/destroy.js";
export { bulkDestroy } from "./commands/bulk-destroy.js";
export { list } from "./commands/list.js";
export { disable } from "./commands/disable.js";
export { enable } from "./commands/enable.js";
export { report } from "./commands/report.js";
export { analytics } from "./commands/analytics.js";
export { setLimit } from "./commands/set-limit.js";
export { bulkSetLimit } from "./commands/bulk-set-limit.js";
export { rotate } from "./commands/rotate.js";
export { bulkRotate } from "./commands/bulk-rotate.js";
export {
  createWorkspace,
  deleteWorkspace,
  listWorkspaces,
} from "./commands/workspaces.js";

export type { CreateOptions, CreateResult } from "./commands/create.js";
export type {
  BulkCreateOptions,
  BulkCreateResult,
} from "./commands/bulk-create.js";
export type {
  BulkDestroyOptions,
  BulkDestroyResult,
} from "./commands/bulk-destroy.js";
export type { DestroyOptions, DestroyResult } from "./commands/destroy.js";
export type { DisableOptions, DisableResult } from "./commands/disable.js";
export type { EnableOptions, EnableResult } from "./commands/enable.js";
export type { ReportOptions, ReportResult } from "./commands/report.js";
export type {
  AnalyticsKeyRow,
  AnalyticsMetrics,
  AnalyticsModelRow,
  AnalyticsOptions,
  AnalyticsPeriod,
  AnalyticsRange,
  AnalyticsResult,
  AnalyticsSummaryRow,
  AnalyticsView,
} from "./commands/analytics.js";
export type { SetLimitOptions, SetLimitResult } from "./commands/set-limit.js";
export type {
  BulkSetLimitOptions,
  BulkSetLimitResult,
} from "./commands/bulk-set-limit.js";
export type { RotateOptions, RotateResult } from "./commands/rotate.js";
export type {
  BulkRotateOptions,
  BulkRotateResult,
} from "./commands/bulk-rotate.js";
export type { ListOptions, ListResult } from "./commands/list.js";
export type {
  CreateWorkspaceOptions,
  DeleteWorkspaceOptions,
  ListWorkspacesOptions,
} from "./commands/workspaces.js";

export { OpenRouterClient } from "./lib/api-client.js";
export type {
  AnalyticsMetadata,
  AnalyticsQuery,
  RateLimitEvent,
  RawAnalyticsResult,
  RawAnalyticsRow,
} from "./lib/api-client.js";
export {
  getAnalyticsMeta,
  queryAnalytics,
  type RawAnalyticsOptions,
} from "./lib/analytics-api.js";
export { parseAccountList, parseKeyFile } from "./lib/file-parser.js";
export {
  generateKeyName,
  generateOutputFilename,
} from "./lib/key-formatter.js";
export {
  outputCreatedKeys,
  outputKeyList,
  type KeyListItem,
} from "./lib/output-formatter.js";
export {
  formatAnalytics,
  formatAnalyticsAsCsv,
  formatAnalyticsAsJson,
  formatAnalyticsAsTable,
  outputAnalytics,
} from "./lib/analytics-formatter.js";
export {
  validateEmail,
  validateTags,
  validateDate,
  validateLimit,
  validateExpiry,
  validateFormat,
} from "./lib/validators.js";
export { getSelectedKeys } from "./lib/key-selector.js";
export { generateHTML, getDefaultReportFilename } from "./lib/html-report.js";

export { getProvisioningKey, getTodayDate } from "./utils/config.js";
export {
  resolveWorkspace,
  resolveWorkspaceRequired,
} from "./utils/workspaces.js";

// Advanced analytics commands
export { analyticsCollect } from "./commands/analytics-collect.js";
export type {
  AnalyticsCollectionManifest,
  AnalyticsCollectOptions,
  AnalyticsCollectResult,
  AnalyticsDatasetResult,
  DatasetMetadata,
} from "./commands/analytics-collect.js";
export {
  analyticsQuery,
  buildAnalyticsQuery,
  formatAnalyticsQueryAsCsv,
  formatAnalyticsQueryAsJson,
  formatAnalyticsQueryAsTable,
  formatAnalyticsQueryResult,
  formatDryRunPlans,
  outputAnalyticsQueryResult,
  parseFilterExpression,
  parseListOption,
  parseOrderByExpression,
} from "./commands/analytics-query.js";
export type {
  AnalyticsFilterInput,
  AnalyticsOrderByInput,
  AnalyticsQueryManifest,
  AnalyticsQueryOptions,
  AnalyticsQueryResult,
} from "./commands/analytics-query.js";
export {
  analyticsReport,
  getDefaultAnalyticsReportFilename,
  writeAnalyticsReport,
} from "./commands/analytics-report.js";
export type {
  AnalyticsReportOptions,
  AnalyticsReportResult,
} from "./commands/analytics-report.js";

// Analytics core primitives
export {
  analyticsCacheKey,
  createFileQueryCache,
  createMemoryQueryCache,
  type QueryCache,
} from "./lib/analytics/cache.js";
export {
  classifyAnalyticsError,
  describeAnalyticsError,
  isErrorMetric,
  isPossibleCacheMetric,
  planMetricFamilies,
  type AnalyticsErrorKind,
  type MetricFamilyGroup,
  type MetricFamilyPlan,
} from "./lib/analytics/errors.js";
export {
  assertValidAnalyticsQuery,
  getMetaDimensionNames,
  getMetaGranularityNames,
  getMetaMetricNames,
  getMetaOperatorNames,
  getMetaRateMetrics,
  validateAnalyticsQuery,
  type AnalyticsMeta,
  type AnalyticsValidationResult,
} from "./lib/analytics/meta.js";
export {
  executeAnalyticsQuery,
  runWithConcurrency,
  type AnalyticsQueryClient,
  type AnalyticsQueryPlan,
  type ExecuteAnalyticsQueryOptions,
  type ExecuteAnalyticsQueryResult,
} from "./lib/analytics/query.js";
export {
  addDateOnlyDays,
  addUtcDays,
  detectDateCoverage,
  formatDateOnly,
  getIsoWeekEnd,
  getIsoWeekStart,
  isPartialIsoWeek,
  normalizeAnalyticsRange,
  parseAnalyticsDate,
  parseAnalyticsRange,
  splitAnalyticsRange,
  splitAnalyticsRangeInHalf,
} from "./lib/analytics/range.js";
export {
  extractDateValue,
  findDateField,
  mergeAnalyticsRows,
  normalizeAnalyticsRows,
  normalizeDateBucket,
  normalizeDimensionValue,
  sanitizeMetricValue,
  type MergeAnalyticsOptions,
  type MergedAnalyticsResult,
} from "./lib/analytics/normalize.js";
export {
  addDerivedMetrics,
  addDerivedMetricsToRows,
  computeHistogram,
  computeProjectionScenarios,
  DEFAULT_ANALYTICS_METRICS,
  groupAndSumRows,
  REQUEST_ERROR_METRICS,
  summarizeValues,
  sumMetricColumns,
  toCumulativeRows,
  toWeeklyRows,
  type CumulativeOptions,
  type GroupAndSumOptions,
  type HistogramBucket,
  type MetricSummary,
  type ProjectionOptions,
  type ProjectionScenario,
  type WeeklyRollupOptions,
} from "./lib/analytics/derive.js";
export {
  buildKeyFilterGroups,
  buildKeyIdentityIndex,
  duplicateNameKeys,
  loadKeyIdentityConfig,
  parseKeyIdentity,
  resolveApiKeyId,
  toKeySnapshot,
  type IdentityOverride,
  type KeyFilterGroup,
  type KeyIdentityConfig,
  type KeyMatchType,
  type KeyResolution,
  type KeySnapshot,
  type ParsedKeyName,
} from "./lib/analytics/identity.js";
export {
  annotateCodingAgentRows,
  classifyApp,
  DEFAULT_CODING_AGENT_APPS,
  loadCodingAgentConfig,
  type AppCategory,
  type CodingAgentConfig,
} from "./lib/analytics/classify.js";
export {
  detectOutlier,
  resolveOutlierSelector,
  subtractOutlierRows,
  type DetectOutlierOptions,
  type OutlierDescriptor,
  type ResolvedOutlierSelector,
  type SubtractRowsOptions,
} from "./lib/analytics/outlier.js";
export {
  assertAnonymizedOutput,
  collectIdentifiers,
  redactRows,
  redactText,
  stripIdentityColumns,
  verifyAnonymizedOutput,
  type IdentifierVerification,
} from "./lib/analytics/anonymize.js";
export {
  DATASET_DEPENDENCIES,
  DATASET_SPECS,
  DEFAULT_COLLECT_DATASETS,
  DEFAULT_COLLECT_METRICS,
  OPTIONAL_PRIMARY_DATASETS,
  parseDatasetNames,
  parseMetricNames,
  resolveDatasetPlan,
  type DatasetQuerySpec,
  type ResolvedDatasetPlan,
} from "./lib/analytics/datasets.js";
export {
  collectRowColumns,
  escapeCsvValue,
  rowsToCsv,
  writeDatasetFiles,
  writeJsonFile,
  writeTextFile,
} from "./lib/analytics/export.js";
export {
  buildAnalyticsReportData,
  renderAnalyticsReportHtml,
  type AnalyticsReportData,
  type RenderAnalyticsReportOptions,
  type ReportTheme,
} from "./lib/analytics/report.js";
export {
  buildChromiumPdfArgs,
  buildWkhtmltopdfArgs,
  findPdfBrowser,
  writePdfFromHtml,
  type PdfBrowser,
  type PdfBrowserKind,
} from "./lib/analytics/pdf.js";
export {
  buildReconciliationReport,
  reconcilePerKeyDataset,
  type ReconciliationCheck,
  type ReconciliationReport,
} from "./lib/analytics/reconcile.js";
