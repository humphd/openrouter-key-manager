import chalk from "chalk";
import { OpenRouter } from "@openrouter/sdk";
import {
  OpenRouterDefaultError,
  OpenRouterError,
} from "@openrouter/sdk/models/errors";
import { ApiError, type ApiErrorDetails } from "../utils/errors.js";
import type { GetKeyData, ListData } from "@openrouter/sdk/models/operations";
import type {
  GetAnalyticsMetaData,
  QueryAnalyticsRequestBody,
} from "@openrouter/sdk/models/operations";
import { queryAnalyticsRequestBodyToJSON } from "@openrouter/sdk/models/operations";
import type { Workspace } from "@openrouter/sdk/models";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_BACKOFF_MS = 60_000;
const INITIAL_BACKOFF_MS = 1_000;
const MAX_RETRY_DELAY_MS = 30_000;

// OpenRouter applies a per-IP burst limit to key writes (create/update/delete).
// Space writes out below the observed limit to avoid tripping it at all; any
// 429 that still occurs is handled with an explicit pause and retry.
const DEFAULT_KEY_WRITE_REQUESTS_PER_MINUTE = 60;
const INITIAL_RATE_LIMIT_BACKOFF_MS = 5_000;
const MAX_RATE_LIMIT_BACKOFF_MS = 60_000;
const MAX_RATE_LIMIT_RETRIES = 10;

export interface OpenRouterClientOptions {
  /** The Workspace to use if using something other than "Default" */
  workspace?: Pick<Workspace, "id" | "name" | "slug">;

  /**
   * Request timeout in milliseconds
   * @default 30000
   */
  timeout?: number;

  /**
   * Whether to enable verbose logging
   * @default false
   */
  verbose?: boolean;

  /** Override the OpenRouter API base URL. Primarily useful for testing. */
  serverURL?: string;

  /** Override the fetch implementation used by the raw analytics transport. */
  fetch?: typeof globalThis.fetch;

  /**
   * Maximum number of key write requests (create, update, delete) to issue per
   * minute. Requests are spaced evenly to stay below OpenRouter's per-IP burst
   * limit. Set to 0 to disable proactive pacing.
   * @default 60
   */
  keyWriteRequestsPerMinute?: number;

  /**
   * Called when a rate-limited request is about to pause and when it resumes.
   * Defaults to printing progress to stderr.
   */
  onRateLimit?: (event: RateLimitEvent) => void;
}

export interface RateLimitEvent {
  phase: "waiting" | "resuming";
  operation: string;
  attempt: number;
  message?: string;
  waitMs?: number;
  resumeAt?: Date;
}

function parseRateLimitDetails(headers?: Headers): ApiErrorDetails {
  if (!headers) {
    return {};
  }

  let retryAfterMs: number | undefined;
  const retryAfterMsHeader = headers.get("retry-after-ms");
  if (retryAfterMsHeader) {
    const parsedMs = Number(retryAfterMsHeader);
    if (Number.isFinite(parsedMs) && parsedMs > 0) {
      retryAfterMs = parsedMs;
    }
  }

  if (retryAfterMs === undefined) {
    const retryAfterHeader = headers.get("retry-after");
    if (retryAfterHeader) {
      const parsedSeconds = Number(retryAfterHeader);
      if (Number.isFinite(parsedSeconds) && parsedSeconds > 0) {
        retryAfterMs = parsedSeconds * 1000;
      } else {
        const parsedDate = Date.parse(retryAfterHeader);
        if (Number.isFinite(parsedDate)) {
          const deltaMs = parsedDate - Date.now();
          if (deltaMs > 0) {
            retryAfterMs = deltaMs;
          }
        }
      }
    }
  }

  let rateLimitResetAt: number | undefined;
  const resetHeader = headers.get("x-ratelimit-reset");
  if (resetHeader) {
    const parsedReset = Number(resetHeader);
    if (Number.isFinite(parsedReset) && parsedReset > 0) {
      // OpenRouter documents this as milliseconds since the Unix epoch, but
      // accept seconds too in case a proxy or newer API returns them.
      rateLimitResetAt =
        parsedReset < 1_000_000_000_000 ? parsedReset * 1000 : parsedReset;
    }
  }

  return { headers, retryAfterMs, rateLimitResetAt };
}

function formatWaitDuration(milliseconds: number): string {
  if (milliseconds < 1000) {
    return `${Math.max(1, Math.round(milliseconds))}ms`;
  }
  const totalSeconds = Math.ceil(milliseconds / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
}

export type AnalyticsMetadata = GetAnalyticsMetaData;
export type AnalyticsQuery = QueryAnalyticsRequestBody;
export type RawAnalyticsRow = Record<string, unknown>;

export interface RawAnalyticsResult {
  data: RawAnalyticsRow[];
  metadata: {
    queryTimeMs: number;
    rowCount: number;
    truncated: boolean;
  };
  cachedAt?: number;
  warnings: string[];
}

export class OpenRouterClient {
  private readonly client: OpenRouter;
  private readonly workspaceId?: string;
  private readonly verbose: boolean;
  private readonly provisioningKey: string;
  private readonly timeout: number;
  private readonly serverURL: string;
  private readonly fetcher: typeof globalThis.fetch;
  private readonly onRateLimit?: (event: RateLimitEvent) => void;
  private readonly keyWriteIntervalMs: number;
  private nextKeyWriteAt = 0;

  constructor(provisioningKey: string, options: OpenRouterClientOptions = {}) {
    const { timeout = DEFAULT_TIMEOUT_MS, verbose = false } = options;

    this.verbose = verbose;
    this.workspaceId = options.workspace?.id;
    this.provisioningKey = provisioningKey;
    this.timeout = timeout;
    this.onRateLimit = options.onRateLimit;
    const requestsPerMinute =
      options.keyWriteRequestsPerMinute ??
      DEFAULT_KEY_WRITE_REQUESTS_PER_MINUTE;
    this.keyWriteIntervalMs =
      Number.isFinite(requestsPerMinute) && requestsPerMinute > 0
        ? 60_000 / requestsPerMinute
        : 0;
    this.serverURL = (
      options.serverURL ??
      process.env.OPENROUTER_BASE_URL ??
      "https://openrouter.ai/api/v1"
    ).replace(/\/$/, "");
    this.fetcher = options.fetch ?? globalThis.fetch;
    this.client = new OpenRouter({
      apiKey: provisioningKey,
      serverURL: options.serverURL,
      timeoutMs: timeout,
      retryConfig: {
        strategy: "backoff",
        backoff: {
          initialInterval: INITIAL_BACKOFF_MS,
          maxInterval: MAX_RETRY_DELAY_MS,
          exponent: 2,
          maxElapsedTime: MAX_BACKOFF_MS,
        },
        retryConnectionErrors: true,
      },
      debugLogger: verbose ? console : undefined,
    });
  }

  private apiErrorForStatus(
    status: number,
    errorMessage: string,
    details?: ApiErrorDetails,
  ): ApiError {
    switch (status) {
      case 400:
        return new ApiError(`Bad request: ${errorMessage}`, status);
      case 401:
        return new ApiError(
          `Unauthorized: Invalid API key - ${errorMessage}`,
          status,
        );
      case 403:
        return new ApiError(`Forbidden: ${errorMessage}`, status);
      case 404:
        return new ApiError(`Not found: ${errorMessage}`, status);
      case 408:
        return new ApiError(`Request timeout: ${errorMessage}`, status);
      case 429:
        return new ApiError(
          `Rate limit exceeded: ${errorMessage}`,
          status,
          details,
        );
      case 500:
        return new ApiError(`Server error: ${errorMessage}`, status);
      default:
        return new ApiError(
          `API request failed (${status}): ${errorMessage}`,
          status,
        );
    }
  }

  private toApiError(error: unknown): ApiError {
    if (error instanceof ApiError) {
      return error;
    }

    if (
      error instanceof OpenRouterError ||
      error instanceof OpenRouterDefaultError
    ) {
      const status = error.statusCode;
      const errorMessage =
        status === 429 ? error.message : error.body || error.message;

      return this.apiErrorForStatus(
        status,
        errorMessage,
        parseRateLimitDetails(error.headers),
      );
    }

    if (error instanceof Error && error.name === "RequestTimeoutError") {
      return new ApiError("Request timeout", 408);
    }

    return new ApiError(
      `Unexpected error: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  /** Return the live catalog of analytics metrics, dimensions, and operators. */
  async getAnalyticsMeta(): Promise<AnalyticsMetadata> {
    try {
      const response = await this.client.analytics.getAnalyticsMeta();
      return response.data;
    } catch (error) {
      throw this.toApiError(error);
    }
  }

  /**
   * Query analytics without dropping dynamic metric and dimension fields.
   *
   * The SDK request serializer is used, but the response is intentionally read
   * as JSON because the generated SDK response schema currently strips row
   * properties.
   */
  async queryAnalytics(query: AnalyticsQuery): Promise<RawAnalyticsResult> {
    const body = queryAnalyticsRequestBodyToJSON(query);
    let delay = INITIAL_BACKOFF_MS;
    let elapsedBackoff = 0;
    const startedAt = Date.now();

    while (true) {
      try {
        const response = await this.fetcher(
          `${this.serverURL}/analytics/query`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${this.provisioningKey}`,
              "Content-Type": "application/json",
            },
            body,
            signal: AbortSignal.timeout(this.timeout),
          },
        );

        const payload = (await response.json().catch(() => undefined)) as
          Record<string, unknown> | undefined;

        if (!response.ok) {
          const error = payload?.error;
          const message =
            error && typeof error === "object" && "message" in error
              ? String(error.message)
              : response.statusText || "Unknown error";

          if (
            this.shouldRetryStatus(response.status) &&
            this.canRetry(startedAt, elapsedBackoff, delay)
          ) {
            await this.wait(delay);
            elapsedBackoff += delay;
            delay = Math.min(delay * 2, MAX_RETRY_DELAY_MS);
            continue;
          }

          throw this.apiErrorForStatus(response.status, message);
        }

        return this.parseRawAnalyticsResult(payload);
      } catch (error) {
        if (error instanceof ApiError) {
          throw error;
        }

        if (this.isTimeoutError(error)) {
          if (this.canRetry(startedAt, elapsedBackoff, delay)) {
            await this.wait(delay);
            elapsedBackoff += delay;
            delay = Math.min(delay * 2, MAX_RETRY_DELAY_MS);
            continue;
          }
          throw new ApiError("Request timeout", 408);
        }

        if (this.canRetry(startedAt, elapsedBackoff, delay)) {
          await this.wait(delay);
          elapsedBackoff += delay;
          delay = Math.min(delay * 2, MAX_RETRY_DELAY_MS);
          continue;
        }

        throw this.toApiError(error);
      }
    }
  }

  private shouldRetryStatus(status: number): boolean {
    return status === 408 || status === 429 || status >= 500;
  }

  private canRetry(
    startedAt: number,
    elapsedBackoff: number,
    nextDelay: number,
  ): boolean {
    const elapsed = Math.max(Date.now() - startedAt, elapsedBackoff);
    return elapsed + nextDelay <= MAX_BACKOFF_MS;
  }

  private isTimeoutError(error: unknown): boolean {
    return (
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError")
    );
  }

  private wait(milliseconds: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  private async waitForKeyWriteSlot(): Promise<void> {
    if (this.keyWriteIntervalMs <= 0) {
      return;
    }

    const now = Date.now();
    if (now < this.nextKeyWriteAt) {
      await this.wait(this.nextKeyWriteAt - now);
    }
    this.nextKeyWriteAt = Date.now() + this.keyWriteIntervalMs;
  }

  private rateLimitDelayMs(error: ApiError, attempt: number): number {
    if (typeof error.retryAfterMs === "number" && error.retryAfterMs > 0) {
      return error.retryAfterMs;
    }

    if (typeof error.rateLimitResetAt === "number") {
      const remaining = error.rateLimitResetAt - Date.now();
      if (remaining > 0) {
        return remaining;
      }
    }

    return Math.min(
      INITIAL_RATE_LIMIT_BACKOFF_MS * 2 ** Math.max(0, attempt - 1),
      MAX_RATE_LIMIT_BACKOFF_MS,
    );
  }

  private notifyRateLimit(event: RateLimitEvent): void {
    if (this.onRateLimit) {
      this.onRateLimit(event);
      return;
    }

    if (event.phase === "waiting") {
      const reason = event.message ? `: ${event.message}` : "";
      console.error(
        chalk.yellow(
          `⏳ Rate limited while ${event.operation}${reason}. Pausing ` +
            `${formatWaitDuration(event.waitMs ?? 0)} before retrying ` +
            `(attempt ${event.attempt}).`,
        ),
      );
      return;
    }

    console.error(
      chalk.gray(`▶ Resuming after rate limit pause (${event.operation}).`),
    );
  }

  private async runKeyWrite<T>(
    operation: string,
    write: () => Promise<T>,
  ): Promise<T> {
    let attempt = 0;

    while (true) {
      await this.waitForKeyWriteSlot();

      try {
        return await write();
      } catch (error) {
        const apiError = this.toApiError(error);
        if (apiError.statusCode !== 429) {
          throw apiError;
        }

        attempt += 1;
        if (attempt > MAX_RATE_LIMIT_RETRIES) {
          throw apiError;
        }

        const waitMs = this.rateLimitDelayMs(apiError, attempt);
        this.notifyRateLimit({
          phase: "waiting",
          operation,
          attempt,
          message: apiError.message,
          waitMs,
          resumeAt: new Date(Date.now() + waitMs),
        });
        await this.wait(waitMs);
        this.notifyRateLimit({ phase: "resuming", operation, attempt });
      }
    }
  }

  private parseRawAnalyticsResult(
    payload: Record<string, unknown> | undefined,
  ): RawAnalyticsResult {
    const outerData = payload?.data;
    if (!outerData || typeof outerData !== "object") {
      throw new ApiError("Unexpected analytics response: missing data");
    }

    const result = outerData as Record<string, unknown>;
    const metadata = result.metadata;
    if (
      !Array.isArray(result.data) ||
      !metadata ||
      typeof metadata !== "object"
    ) {
      throw new ApiError("Unexpected analytics response shape");
    }

    const rawMetadata = metadata as Record<string, unknown>;
    return {
      data: result.data.filter(
        (row): row is RawAnalyticsRow =>
          row !== null && typeof row === "object" && !Array.isArray(row),
      ),
      metadata: {
        queryTimeMs: Number(rawMetadata.query_time_ms ?? 0),
        rowCount: Number(rawMetadata.row_count ?? result.data.length),
        truncated: Boolean(rawMetadata.truncated),
      },
      cachedAt:
        typeof result.cachedAt === "number" ? result.cachedAt : undefined,
      warnings: Array.isArray(result.warnings)
        ? result.warnings.map(String)
        : [],
    };
  }

  async createKey(
    keyName: string,
    limit: number,
    expiresAt?: string,
  ): Promise<{ key: string; hash: string }> {
    return this.runKeyWrite("creating a key", async () => {
      const response = await this.client.apiKeys.create({
        requestBody: {
          name: keyName,
          limit,
          expiresAt: expiresAt ? new Date(expiresAt) : undefined,
          workspaceId: this.workspaceId,
        },
      });

      return { key: response.key, hash: response.data.hash };
    });
  }

  async listKeys(includeDisabled: boolean = false): Promise<ListData[]> {
    try {
      const allKeys: ListData[] = [];
      const response = await this.client.apiKeys.list({
        includeDisabled,
        workspaceId: this.workspaceId,
      });

      for await (const page of response) {
        allKeys.push(...page.result.data);
      }

      return allKeys;
    } catch (error) {
      throw this.toApiError(error);
    }
  }

  async disableKey(hash: string): Promise<void> {
    await this.runKeyWrite("disabling a key", async () => {
      await this.client.apiKeys.update({
        hash,
        requestBody: {
          disabled: true,
        },
      });
    });
  }

  async enableKey(hash: string): Promise<void> {
    await this.runKeyWrite("enabling a key", async () => {
      await this.client.apiKeys.update({
        hash,
        requestBody: {
          disabled: false,
        },
      });
    });
  }

  async getKey(hash: string): Promise<GetKeyData> {
    try {
      const response = await this.client.apiKeys.get({ hash });
      return response.data;
    } catch (error) {
      throw this.toApiError(error);
    }
  }

  async setKeyLimit(hash: string, limit: number): Promise<void> {
    await this.runKeyWrite("updating a key limit", async () => {
      await this.client.apiKeys.update({
        hash,
        requestBody: {
          limit,
        },
      });
    });
  }

  async deleteKeyByHash(hash: string): Promise<void> {
    await this.runKeyWrite("deleting a key", async () => {
      await this.client.apiKeys.delete({ hash });
    });
  }

  async deleteKey(keyName: string): Promise<void> {
    const keys = await this.listKeys();
    const targetKey = keys.find((k) => k.name === keyName);

    if (!targetKey) {
      throw new ApiError(`Key not found: ${keyName}`);
    }

    await this.deleteKeyByHash(targetKey.hash);
  }

  /** Workspaces */
  async listWorkspaces(): Promise<Workspace[]> {
    try {
      const allWorkspaces: Workspace[] = [];
      const response = await this.client.workspaces.list();

      for await (const page of response) {
        allWorkspaces.push(...page.result.data);
      }

      return allWorkspaces;
    } catch (error) {
      throw this.toApiError(error);
    }
  }

  async getWorkspace(workspaceId: string): Promise<Workspace> {
    try {
      const response = await this.client.workspaces.get({ id: workspaceId });
      return response.data;
    } catch (error) {
      throw this.toApiError(error);
    }
  }

  async createWorkspace(options: {
    name: string;
    slug?: string;
    description?: string;
  }): Promise<Workspace> {
    /**
     * Generate a URL-friendly slug: lowercase alphanumeric segments separated by
     * single hyphens,no leading/trailing hyphens
     */
    function generateSlug() {
      return options.name
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
    }

    try {
      const response = await this.client.workspaces.create({
        createWorkspaceRequest: {
          name: options.name,
          slug: options.slug ?? generateSlug(),
          description: options.description,
        },
      });
      return response.data;
    } catch (error) {
      throw this.toApiError(error);
    }
  }

  async deleteWorkspace(workspaceId: string): Promise<void> {
    try {
      const response = await this.client.workspaces.delete({ id: workspaceId });
      if (!response.deleted) {
        throw new ApiError(
          "Unable to delete workspace. Make sure it contains no API keys and try again",
        );
      }
    } catch (error) {
      throw this.toApiError(error);
    }
  }
}
