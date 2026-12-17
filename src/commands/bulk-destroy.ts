import chalk from "chalk";
import { OpenRouterClient } from "../lib/api-client.js";
import { getWorkspaceKeyHashes } from "../lib/key-selector.js";
import { parseKeyFile } from "../lib/file-parser.js";
import { getProvisioningKey } from "../utils/config.js";
import { resolveWorkspace } from "../utils/workspaces.js";
import type { GlobalOptions } from "../types.js";

export interface BulkDestroyOptions extends GlobalOptions {
  delimiter?: string;
  skipHeader?: boolean;
}

export interface BulkDestroyResult {
  deleted: string[];
  errors: Array<{ key: string; error: string }>;
}

export async function bulkDestroy(
  filePath: string,
  options: BulkDestroyOptions,
): Promise<BulkDestroyResult> {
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
  const deleted: string[] = [];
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
      await client.deleteKeyByHash(key.hash);
      console.error(chalk.green(`✓ Deleted key: "${key.name}"`));
      deleted.push(key.name);
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      errors.push({
        key: key.name,
        error: errorMessage,
      });
    }
  }

  return { deleted, errors };
}
