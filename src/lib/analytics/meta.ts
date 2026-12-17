import type { GetAnalyticsMetaData } from "@openrouter/sdk/models/operations";
import type { QueryAnalyticsRequestBody } from "@openrouter/sdk/models/operations";
import { ValidationError } from "../../utils/errors.js";
import { isPossibleCacheMetric, planMetricFamilies } from "./errors.js";

export type AnalyticsMeta = GetAnalyticsMetaData;

export interface AnalyticsValidationResult {
  errors: string[];
  warnings: string[];
}

export function getMetaMetricNames(meta: AnalyticsMeta): Set<string> {
  return new Set(meta.metrics.map((metric) => metric.name));
}

export function getMetaDimensionNames(meta: AnalyticsMeta): Set<string> {
  return new Set(meta.dimensions.map((dimension) => dimension.name));
}

export function getMetaGranularityNames(meta: AnalyticsMeta): Set<string> {
  return new Set(meta.granularities.map((granularity) => granularity.name));
}

export function getMetaOperatorNames(meta: AnalyticsMeta): Set<string> {
  return new Set(meta.operators.map((operator) => operator.name));
}

export function getMetaRateMetrics(meta: AnalyticsMeta): Set<string> {
  return new Set(
    meta.metrics.filter((metric) => metric.isRate).map((metric) => metric.name),
  );
}

export function validateAnalyticsQuery(
  query: QueryAnalyticsRequestBody,
  meta: AnalyticsMeta,
): AnalyticsValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const metricNames = getMetaMetricNames(meta);
  const dimensionNames = getMetaDimensionNames(meta);
  const granularityNames = getMetaGranularityNames(meta);
  const operatorNames = getMetaOperatorNames(meta);

  if (!query.metrics || query.metrics.length === 0) {
    errors.push("At least one metric is required.");
  } else {
    const unknownMetrics = query.metrics.filter(
      (metric) => !metricNames.has(metric),
    );
    if (unknownMetrics.length > 0) {
      errors.push(
        `Unknown metric(s): ${unknownMetrics.join(", ")}. Available: ${[...metricNames].join(", ")}`,
      );
    }
  }

  const dimensions = query.dimensions ?? [];
  const unknownDimensions = dimensions.filter(
    (dimension) => !dimensionNames.has(dimension),
  );
  if (unknownDimensions.length > 0) {
    errors.push(
      `Unknown dimension(s): ${unknownDimensions.join(", ")}. Available: ${[...dimensionNames].join(", ")}`,
    );
  }

  const uniqueDimensions = [...new Set(dimensions)];
  if (uniqueDimensions.length > 2) {
    errors.push(
      `Grouping by more than 2 dimensions is not supported: ${uniqueDimensions.join(", ")}. Query at most 2 dimensions at a time.`,
    );
  }

  if (query.granularity && !granularityNames.has(query.granularity)) {
    errors.push(
      `Unsupported granularity "${query.granularity}". Available: ${[...granularityNames].join(", ")}`,
    );
  }

  for (const filter of query.filters ?? []) {
    if (!dimensionNames.has(filter.field)) {
      errors.push(`Unknown filter field "${filter.field}".`);
    }
    if (!operatorNames.has(filter.operator)) {
      errors.push(
        `Unsupported filter operator "${filter.operator}". Available: ${[...operatorNames].join(", ")}`,
      );
    }
    const isArrayOperator =
      filter.operator === "in" || filter.operator === "not_in";
    if (isArrayOperator && !Array.isArray(filter.value)) {
      errors.push(
        `Filter operator "${filter.operator}" for "${filter.field}" expects an array value.`,
      );
    }
    if (!isArrayOperator && Array.isArray(filter.value)) {
      errors.push(
        `Filter operator "${filter.operator}" for "${filter.field}" expects a scalar value.`,
      );
    }
  }

  if (query.limit !== undefined) {
    if (!Number.isInteger(query.limit) || query.limit <= 0) {
      errors.push("Query limit must be a positive integer.");
    } else if (query.limit > 10000) {
      errors.push(
        `Query limit ${query.limit} exceeds the OpenRouter maximum of 10000.`,
      );
    }
  }

  if (query.timeRange) {
    const start = query.timeRange.start;
    const end = query.timeRange.end;
    if (
      !(start instanceof Date) ||
      Number.isNaN(start.getTime()) ||
      !(end instanceof Date) ||
      Number.isNaN(end.getTime())
    ) {
      errors.push("timeRange.start and timeRange.end must be valid dates.");
    } else if (end.getTime() <= start.getTime()) {
      errors.push("timeRange.end must be after timeRange.start.");
    }
  }

  const familyPlan = planMetricFamilies(query.metrics ?? [], dimensions);
  errors.push(...familyPlan.errors);
  warnings.push(...familyPlan.warnings);

  if ((query.metrics ?? []).some(isPossibleCacheMetric)) {
    warnings.push(
      "Query includes possible-cache metrics; workspace-scoped management keys may reject these with HTTP 400. cached_tokens/cache_hit_rate are safer alternatives.",
    );
  }

  return { errors, warnings };
}

export function assertValidAnalyticsQuery(
  query: QueryAnalyticsRequestBody,
  meta: AnalyticsMeta,
): AnalyticsValidationResult {
  const result = validateAnalyticsQuery(query, meta);
  if (result.errors.length > 0) {
    throw new ValidationError(result.errors.join("\n"));
  }
  return result;
}
