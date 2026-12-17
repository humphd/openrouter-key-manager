import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { OpenRouterClient } from "./api-client.js";
import { ApiError } from "../utils/errors.js";
import { TooManyRequestsResponseError } from "@openrouter/sdk/models/errors";

const mockApiKeys = {
  create: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
};

const mockWorkspaces = {
  list: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  delete: vi.fn(),
};

const mockAnalytics = {
  getAnalyticsMeta: vi.fn(),
};

vi.mock("@openrouter/sdk", () => ({
  OpenRouter: class {
    apiKeys = mockApiKeys;
    workspaces = mockWorkspaces;
    analytics = mockAnalytics;
  },
}));

function pages(...pages: unknown[][]) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const data of pages) {
        yield {
          result: {
            data,
          },
        };
      }
    },
  };
}

describe("OpenRouterClient", () => {
  const mockProvisioningKey = "test-provisioning-key";
  let client: OpenRouterClient;

  beforeEach(() => {
    vi.clearAllMocks();
    client = new OpenRouterClient(mockProvisioningKey, {
      keyWriteRequestsPerMinute: 0,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("createKey", () => {
    test("creates a key successfully", async () => {
      const mockResponse = {
        key: "sk-or-v1-abc123",
        data: {
          hash: "hash-abc123",
          name: "test@example.com student 2025-01-15",
        },
      };

      mockApiKeys.create.mockResolvedValue(mockResponse);

      const result = await client.createKey(
        "test@example.com student 2025-01-15",
        10,
      );

      expect(result).toEqual({
        key: "sk-or-v1-abc123",
        hash: "hash-abc123",
      });

      expect(mockApiKeys.create).toHaveBeenCalledWith({
        requestBody: {
          name: "test@example.com student 2025-01-15",
          limit: 10,
          expiresAt: undefined,
        },
      });
    });

    test("passes expires_at when provided", async () => {
      mockApiKeys.create.mockResolvedValue({
        key: "sk-or-v1-abc123",
        data: {
          hash: "hash-abc123",
        },
      });

      await client.createKey(
        "test@example.com student 2025-01-15",
        10,
        "2027-12-31T23:59:59Z",
      );

      expect(mockApiKeys.create).toHaveBeenCalledWith({
        requestBody: {
          name: "test@example.com student 2025-01-15",
          limit: 10,
          expiresAt: new Date("2027-12-31T23:59:59Z"),
        },
      });
    });

    test("throws ApiError on failure", async () => {
      mockApiKeys.create.mockRejectedValue(
        new ApiError(
          "Unauthorized: Invalid API key - Invalid provisioning key",
          401,
        ),
      );

      await expect(client.createKey("test@example.com", 10)).rejects.toThrow(
        ApiError,
      );

      await expect(client.createKey("test@example.com", 10)).rejects.toThrow(
        "Invalid provisioning key",
      );
    });
  });

  describe("listKeys", () => {
    test("lists keys without disabled keys", async () => {
      const firstKey = {
        hash: "hash-1",
        name: "key1",
        label: "",
        disabled: false,
        usage: 5.5,
        usageDaily: 1.0,
        usageWeekly: 3.0,
        usageMonthly: 5.5,
        limit: 10,
        limitRemaining: 4.5,
        createdAt: "2025-01-15T00:00:00Z",
        updatedAt: null,
      };
      const secondKey = {
        hash: "hash-2",
        name: "key2",
        label: "",
        disabled: false,
        usage: 2.0,
        usageDaily: 0.5,
        usageWeekly: 1.5,
        usageMonthly: 2.0,
        limit: 15,
        limitRemaining: 13.0,
        createdAt: "2025-01-14T00:00:00Z",
        updatedAt: null,
      };

      mockApiKeys.list.mockResolvedValue(pages([firstKey, secondKey]));

      const result = await client.listKeys(false);

      expect(result).toHaveLength(2);
      expect(result[0].hash).toBe("hash-1");
      expect(mockApiKeys.list).toHaveBeenCalledWith({
        includeDisabled: false,
        workspaceId: undefined,
      });
    });

    test("lists keys with disabled keys", async () => {
      mockApiKeys.list.mockResolvedValue(pages([]));

      await client.listKeys(true);

      expect(mockApiKeys.list).toHaveBeenCalledWith({
        includeDisabled: true,
        workspaceId: undefined,
      });
    });

    test("lists keys across all pages", async () => {
      const firstKey = {
        hash: "hash-1",
        name: "key1",
        label: "",
        disabled: false,
        usage: 5.5,
        usageDaily: 1.0,
        usageWeekly: 3.0,
        usageMonthly: 5.5,
        limit: 10,
        limitRemaining: 4.5,
        createdAt: "2025-01-15T00:00:00Z",
        updatedAt: null,
      };
      const secondKey = {
        hash: "hash-2",
        name: "key2",
        label: "",
        disabled: false,
        usage: 2.0,
        usageDaily: 0.5,
        usageWeekly: 1.5,
        usageMonthly: 2.0,
        limit: 15,
        limitRemaining: 13.0,
        createdAt: "2025-01-14T00:00:00Z",
        updatedAt: null,
      };

      mockApiKeys.list.mockResolvedValue(pages([firstKey], [secondKey]));

      const result = await client.listKeys(false);

      expect(result).toHaveLength(2);
      expect(result[0].hash).toBe("hash-1");
      expect(result[1].hash).toBe("hash-2");
      expect(mockApiKeys.list).toHaveBeenCalledOnce();
    });
  });

  describe("getKey", () => {
    test("gets a key by hash", async () => {
      const mockResponse = {
        data: {
          hash: "hash-abc",
          name: "test@example.com",
          label: "",
          disabled: false,
          usage: 5.0,
          usageDaily: 1.0,
          usageWeekly: 3.0,
          usageMonthly: 5.0,
          limit: 10,
          limitRemaining: 5.0,
          createdAt: "2025-01-15T00:00:00Z",
          updatedAt: null,
        },
      };

      mockApiKeys.get.mockResolvedValue(mockResponse);

      const result = await client.getKey("hash-abc");

      expect(result.hash).toBe("hash-abc");
      expect(result.name).toBe("test@example.com");
      expect(mockApiKeys.get).toHaveBeenCalledWith({ hash: "hash-abc" });
    });
  });

  describe("setKeyLimit", () => {
    test("sets key limit", async () => {
      mockApiKeys.update.mockResolvedValue({ data: {} });

      await client.setKeyLimit("hash-abc", 25);

      expect(mockApiKeys.update).toHaveBeenCalledWith({
        hash: "hash-abc",
        requestBody: { limit: 25 },
      });
    });
  });

  describe("disableKey", () => {
    test("disables a key", async () => {
      mockApiKeys.update.mockResolvedValue({ data: {} });

      await client.disableKey("hash-abc");

      expect(mockApiKeys.update).toHaveBeenCalledWith({
        hash: "hash-abc",
        requestBody: { disabled: true },
      });
    });
  });

  describe("enableKey", () => {
    test("enables a key", async () => {
      mockApiKeys.update.mockResolvedValue({ data: {} });

      await client.enableKey("hash-abc");

      expect(mockApiKeys.update).toHaveBeenCalledWith({
        hash: "hash-abc",
        requestBody: { disabled: false },
      });
    });
  });

  describe("deleteKeyByHash", () => {
    test("deletes a key by hash", async () => {
      mockApiKeys.delete.mockResolvedValue({});

      await client.deleteKeyByHash("hash-abc");

      expect(mockApiKeys.delete).toHaveBeenCalledWith({ hash: "hash-abc" });
    });

    test("paces key writes to stay below the configured rate", async () => {
      const pacedClient = new OpenRouterClient(mockProvisioningKey, {
        keyWriteRequestsPerMinute: 120,
      });
      const wait = vi.fn().mockResolvedValue(undefined);
      Object.assign(pacedClient, { wait });
      mockApiKeys.delete.mockResolvedValue({});

      await pacedClient.deleteKeyByHash("hash-1");
      expect(wait).not.toHaveBeenCalled();

      await pacedClient.deleteKeyByHash("hash-2");
      expect(wait).toHaveBeenCalledTimes(1);
      expect(wait.mock.calls[0][0]).toBeGreaterThan(0);
      expect(wait.mock.calls[0][0]).toBeLessThanOrEqual(500);
    });

    test("pauses, reports, and retries after a 429 response", async () => {
      const events: Array<Record<string, unknown>> = [];
      const rateLimitedClient = new OpenRouterClient(mockProvisioningKey, {
        keyWriteRequestsPerMinute: 0,
        onRateLimit: (event) => events.push({ ...event }),
      });
      const wait = vi.fn().mockResolvedValue(undefined);
      Object.assign(rateLimitedClient, { wait });

      mockApiKeys.delete
        .mockRejectedValueOnce(
          new ApiError("Rate limit exceeded: slow down", 429, {
            retryAfterMs: 2_000,
          }),
        )
        .mockResolvedValueOnce({});

      await rateLimitedClient.deleteKeyByHash("hash-abc");

      expect(mockApiKeys.delete).toHaveBeenCalledTimes(2);
      expect(wait).toHaveBeenCalledWith(2_000);
      expect(events).toEqual([
        expect.objectContaining({
          phase: "waiting",
          operation: "deleting a key",
          attempt: 1,
          waitMs: 2_000,
        }),
        expect.objectContaining({
          phase: "resuming",
          operation: "deleting a key",
          attempt: 1,
        }),
      ]);
    });

    test("honors Retry-After headers from SDK rate-limit errors", async () => {
      const rateLimitedClient = new OpenRouterClient(mockProvisioningKey, {
        keyWriteRequestsPerMinute: 0,
        onRateLimit: () => {},
      });
      const wait = vi.fn().mockResolvedValue(undefined);
      Object.assign(rateLimitedClient, { wait });

      const response = new Response(null, {
        status: 429,
        headers: { "retry-after": "3" },
      });
      const sdkError = new TooManyRequestsResponseError(
        { error: { code: 429, message: "Rate limit exceeded" } },
        {
          response,
          request: new Request("https://openrouter.ai/api/v1/keys/hash-abc"),
          body: JSON.stringify({
            error: { code: 429, message: "Rate limit exceeded" },
          }),
        },
      );
      mockApiKeys.delete
        .mockRejectedValueOnce(sdkError)
        .mockResolvedValueOnce({});

      await rateLimitedClient.deleteKeyByHash("hash-abc");

      expect(wait).toHaveBeenCalledWith(3_000);
      expect(mockApiKeys.delete).toHaveBeenCalledTimes(2);
    });

    test("honors X-RateLimit-Reset headers from SDK rate-limit errors", async () => {
      const resetAt = Date.now() + 60_000;
      const rateLimitedClient = new OpenRouterClient(mockProvisioningKey, {
        keyWriteRequestsPerMinute: 0,
        onRateLimit: () => {},
      });
      const wait = vi.fn().mockResolvedValue(undefined);
      Object.assign(rateLimitedClient, { wait });

      const response = new Response(null, {
        status: 429,
        headers: { "x-ratelimit-reset": String(resetAt) },
      });
      const sdkError = new TooManyRequestsResponseError(
        { error: { code: 429, message: "Daily key management limit reached" } },
        {
          response,
          request: new Request("https://openrouter.ai/api/v1/keys/hash-abc"),
          body: "{}",
        },
      );
      mockApiKeys.delete
        .mockRejectedValueOnce(sdkError)
        .mockResolvedValueOnce({});

      await rateLimitedClient.deleteKeyByHash("hash-abc");

      const delay = wait.mock.calls[0][0] as number;
      expect(delay).toBeGreaterThan(50_000);
      expect(delay).toBeLessThanOrEqual(60_000);
      expect(mockApiKeys.delete).toHaveBeenCalledTimes(2);
    });
  });

  describe("deleteKey", () => {
    test("deletes a key by name", async () => {
      mockApiKeys.list.mockResolvedValue(
        pages([
          {
            hash: "hash-abc",
            name: "test@example.com",
            label: "",
            disabled: false,
            usage: 0,
            usageDaily: 0,
            usageWeekly: 0,
            usageMonthly: 0,
            createdAt: "2025-01-15T00:00:00Z",
            updatedAt: null,
          },
        ]),
      );
      mockApiKeys.delete.mockResolvedValueOnce({});

      await client.deleteKey("test@example.com");

      expect(mockApiKeys.list).toHaveBeenCalledWith({
        includeDisabled: false,
        workspaceId: undefined,
      });
      expect(mockApiKeys.delete).toHaveBeenCalledWith({ hash: "hash-abc" });
    });

    test("throws error if key not found", async () => {
      mockApiKeys.list.mockResolvedValue(pages([]));

      await expect(client.deleteKey("nonexistent@example.com")).rejects.toThrow(
        ApiError,
      );
      await expect(client.deleteKey("nonexistent@example.com")).rejects.toThrow(
        "Key not found",
      );
    });
  });

  describe("listWorkspaces", () => {
    test("lists workspaces across all pages", async () => {
      const firstWorkspace = {
        id: "workspace-1",
        name: "First Workspace",
        slug: "first-workspace",
      };
      const secondWorkspace = {
        id: "workspace-2",
        name: "Second Workspace",
        slug: "second-workspace",
      };

      mockWorkspaces.list.mockResolvedValue(
        pages([firstWorkspace], [secondWorkspace]),
      );

      const result = await client.listWorkspaces();

      expect(result).toEqual([firstWorkspace, secondWorkspace]);
      expect(mockWorkspaces.list).toHaveBeenCalledOnce();
      expect(mockWorkspaces.list).toHaveBeenCalledWith();
    });

    test("returns an empty array when no workspaces exist", async () => {
      mockWorkspaces.list.mockResolvedValue(pages([]));

      await expect(client.listWorkspaces()).resolves.toEqual([]);
    });

    test("converts workspace listing failures to ApiError", async () => {
      mockWorkspaces.list.mockRejectedValue(new Error("Network failure"));

      await expect(client.listWorkspaces()).rejects.toMatchObject({
        name: "ApiError",
        message: "Unexpected error: Network failure",
      });
    });
  });

  describe("getWorkspace", () => {
    test("passes the workspace ID when listing keys", async () => {
      const workspace = {
        id: "workspace-1",
        name: "Test Workspace",
        slug: "test-workspace",
      };

      client = new OpenRouterClient(mockProvisioningKey, { workspace });

      mockApiKeys.list.mockResolvedValue(pages([]));

      await client.listKeys(false);

      expect(mockApiKeys.list).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: "workspace-1",
        }),
      );
    });

    test("omits workspace ID for the default workspace", async () => {
      mockApiKeys.list.mockResolvedValue(pages([]));

      await client.listKeys(false);

      expect(mockApiKeys.list).toHaveBeenCalledWith(
        expect.not.objectContaining({
          workspaceId: expect.anything(),
        }),
      );
    });

    test("gets a workspace by ID", async () => {
      const workspace = {
        id: "workspace-1",
        name: "Test Workspace",
        slug: "test-workspace",
      };

      mockWorkspaces.get.mockResolvedValue({
        data: workspace,
      });

      const result = await client.getWorkspace("workspace-1");

      expect(result).toEqual(workspace);
      expect(mockWorkspaces.get).toHaveBeenCalledWith({
        id: "workspace-1",
      });
    });

    test("converts workspace lookup failures to ApiError", async () => {
      mockWorkspaces.get.mockRejectedValue(new Error("Lookup failed"));

      await expect(client.getWorkspace("workspace-1")).rejects.toMatchObject({
        name: "ApiError",
        message: "Unexpected error: Lookup failed",
      });
    });
  });

  describe("createWorkspace", () => {
    test("creates a workspace with an explicit slug", async () => {
      const workspace = {
        id: "workspace-1",
        name: "Test Workspace",
        slug: "custom-slug",
        description: "A test workspace",
      };

      mockWorkspaces.create.mockResolvedValue({
        data: workspace,
      });

      const result = await client.createWorkspace({
        name: "Test Workspace",
        slug: "custom-slug",
        description: "A test workspace",
      });

      expect(result).toEqual(workspace);
      expect(mockWorkspaces.create).toHaveBeenCalledWith({
        createWorkspaceRequest: {
          name: "Test Workspace",
          slug: "custom-slug",
          description: "A test workspace",
        },
      });
    });

    test("uses the workspace name as the default slug", async () => {
      const workspace = {
        id: "workspace-1",
        name: "Test Workspace",
        slug: "Test Workspace",
      };

      mockWorkspaces.create.mockResolvedValue({
        data: workspace,
      });

      await client.createWorkspace({
        name: "Test Workspace",
      });

      expect(mockWorkspaces.create).toHaveBeenCalledWith({
        createWorkspaceRequest: {
          name: "Test Workspace",
          slug: "test-workspace",
          description: undefined,
        },
      });
    });

    test("converts workspace creation failures to ApiError", async () => {
      mockWorkspaces.create.mockRejectedValue(new Error("Creation failed"));

      await expect(
        client.createWorkspace({
          name: "Test Workspace",
        }),
      ).rejects.toMatchObject({
        name: "ApiError",
        message: "Unexpected error: Creation failed",
      });
    });
  });

  describe("deleteWorkspace", () => {
    test("deletes a workspace by ID", async () => {
      mockWorkspaces.delete.mockResolvedValue({
        deleted: true,
      });

      await expect(
        client.deleteWorkspace("workspace-1"),
      ).resolves.toBeUndefined();

      expect(mockWorkspaces.delete).toHaveBeenCalledWith({
        id: "workspace-1",
      });
    });

    test("throws ApiError when the workspace is not deleted", async () => {
      mockWorkspaces.delete.mockResolvedValue({
        deleted: false,
      });

      await expect(client.deleteWorkspace("workspace-1")).rejects.toMatchObject(
        {
          name: "ApiError",
          message:
            "Unable to delete workspace. " +
            "Make sure it contains no API keys and try again",
        },
      );
    });

    test("converts workspace deletion failures to ApiError", async () => {
      mockWorkspaces.delete.mockRejectedValue(new Error("Deletion failed"));

      await expect(client.deleteWorkspace("workspace-1")).rejects.toMatchObject(
        {
          name: "ApiError",
          message: "Unexpected error: Deletion failed",
        },
      );
    });
  });

  describe("analytics", () => {
    test("gets analytics metadata through the SDK", async () => {
      const metadata = {
        dimensions: [{ name: "model", displayLabel: "Model" }],
        granularities: [{ name: "day", displayLabel: "Day" }],
        metrics: [
          {
            name: "request_count",
            displayLabel: "Requests",
            displayFormat: "number",
            isRate: false,
          },
        ],
        operators: [{ name: "eq", valueType: "scalar" }],
      };
      mockAnalytics.getAnalyticsMeta.mockResolvedValue({ data: metadata });

      await expect(client.getAnalyticsMeta()).resolves.toEqual(metadata);
    });

    test("preserves dynamic analytics fields and authenticates the raw request", async () => {
      const fetcher = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            data: {
              data: [
                {
                  model: "openai/test",
                  request_count: "12",
                  future_metric: 42,
                },
              ],
              metadata: {
                query_time_ms: 17,
                row_count: 1,
                truncated: false,
              },
              cachedAt: 12345,
              warnings: ["example warning"],
            },
          }),
          { status: 200 },
        ),
      );
      const analyticsClient = new OpenRouterClient(mockProvisioningKey, {
        fetch: fetcher,
        serverURL: "https://example.test/api/v1/",
      });

      const result = await analyticsClient.queryAnalytics({
        metrics: ["request_count", "future_metric"],
        dimensions: ["model"],
        timeRange: {
          start: new Date("2026-01-01T00:00:00Z"),
          end: new Date("2026-01-02T00:00:00Z"),
        },
      });

      expect(result).toEqual({
        data: [
          {
            model: "openai/test",
            request_count: "12",
            future_metric: 42,
          },
        ],
        metadata: { queryTimeMs: 17, rowCount: 1, truncated: false },
        cachedAt: 12345,
        warnings: ["example warning"],
      });
      expect(fetcher).toHaveBeenCalledWith(
        "https://example.test/api/v1/analytics/query",
        expect.objectContaining({
          method: "POST",
          headers: {
            Authorization: `Bearer ${mockProvisioningKey}`,
            "Content-Type": "application/json",
          },
        }),
      );
      expect(JSON.parse(fetcher.mock.calls[0][1].body as string)).toMatchObject(
        {
          metrics: ["request_count", "future_metric"],
          dimensions: ["model"],
          time_range: {
            start: "2026-01-01T00:00:00.000Z",
            end: "2026-01-02T00:00:00.000Z",
          },
        },
      );
    });

    test("retries retryable analytics responses with backoff", async () => {
      const fetcher = vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ error: { message: "temporarily unavailable" } }),
            { status: 500 },
          ),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              data: {
                data: [],
                metadata: {
                  query_time_ms: 1,
                  row_count: 0,
                  truncated: false,
                },
              },
            }),
            { status: 200 },
          ),
        );
      const analyticsClient = new OpenRouterClient(mockProvisioningKey, {
        fetch: fetcher,
      });
      const wait = vi.fn().mockResolvedValue(undefined);
      Object.assign(analyticsClient, { wait });

      await expect(
        analyticsClient.queryAnalytics({ metrics: ["request_count"] }),
      ).resolves.toMatchObject({ data: [] });
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(wait).toHaveBeenCalledWith(1000);
    });

    test("converts analytics API and timeout failures to ApiError", async () => {
      const forbiddenClient = new OpenRouterClient(mockProvisioningKey, {
        fetch: vi
          .fn()
          .mockResolvedValue(
            new Response(
              JSON.stringify({ error: { message: "Management key required" } }),
              { status: 403 },
            ),
          ),
      });

      await expect(
        forbiddenClient.queryAnalytics({ metrics: ["request_count"] }),
      ).rejects.toMatchObject({
        name: "ApiError",
        statusCode: 403,
        message: "Forbidden: Management key required",
      });

      const timeout = new Error("timed out");
      timeout.name = "TimeoutError";
      const timeoutClient = new OpenRouterClient(mockProvisioningKey, {
        fetch: vi.fn().mockRejectedValue(timeout),
      });
      Object.assign(timeoutClient, {
        wait: vi.fn().mockResolvedValue(undefined),
      });

      await expect(
        timeoutClient.queryAnalytics({ metrics: ["request_count"] }),
      ).rejects.toMatchObject({
        name: "ApiError",
        statusCode: 408,
        message: "Request timeout",
      });
    });
  });
});
