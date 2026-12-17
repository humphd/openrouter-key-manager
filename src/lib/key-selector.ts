import { minimatch } from "minimatch";
import { OpenRouterClient } from "./api-client.js";
import type { GlobalOptions } from "../types.js";
import { getProvisioningKey } from "../utils/config.js";
import { resolveWorkspace } from "../utils/workspaces.js";

export interface KeySelectorOptions extends GlobalOptions {
  pattern?: string;
  hash?: string;
  all?: boolean;
}

export interface SelectedKey {
  name: string;
  hash: string;
  limit: number | null;
}

export async function getSelectedKeys(
  options: KeySelectorOptions,
  client?: OpenRouterClient,
): Promise<SelectedKey[]> {
  // Validate that exactly one selector is provided
  if (options.pattern && options.hash) {
    throw new Error("Cannot specify both --pattern and --hash. Choose one.");
  }

  if (options.all && (options.pattern || options.hash)) {
    throw new Error(
      "Cannot specify --all with --pattern or --hash. Choose one.",
    );
  }

  if (!options.pattern && !options.hash && !options.all) {
    throw new Error("Either --pattern, --hash, or --all must be provided");
  }

  let apiClient = client;
  if (!apiClient) {
    const provisioningKey = getProvisioningKey(options.provisioningKey);
    const workspace = await resolveWorkspace(
      provisioningKey,
      options.workspace,
    );
    apiClient = new OpenRouterClient(provisioningKey, { workspace });
  }

  // Get all keys
  const allKeys = await apiClient.listKeys(true);
  let selectedKeys = allKeys;

  // Filter by hash if provided
  if (options.hash) {
    selectedKeys = allKeys.filter((k) => k.hash === options.hash);
    if (selectedKeys.length === 0) {
      throw new Error(`No key found with hash: ${options.hash}`);
    }
  }
  // Filter by pattern if provided
  else if (options.pattern) {
    selectedKeys = allKeys.filter((k) => minimatch(k.name, options.pattern!));
    if (selectedKeys.length === 0) {
      throw new Error(`No keys match pattern: ${options.pattern}`);
    }
  } else if (options.all && selectedKeys.length === 0) {
    throw new Error("No keys found");
  }

  return selectedKeys.map((k) => ({
    name: k.name,
    hash: k.hash,
    limit: k.limit,
  }));
}

export async function getWorkspaceKeyHashes(
  client: OpenRouterClient,
  workspace?: string,
): Promise<Set<string> | undefined> {
  if (!workspace) {
    return undefined;
  }

  const keys = await client.listKeys(true);
  return new Set(keys.map((key) => key.hash));
}
