import { OpenRouterClient } from "../lib/api-client.js";
import { getWorkspaceKeyHashes } from "../lib/key-selector.js";
import { parseKeyFile } from "../lib/file-parser.js";
import { validateLimit } from "../lib/validators.js";
import { getProvisioningKey } from "../utils/config.js";
import { resolveWorkspace } from "../utils/workspaces.js";
import type { GlobalOptions } from "../types.js";

export interface BulkSetLimitOptions extends GlobalOptions {
  limit: number;
  delimiter?: string;
  skipHeader?: boolean;
  confirm?: boolean;
}

export interface BulkSetLimitResult {
  updated: string[];
  errors: Array<{ key: string; error: string }>;
}

export async function bulkSetLimit(
  filePath: string,
  options: BulkSetLimitOptions,
): Promise<BulkSetLimitResult> {
  validateLimit(options.limit);

  const provisioningKey = getProvisioningKey(options.provisioningKey);
  const workspace = await resolveWorkspace(provisioningKey, options.workspace);

  const keys = await parseKeyFile(
    filePath,
    options.delimiter,
    options.skipHeader ?? true,
  );

  const client = new OpenRouterClient(provisioningKey, { workspace });
  const workspaceKeyHashes = await getWorkspaceKeyHashes(
    client,
    options.workspace,
  );
  const updated: string[] = [];
  const errors: Array<{ key: string; error: string }> = [];

  for (const key of keys) {
    if (workspaceKeyHashes && !workspaceKeyHashes.has(key.hash)) {
      errors.push({
        key: key.name,
        error: `Key not found in workspace "${options.workspace}"`,
      });
      continue;
    }

    try {
      await client.setKeyLimit(key.hash, options.limit);
      updated.push(key.name);
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      errors.push({
        key: key.name,
        error: errorMessage,
      });
    }
  }

  return { updated, errors };
}
