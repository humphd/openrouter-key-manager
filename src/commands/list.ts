import { minimatch } from "minimatch";
import { OpenRouterClient } from "../lib/api-client.js";
import { getProvisioningKey } from "../utils/config.js";
import { resolveWorkspace } from "../utils/workspaces.js";
import type { GlobalOptions, OutputFormat } from "../types.js";
import {
  loadKeyIdentityConfig,
  toKeySnapshot,
  type KeyIdentityConfig,
  type KeySnapshot,
} from "../lib/analytics/identity.js";

export interface ListOptions extends GlobalOptions {
  pattern?: string;
  includeDisabled?: boolean;
  format?: OutputFormat;
  output?: string;
  full?: boolean;
  identityConfig?: KeyIdentityConfig;
  identityFile?: string;
}

export type ListResult = KeySnapshot[];

export async function list(options: ListOptions): Promise<ListResult> {
  const provisioningKey = getProvisioningKey(options.provisioningKey);
  const workspace = await resolveWorkspace(provisioningKey, options.workspace);

  const { pattern, includeDisabled } = options;

  const identityConfig =
    options.identityConfig ??
    (options.identityFile
      ? await loadKeyIdentityConfig(options.identityFile)
      : undefined);

  const client = new OpenRouterClient(provisioningKey, { workspace });
  const allKeys = await client.listKeys(Boolean(includeDisabled));

  let filteredKeys = allKeys;
  if (!includeDisabled) {
    filteredKeys = filteredKeys.filter((key) => !key.disabled);
  }
  // Filter by pattern if specified
  if (pattern) {
    filteredKeys = filteredKeys.filter((key) => minimatch(key.name, pattern));
  }

  return filteredKeys.map((key) => toKeySnapshot(key, identityConfig));
}
