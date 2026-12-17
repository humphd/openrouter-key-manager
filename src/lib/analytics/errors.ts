export type AnalyticsErrorKind =
  | "limit-too-large"
  | "time-range-too-long"
  | "too-many-dimensions"
  | "incompatible-metrics"
  | "possible-cache"
  | "unknown";

export const ERROR_METRICS = new Set([
  "total_request_count",
  "gateway_5xx_count",
  "provider_5xx_count",
]);

export const ERROR_METRIC_ALLOWED_DIMENSIONS = new Set([
  "model",
  "api_key_id",
  "api_key_tag",
  "provider",
  "workspace",
  "user",
]);

export const POSSIBLE_CACHE_METRICS = new Set([
  "possible_cached_tokens",
  "possible_cache_hit_rate",
  "cache_capture_rate",
]);

export function isErrorMetric(metric: string): boolean {
  return ERROR_METRICS.has(metric);
}

export function isPossibleCacheMetric(metric: string): boolean {
  return (
    POSSIBLE_CACHE_METRICS.has(metric) ||
    metric.startsWith("possible_cache") ||
    metric.startsWith("possible_cached")
  );
}

export function classifyAnalyticsError(message: string): AnalyticsErrorKind {
  const text = message.toLowerCase();

  if (
    /limit.*(too big|<= ?10000|10000)/.test(text) ||
    /maximum.*limit/.test(text)
  ) {
    return "limit-too-large";
  }
  if (
    /time.?range exceeds maximum of 31 days/.test(text) ||
    /exceeds maximum of 31 days/.test(text)
  ) {
    return "time-range-too-long";
  }
  if (
    /more than 2 dimensions/.test(text) ||
    /grouping by more than 2 dimensions/.test(text)
  ) {
    return "too-many-dimensions";
  }
  if (
    /total_request_count|gateway_5xx_count|provider_5xx_count/.test(text) &&
    /(can only be combined|incompatible)/.test(text)
  ) {
    return "incompatible-metrics";
  }
  if (
    /possible_cache|possible_cached|cache_capture_rate/.test(text) &&
    /(400|workspace|bad request|cannot|not supported|unsupported)/.test(text)
  ) {
    return "possible-cache";
  }
  return "unknown";
}

export function describeAnalyticsError(
  message: string,
  kind: AnalyticsErrorKind = classifyAnalyticsError(message),
): string {
  switch (kind) {
    case "limit-too-large":
      return `${message} (Use --limit <= 10000; the collector automatically caps limits and splits truncated windows.)`;
    case "time-range-too-long":
      return `${message} (Ranges are automatically chunked into <=30-day windows; retry with a range <=31 days or let the tool chunk it.)`;
    case "too-many-dimensions":
      return `${message} (Query at most 2 dimensions at a time and join results client-side. Use analytics collect for common multi-dimension datasets.)`;
    case "incompatible-metrics":
      return `${message} (Request metrics such as total_request_count/gateway_5xx_count/provider_5xx_count must be queried separately from usage/token/cost metrics and only with model, api_key_id, api_key_tag, provider, workspace, or user dimensions.)`;
    case "possible-cache":
      return `${message} (Possible-cache metrics are not supported for workspace-scoped management keys; retry without possible_* metrics or use cached_tokens/cache_hit_rate.)`;
    case "unknown":
      return message;
  }
}

export interface MetricFamilyGroup {
  metrics: string[];
  kind: "error" | "standard";
}

export interface MetricFamilyPlan {
  groups: MetricFamilyGroup[];
  errors: string[];
  warnings: string[];
}

/**
 * Split a metric list into families that can safely be queried together.
 * Error/request metrics have a restricted dimension set and cannot be combined
 * with regular usage metrics.
 */
export function planMetricFamilies(
  metrics: string[],
  dimensions: string[] = [],
): MetricFamilyPlan {
  const uniqueMetrics = [...new Set(metrics)];
  const errorMetrics = uniqueMetrics.filter(isErrorMetric);
  const standardMetrics = uniqueMetrics.filter(
    (metric) => !isErrorMetric(metric),
  );
  const errors: string[] = [];
  const warnings: string[] = [];

  if (errorMetrics.length === 0) {
    return {
      groups:
        standardMetrics.length > 0
          ? [{ metrics: standardMetrics, kind: "standard" }]
          : [],
      errors,
      warnings,
    };
  }

  const incompatibleDimensions = dimensions.filter(
    (dimension) => !ERROR_METRIC_ALLOWED_DIMENSIONS.has(dimension),
  );

  if (incompatibleDimensions.length > 0) {
    const listed = incompatibleDimensions
      .map((dimension) => `dimension "${dimension}"`)
      .join(", ");
    if (standardMetrics.length > 0) {
      errors.push(
        `Selected metrics include request/error metrics (${errorMetrics.join(", ")}) and usage metrics, but ${listed} is incompatible with request/error metrics. Query request/error metrics separately with compatible dimensions (${[...ERROR_METRIC_ALLOWED_DIMENSIONS].join(", ")}), or remove the request/error metrics.`,
      );
    } else {
      errors.push(
        `Request/error metrics (${errorMetrics.join(", ")}) cannot be grouped by ${listed}. Compatible dimensions: ${[...ERROR_METRIC_ALLOWED_DIMENSIONS].join(", ")}.`,
      );
    }
    return { groups: [], errors, warnings };
  }

  const groups: MetricFamilyGroup[] = [];
  if (standardMetrics.length > 0) {
    groups.push({ metrics: standardMetrics, kind: "standard" });
  }
  groups.push({ metrics: errorMetrics, kind: "error" });

  if (standardMetrics.length > 0) {
    warnings.push(
      `Request/error metrics (${errorMetrics.join(", ")}) are incompatible with usage metrics and were split into a separate query.`,
    );
  }

  return { groups, errors, warnings };
}
