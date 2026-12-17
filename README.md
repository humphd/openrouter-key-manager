# OpenRouter Key Manager

A Node.js library and CLI tool for [creating and managing](https://openrouter.ai/docs/features/provisioning-api-keys) [OpenRouter.ai](https://openrouter.ai/) API keys with flexible tagging and bulk operations, built on the official OpenRouter TypeScript SDK.

## Features

- **Bulk Operations**: Create, delete, rotate, and adjust limits for multiple keys at once
- **Flexible Tagging**: Organize API keys with custom tags for easy filtering
- **Usage Tracking**: Analyze requests, spend, tokens, models, caching, and cost breakdowns
- **Robust Analytics Collection**: Arbitrary UTC ranges, automatic 30-day chunking, metadata validation, truncation recovery, concurrency controls, resumable caching, and provenance manifests
- **Derived Analytics & Reports**: Key/model/app/daily/weekly/student/section/coding-agent datasets, outlier comparisons, distributions, projections, and self-contained HTML/PDF reports with anonymization
- **Pattern Matching**: Use glob patterns to manage groups of keys
- **Key Rotation**: Securely rotate keys while preserving names and limits
- **CSV-Based**: Simple CSV input/output for easy integration
- **Programmatic API**: Use as a library in your applications

> [!NOTE]
> The [blackboard2openrouter](https://www.npmjs.com/package/blackboard2openrouter) tool uses
> `openrouter-key-manager` in order to simplify generating API keys for students using Blackboard
> grade book exports.

## Installation

```bash
npm install openrouter-key-manager
```

Or run directly with `npx`:

```bash
npx openrouter-key-manager@latest [command] [options]
```

## Prerequisites

You need an **OpenRouter.ai Provisioning API Key**. Get one from your [OpenRouter.ai account dashboard](https://openrouter.ai/settings/keys).

Provide your **OpenRouter.ai Provisioning API Key** in one of two ways:

**Environment Variable (recommended):**

```bash
export OPENROUTER_PROVISIONING_KEY=your_provisioning_key_here
```

**Command Line Argument (CLI only):**

```bash
openrouter-key-manager --provisioning-key your_key_here [command]
```

## Workspaces

API Keys are created in a workspace. Each OpenRouter account has a `default` workspace if none is explicitly selected. You can override which workspace you use with the global `--workspace` flag. For example, list all keys in the `custom-workspace` workspace:

```bash
npx openrouter-key-manager --workspace custom-workspace list
```

The value you pass to `--workspace` can be the workspace's `id`, `name`, or `slug`.

The `workspaces` sub-command can also be used to view and manage workspaces.

### List Workspaces

To see a list of all workspaces, use `workspaces list`:

```bash
$ npx openrouter-key-manager workspaces list

Found 2 workspaces

┌────────────────────┬────────────────────┬──────────────────────────────────────┐
│ Name               │ Slug               │ ID                                   │
├────────────────────┼────────────────────┼──────────────────────────────────────┤
│ Seneca-Acad-AIP444 │ seneca-acad-aip444 │ 1576d782-43cd-424a-83ac-b7b9a37fc993 │
├────────────────────┼────────────────────┼──────────────────────────────────────┤
│ Default Workspace  │ default            │ 891e0cdd-b0ff-58c0-a36f-72f2a706d8c2 │
└────────────────────┴────────────────────┴──────────────────────────────────────┘
```

### Create Workspace

To create a new workspace, use `workspaces create`:

```bash
$ npx openrouter-key-manager workspaces create Test
✓ Created workspace: Test
  Slug: test
  ID: ed609d27-2cdd-447d-93c2-3b45622b4204
```

Include the optional `--slug` and `--description` flags to add more detail.

> [!NOTE]
> The slug must be URL-friendly (alphanumeric and dashes only).

### Delete Workspace

To delete an existing workspace, use `workspaces delete`:

```bash
$ npx openrouter-key-manager workspaces delete Test

Deleting a workspace cannot be undone.
The workspace must contain no API keys.
✔ Delete workspace "test"? Yes
✓ Deleted workspace: Test
  Slug: test
  ID: ed609d27-2cdd-447d-93c2-3b45622b4204
```

> [!NOTE]
> Delete all API Keys from a workspace before you try to delete the workspace itself.

## Usage

### CLI Usage

See the [CLI Commands](#commands) section below for detailed command documentation.

### Global options

These options are accepted by every command (and can be placed before or after
the command name):

- `-k, --provisioning-key <key>` - OpenRouter.ai Management API key
- `-w, --workspace <name-or-id>` - Select a workspace by ID, name, or slug

Commands that operate on API keys or workspace analytics (`create`,
`bulk-create`, `list`, `report`, `analytics`, `analytics query`,
`analytics collect`, `analytics report`, `delete`, `bulk-delete`, `disable`,
`enable`, `set-limit`, `bulk-set-limit`, `rotate`, and `bulk-rotate`) use the
selected workspace. Analytics commands print the resolved workspace name and
ID to stderr before running and warn when `--workspace` was omitted. When
`--workspace` is omitted, they use the Default workspace for an
organization-scoped management key, or the management key's own workspace for a
workspace-scoped key. The `workspaces list` and `workspaces create` commands are
organization-level operations and do not use `--workspace`; `workspaces delete`
takes the workspace as its positional argument. For the file-based bulk commands
(`bulk-delete`, `bulk-set-limit`, and `bulk-rotate`), explicitly passing
`--workspace` limits operations to hashes that belong to that workspace; hashes
outside it are reported as errors.

### Library Usage

Import and use the library functions in your application:

```typescript
import {
  create,
  bulkCreate,
  list,
  destroy,
  disable,
  enable,
  setLimit,
  rotate,
  report,
  analytics,
  analyticsQuery,
  analyticsCollect,
  analyticsReport,
  writeAnalyticsReport,
  getAnalyticsMeta,
  queryAnalytics,
} from "openrouter-key-manager";

// Create a single key
const key = await create({
  provisioningKey: "your-provisioning-key",
  email: "alice@example.com",
  tags: ["CCP555", "student"],
  limit: 15,
  expiresIn: "3 months",
});

console.log(`Created key: ${key.apiKey}`);
console.log(`Hash: ${key.hash}`);

// List all keys
const keys = await list({
  provisioningKey: "your-provisioning-key",
  includeDisabled: false,
});

console.log(`Found ${keys.length} active keys`);

// Disable a key
const result = await disable({
  provisioningKey: "your-provisioning-key",
  hash: key.hash,
});

console.log(`Disabled ${result.modified.length} key(s)`);

// Generate an HTML report
const reportResult = await report({
  provisioningKey: "your-provisioning-key",
  pattern: "*CCP555*",
});

// Save the HTML report
await writeFile("report.html", reportResult.html);

// Analyze the previous 30 complete UTC days by API key
const usage = await analytics({
  provisioningKey: "your-provisioning-key",
  pattern: "*CCP555*",
});

if (usage.view === "keys") {
  for (const row of usage.rows) {
    console.log(row.keyName, row.requests, row.totalSpend);
  }
}

// Collect chunked, merged datasets with diagnostics and outlier views
const collection = await analyticsCollect({
  provisioningKey: "your-provisioning-key",
  workspace: "my-workspace",
  from: "2026-09-01",
  to: "2026-12-16",
  datasets: ["keys", "app-models", "weekly", "students", "sections"],
  outDir: "analytics",
  outlier: "auto",
});

console.log(collection.manifest.actualCoverage);

// Build an anonymized HTML report from the collected data
const analyticsReportResult = await analyticsReport({
  provisioningKey: "your-provisioning-key",
  workspace: "my-workspace",
  from: "2026-09-01",
  to: "2026-12-16",
  anonymize: true,
  excludeOutlier: false,
});
await writeAnalyticsReport(analyticsReportResult, {
  format: "html",
  output: "analytics-report.html",
});
```

#### Library API Reference

All library functions accept an options object with a `provisioningKey` property, or you can pass it via environment variable:

```typescript
// Option 1: Pass provisioning key directly
const key = await create({
  provisioningKey: "your-key",
  email: "alice@example.com",
  limit: 15,
  expiresAt: "2027-12-31",
});

// Option 2: Use environment variable
process.env.OPENROUTER_PROVISIONING_KEY = "your-key";
const key = await create({
  email: "alice@example.com",
  limit: 15,
  expiresIn: "30d",
});
```

- **`create(options)`** - Create a single API key

  ```typescript
  interface CreateOptions {
    provisioningKey?: string;
    email: string;
    limit: number;
    tags?: string[];
    date?: string; // YYYY-MM-DD
    expiresAt?: string; // YYYY-MM-DD or YYYY-MM-DDTHH:mm:ssZ
    expiresIn?: string; // e.g. 30d, 12h, 3 months
  }
  ```

- **`bulkCreate(file, options)`** - Create multiple keys from CSV/JSON

  ```typescript
  interface BulkCreateOptions {
    provisioningKey?: string;
    limit: number;
    date?: string;
    expiresAt?: string;
    expiresIn?: string;
    delimiter?: string;
    skipHeader?: boolean;
  }
  ```

- **`list(options)`** - List API keys with full metadata snapshots

  ```typescript
  interface ListOptions {
    provisioningKey?: string;
    workspace?: string;
    pattern?: string;
    includeDisabled?: boolean;
    identityConfig?: KeyIdentityConfig;
    identityFile?: string;
    full?: boolean;
  }
  ```

  Returned key objects include the core fields (`name`, `hash`, `disabled`,
  `remaining`) plus full SDK metadata (`limit`, `usage`, usage period fields,
  timestamps, creator/workspace IDs) and derived identity fields (`email`,
  `section`, `tags`, `issuedDate`). `full` only controls table display
  truncation; JSON always contains the full objects.

- **`destroy(options)`** - Delete API keys

  ```typescript
  interface DestroyOptions {
    provisioningKey?: string;
    pattern?: string;
    hash?: string;
  }
  ```

- **`disable(options)`** / **`enable(options)`** - Disable/enable keys

  ```typescript
  interface DisableOptions {
    provisioningKey?: string;
    pattern?: string;
    hash?: string;
  }
  ```

- **`setLimit(options)`** - Update spending limits

  ```typescript
  interface SetLimitOptions {
    provisioningKey?: string;
    pattern?: string;
    hash?: string;
    limit: number;
  }
  ```

- **`rotate(options)`** - Rotate API keys

  ```typescript
  interface RotateOptions {
    provisioningKey?: string;
    pattern?: string;
    hash?: string;
  }
  ```

- **`report(options)`** - Generate HTML usage report

  ```typescript
  interface ReportOptions {
    provisioningKey?: string;
    pattern?: string;
    includeDisabled?: boolean;
  }
  ```

- **`analytics(options)`** - Query curated workspace analytics

  ```typescript
  type AnalyticsView = "keys" | "summary" | "models";
  type AnalyticsPeriod = "hour" | "day" | "7-days" | "30-days" | "90-days";

  interface AnalyticsOptions {
    provisioningKey?: string;
    workspace?: string;
    view?: AnalyticsView; // default: "keys"
    period?: AnalyticsPeriod; // default: "30-days"
    from?: string; // custom UTC range start; requires to
    to?: string; // custom UTC range end (exclusive)
    pattern?: string;
    includeDisabled?: boolean;
    onWorkspaceResolved?: (workspace: Workspace) => void;
  }
  ```

  The discriminated `AnalyticsResult` contains the resolved workspace, UTC
  range, normalized rows, query count/time, truncation state, and warnings.

- **`analyticsQuery(options)`** - Generic validated analytics query

  Accepts arbitrary metrics, dimensions, filters, granularity, ordering, and
  custom ranges (or a JSON query file). Ranges are validated against live
  metadata, split into <=30-day chunks, merged, and recovered automatically
  from truncation where possible. Returns normalized rows plus a provenance
  `manifest`.

- **`analyticsCollect(options)`** - Collect named datasets and derived views

  Runs the requested dataset specifications with chunking, concurrency,
  optional caching, duplicate-key disambiguation, outlier comparisons, and
  writes JSON/CSV datasets, `all-keys` metadata snapshots, and `manifest.json`
  when `outDir` is set.

- **`analyticsReport(options)`** - Generate analytics HTML reports

  Collects report datasets and renders a self-contained HTML report (or writes
  a PDF via `writeAnalyticsReport`) with KPI cards, weekly/cumulative charts,
  model/app/category breakdowns, outlier comparison, projections, usage
  distributions, section rollups, and optional anonymization with identifier
  leak verification.

- **Generic analytics helpers** are also exported for building custom
  pipelines: `executeAnalyticsQuery`, `parseAnalyticsRange`,
  `splitAnalyticsRange`, `mergeAnalyticsRows`, `addDerivedMetrics`,
  `toWeeklyRows`, `toCumulativeRows`, `computeProjectionScenarios`,
  `parseKeyIdentity`, `toKeySnapshot`, `classifyApp`, `detectOutlier`,
  `subtractOutlierRows`, `collectIdentifiers`, `assertAnonymizedOutput`, and
  query cache helpers. `getAnalyticsMeta()` and raw `queryAnalytics(query)`
  remain available for direct API access.

## Quick Start

### 1. Create API Keys for Multiple Users

Create a CSV file with user information, including their `email` and one or more `tag`s (every column after `email` is considered a tag):

**accounts.csv:**

```csv
email,course,role
alice@example.com,CCP555,student
bob@example.com,CCP555,student
carol@example.com,CCP555,professor
```

Use this file to create keys for each user with the specified spending limit (limits are per user and in US dollars):

```bash
openrouter-key-manager bulk-create --limit 15 accounts.csv
```

You can also create keys with an expiration date or relative lifetime:

```bash
# Expire at the end of 2027-12-31 UTC
openrouter-key-manager bulk-create --limit 15 --expires-at 2027-12-31 accounts.csv

# Expire 3 months from now
openrouter-key-manager bulk-create --limit 15 --expires-in "3 months" accounts.csv
```

This will generate API Keys for all users in `accounts.csv` and create a CSV file (e.g., `CCP555-student-2025-01-15.csv`) containing the newly created keys:

```csv
name,key,hash
alice@example.com CCP555 student 2025-01-15,sk-or-v1-abc123...,hash-abc123...
bob@example.com CCP555 student 2025-01-15,sk-or-v1-def456...,hash-def456...
carol@example.com CCP555 professor 2025-01-15,sk-or-v1-ghi789...,hash-ghi789...
```

**Important:**

- The `key` column contains the actual API keys to distribute to users
- The `hash` column is used for management operations (list, disable, delete, rotate)
- **Keep this CSV file secure** - it contains sensitive API keys

### 2. Monitor Usage

List all active keys (use `--include-disabled` to see all keys):

```bash
openrouter-key-manager list
```

By default, the `name` and `hash` columns are truncated for readability. Use `--full` to see complete values:

```bash
openrouter-key-manager list --full
```

List keys by pattern (e.g., email or tag):

```bash
openrouter-key-manager list --pattern "*CCP555*"
```

Generate a detailed HTML report for all or some keys:

```bash
openrouter-key-manager report --pattern "*CCP555*"
```

Analyze usage over the previous 30 complete UTC days:

```bash
openrouter-key-manager analytics
openrouter-key-manager analytics --summary
openrouter-key-manager analytics --models --period 7-days
```

Collect a semester of chunked datasets with a provenance manifest and
with/without-outlier views:

```bash
openrouter-key-manager analytics collect \
  --workspace "Course Workspace" \
  --from 2026-09-01 --to 2026-12-16 \
  --out-dir analytics \
  --outlier auto
```

Generate an anonymized analytics report with charts, breakdowns, and
projections:

```bash
openrouter-key-manager analytics report \
  --workspace "Course Workspace" \
  --from 2026-09-01 --to 2026-12-16 \
  --anon --theme light --format html \
  --output course-analytics.html
```

### 3. Adjust Spending Limits

Increase limits for students running low on credits:

```bash
# Single key by hash
openrouter-key-manager set-limit --hash abc123... --limit 25 -y

# All students in a course
openrouter-key-manager set-limit --pattern "*CCP555*student*" --limit 25 -y

# Bulk update from CSV
openrouter-key-manager bulk-set-limit --limit 25 CCP555-student-2025-01-15.csv -y
```

### 4. Rotate Keys

Rotate keys for security (generates new keys with same names and limits):

```bash
# Rotate specific key
openrouter-key-manager rotate --hash abc123... -y

# Rotate all keys for a course
openrouter-key-manager rotate --pattern "*CCP555*" -y

# Bulk rotate from CSV
openrouter-key-manager bulk-rotate CCP555-student-2025-01-15.csv -y
```

### 5. Manage Keys

Disable keys temporarily:

```bash
openrouter-key-manager disable --pattern "*CCP555*student*" -y
```

Re-enable keys:

```bash
openrouter-key-manager enable --pattern "*CCP555*student*" -y
```

Delete keys permanently:

```bash
# Delete by pattern
openrouter-key-manager delete --pattern "*CCP555*" -y

# Or delete using the hash from your CSV
openrouter-key-manager delete --hash abc123... -y
```

## Commands

### Rate limiting

Key create, update, and delete requests are paced to stay under OpenRouter's
per-IP burst limit (up to 60 write requests per minute by default). If a `429`
rate-limit response is still returned, the command prints a message, pauses
until the limit clears (honoring `Retry-After` / `X-RateLimit-Reset` headers,
or using exponential backoff when no headers are present), and then retries
automatically before continuing.

### `create`

Create a single API key and save it to a CSV file.

```bash
openrouter-key-manager create [options]
```

**Required Options:**

- `-l, --limit <amount>` - Spending limit in US dollars (e.g., `10` for $10)
- `-e, --email <email>` - User's email address

**Optional:**

- `-t, --tags <tags...>` - Multiple tags passed as separate arguments (e.g., `--tags CCP555 student`)
- `-d, --date <date>` - Issue date in `YYYY-MM-DD` format (default: today)
- `--expires-at <datetime>` - Expire at a UTC date/time (`YYYY-MM-DD` or `YYYY-MM-DDTHH:mm:ssZ`)
- `--expires-in <duration>` - Expire after a duration like `30d`, `12h`, or `3 months`
- `-o, --output <file>` - CSV output filename (default: auto-generated)

**Examples:**

```bash
# Create key with tags
openrouter-key-manager create \
  --limit 10 \
  --email alice@example.com \
  --tags CCP555 student

# Create key without tags
openrouter-key-manager create \
  --limit 10 \
  --email bob@example.com

# Create key that expires at the end of a UTC day
openrouter-key-manager create \
  --limit 10 \
  --email alice@example.com \
  --expires-at 2027-12-31

# Create key that expires after 90 days
openrouter-key-manager create \
  --limit 10 \
  --email alice@example.com \
  --expires-in 90d

# Specify custom output filename
openrouter-key-manager create \
  --limit 10 \
  --email alice@example.com \
  --tags CCP555 student \
  --output alice-key.csv
```

**Output:**

Creates a CSV file with the key `name`, `key`, and `hash` columns:

```csv
name,key,hash
alice@example.com CCP555 student 2025-01-15,sk-or-v1-abc123...,hash-abc123...
```

- **name**: The key identifier (email + tags + date)
- **key**: The actual API key to give to the user
- **hash**: The key's unique identifier for management operations

**Default Filename:** `{email}-{date}.csv` or `{tags}-{date}.csv`

---

### `bulk-create`

Create API keys for multiple users from a CSV/TSV file.

```bash
openrouter-key-manager bulk-create [options] <file>
```

**Arguments:**

- `<file>` - CSV or TSV file with account information

**Required Options:**

- `-l, --limit <amount>` - Spending limit in US dollars (e.g., `10` for $10)

**Optional:**

- `-d, --date <date>` - Issue date in `YYYY-MM-DD` format (default: today)
- `--expires-at <datetime>` - Expire at a UTC date/time (`YYYY-MM-DD` or `YYYY-MM-DDTHH:mm:ssZ`)
- `--expires-in <duration>` - Expire after a duration like `30d`, `12h`, or `3 months`
- `--delimiter <char>` - Field delimiter (auto-detected: `.csv`=`,`,
  `.tsv`=`\t`)
- `--skip-header [boolean]` - Skip first row (default: `true`)
- `-o, --output <file>` - CSV output filename (default: auto-generated)

**Input File Format:**

The input CSV must have `email` as the first column. All subsequent columns
are treated as `tag`s (optional):

```csv
email,tag1,tag2,tag3
alice@example.com,CCP555,student,section-A
bob@example.com,CCP555,student,section-B
carol@example.com,CCP555,professor
dave@example.com
```

**Key Points:**

- First column: email (required)
- Remaining columns: tags (optional)
- Empty tag cells are ignored
- Rows can have just email with no tags

**Examples:**

```bash
# Create keys with default output filename
openrouter-key-manager bulk-create --limit 10 accounts.csv

# Create keys that expire at the end of 2027-12-31 UTC
openrouter-key-manager bulk-create --limit 10 --expires-at 2027-12-31 accounts.csv

# Create keys that expire in 3 months
openrouter-key-manager bulk-create --limit 10 --expires-in "3 months" accounts.csv

# Specify custom output filename
openrouter-key-manager bulk-create \
  --limit 10 \
  --output ccp555-keys.csv \
  accounts.csv

# Use TSV file
openrouter-key-manager bulk-create --limit 10 accounts.tsv

# Specify custom delimiter
openrouter-key-manager bulk-create \
  --limit 10 \
  --delimiter "|" \
  accounts.txt
```

**Output:**

Creates a CSV file with `name`, `key`, and `hash` columns:

```csv
name,key,hash
alice@example.com CCP555 student 2025-01-15,sk-or-v1-abc123...,hash-abc123...
bob@example.com CCP555 student 2025-01-15,sk-or-v1-def456...,hash-def456...
```

- **name**: The key identifier (email + tags + date)
- **key**: The actual API key to distribute to users
- **hash**: The key's unique identifier for management operations

**Default Filename:** `{tags}-{date}.csv` (e.g., `CCP555-student-2025-01-15.csv`)

**Security Note:** This CSV contains actual API keys. Store it securely and distribute keys to users through secure channels.

---

### `list`

List API keys with usage information.

```bash
openrouter-key-manager list [options]
```

**Options:**

- `-p, --pattern <pattern>` - Filter by glob pattern
- `--include-disabled` - Include disabled keys (default: false)
- `-f, --format <format>` - Output format: `table`, `json`, or `csv`
  (default: `table`)
- `-o, --output <file>` - Write to file instead of stdout
- `--full` - Show full name and hash in table output (default: truncated)
- `--identity <file>` - Identity overrides/section regex JSON used for derived
  `email`, `section`, and `tags` fields

**Examples:**

```bash
# List all active keys (truncated display)
openrouter-key-manager list

# List with full name and hash
openrouter-key-manager list --full

# List keys matching a pattern
openrouter-key-manager list --pattern "*CCP555*"

# List keys for a specific user
openrouter-key-manager list --pattern "alice@example.com*"

# Include disabled keys
openrouter-key-manager list --include-disabled

# Export to CSV
openrouter-key-manager list \
  --pattern "*CCP555*" \
  --format csv \
  --output ccp555-status.csv
```

**Output Fields:**

- `name` - Key name (email + tags + date)
  - **Default**: Truncated at first space (shows email only)
  - **With `--full`**: Complete name
- `hash` - Key hash identifier (for management operations)
  - **Default**: First 7 characters
  - **With `--full`**: Complete hash
- `remaining` - Remaining budget in dollars
- `disabled` - Whether the key is disabled

JSON output also includes full key metadata (`limit`, `usage`, usage period
fields, `createdAt`, `expiresAt`, `lastUsedAt`, workspace/creator IDs) and
derived identity fields (`email`, `section`, `tags`, `issuedDate`, plus
`keyHashes`/`keyNames` style details on analytics snapshots).

**Note:** The `list` command does **not** show the actual API keys for
security reasons. It only shows the hash, which can be used for management
operations.

**Truncation Behavior:**

By default, the table format truncates columns for readability:

- `name`: Shows only the email (splits at first space)
- `hash`: Shows first 7 characters

Use `--full` to see complete values. JSON and CSV formats always show full values.

**CSV Output Format:**

```csv
name,hash,remaining,disabled
alice@example.com CCP555 student 2025-01-15,hash-abc123...,8.45,false
bob@example.com CCP555 student 2025-01-15,hash-def456...,2.10,false
```

**Glob Patterns:**

Use standard glob wildcards (quote to avoid shell expansion):

- `*` - Match any characters
- `?` - Match single character
- `**` - Match across separators

Examples:

- `"*CCP555*"` - All keys with CCP555 tag
- `"alice@example.com*"` - All keys for alice
- `"*2025-01-15*"` - All keys from specific date
- `"*CCP555*student*"` - Keys with both tags

---

### `set-limit`

Set the spending limit for one or more API keys.

```bash
openrouter-key-manager set-limit [options]
```

**Required Options:**

- `-l, --limit <amount>` - New spending limit in US dollars (e.g., `25` for $25)

**Other Options:**

- `-p, --pattern <pattern>` - Filter by glob pattern
- `--hash <hash>` - Specific key hash to update
- `--all` - Select all keys in the workspace
- `-y, --confirm` - Skip confirmation prompt

**Note:** Exactly one of `--pattern`, `--hash`, or `--all` is required.

**Examples:**

```bash
# Update specific key by hash
openrouter-key-manager set-limit --hash hash-abc123... --limit 25 -y

# Update all keys matching pattern (with confirmation)
openrouter-key-manager set-limit --pattern "*CCP555*student*" --limit 25

# Update all keys for a user
openrouter-key-manager set-limit --pattern "alice@example.com*" --limit 30 -y

# Increase limits for all students in a course
openrouter-key-manager set-limit --pattern "*CCP555*" --limit 20 -y
```

**Use Cases:**

- Students running low on credits mid-semester
- Adjusting budgets for final projects
- Increasing limits for TAs or professors
- Bulk budget adjustments

---

### `bulk-set-limit`

Set spending limits for multiple API keys using a CSV or JSON file.

```bash
openrouter-key-manager bulk-set-limit [options] <file>
```

**Arguments:**

- `<file>` - CSV or JSON file with key information

**Required Options:**

- `-l, --limit <amount>` - New spending limit in US dollars (e.g., `25` for $25)

**Other Options:**

- `--delimiter <char>` - Field delimiter for CSV (auto-detected)
- `--skip-header [boolean]` - Skip first row (default: true)
- `-y, --confirm` - Skip confirmation prompt

**Input File Format:**

You can use the CSV file created by `create` or `bulk-create`, or create a simple CSV with just `name` and `hash` columns:

**CSV (from bulk-create):**

```csv
name,key,hash
alice@example.com CCP555 student 2025-01-15,sk-or-v1-abc123...,hash-abc123...
bob@example.com CCP555 student 2025-01-15,sk-or-v1-def456...,hash-def456...
```

**CSV (minimal):**

```csv
name,hash
alice@example.com CCP555 student 2025-01-15,hash-abc123...
bob@example.com CCP555 student 2025-01-15,hash-def456...
```

**JSON:**

```json
[
  {
    "name": "alice@example.com CCP555 student 2025-01-15",
    "hash": "hash-abc123..."
  },
  {
    "name": "bob@example.com CCP555 student 2025-01-15",
    "hash": "hash-def456..."
  }
]
```

**Examples:**

```bash
# Update limits using CSV from bulk-create
openrouter-key-manager bulk-set-limit \
  --limit 25 \
  CCP555-student-2025-01-15.csv -y

# Update with confirmation prompt
openrouter-key-manager bulk-set-limit \
  --limit 30 \
  CCP555-keys.csv

# Update using JSON file
openrouter-key-manager bulk-set-limit \
  --limit 20 \
  keys.json -y
```

**Use Cases:**

- Mid-semester budget increases for entire class
- Adjusting limits for specific groups
- Restoring limits after temporary reductions

---

### `rotate`

Rotate one or more API keys by deleting the old key and creating a new one with the same name and limit. **This generates new API keys that must be distributed to users.**

```bash
openrouter-key-manager rotate [options]
```

**Options:**

- `-p, --pattern <pattern>` - Filter by glob pattern
- `--hash <hash>` - Specific key hash to rotate
- `--all` - Select all keys in the workspace
- `-y, --confirm` - Skip confirmation prompt
- `-o, --output <file>` - CSV output file (default: auto-generated)

**Note:** Exactly one of `--pattern`, `--hash`, or `--all` is required.

**Examples:**

```bash
# Rotate specific key by hash
openrouter-key-manager rotate --hash hash-abc123... -y

# Rotate all keys matching pattern (with confirmation)
openrouter-key-manager rotate --pattern "*CCP555*"

# Rotate all keys for a user
openrouter-key-manager rotate --pattern "alice@example.com*" -y

# Rotate with custom output filename
openrouter-key-manager rotate \
  --pattern "*CCP555*" \
  --output ccp555-rotated-keys.csv -y
```

**Output:**

Creates a CSV file with the new keys:

```csv
name,key,hash
alice@example.com CCP555 student 2025-01-15,sk-or-v1-xyz789...,hash-xyz789...
bob@example.com CCP555 student 2025-01-15,sk-or-v1-uvw456...,hash-uvw456...
```

**Important:**

- Old keys are **permanently deleted**
- New keys have the **same name and limit** as the old keys
- Users **must update** to the new API keys
- The old API keys will **no longer work**

**Use Cases:**

- Security incident response (compromised keys)
- Semester transitions (reuse same key names)
- Periodic security rotation policy
- Revoking access while maintaining key structure

**Default Filename:** `rotated-{date}.csv`

---

### `bulk-rotate`

Rotate multiple API keys using a CSV or JSON file.

```bash
openrouter-key-manager bulk-rotate [options] <file>
```

**Arguments:**

- `<file>` - CSV or JSON file with key information

**Options:**

- `--delimiter <char>` - Field delimiter for CSV (auto-detected)
- `--skip-header [boolean]` - Skip first row (default: true)
- `-y, --confirm` - Skip confirmation prompt
- `-o, --output <file>` - CSV output file (default: auto-generated)

**Input File Format:**

You can use the CSV file created by `create` or `bulk-create`, or create a simple CSV with just `name` and `hash` columns:

**CSV (from bulk-create):**

```csv
name,key,hash
alice@example.com CCP555 student 2025-01-15,sk-or-v1-abc123...,hash-abc123...
bob@example.com CCP555 student 2025-01-15,sk-or-v1-def456...,hash-def456...
```

**CSV (minimal):**

```csv
name,hash
alice@example.com CCP555 student 2025-01-15,hash-abc123...
bob@example.com CCP555 student 2025-01-15,hash-def456...
```

**JSON:**

```json
[
  {
    "name": "alice@example.com CCP555 student 2025-01-15",
    "hash": "hash-abc123..."
  },
  {
    "name": "bob@example.com CCP555 student 2025-01-15",
    "hash": "hash-def456..."
  }
]
```

**Examples:**

```bash
# Rotate using CSV from bulk-create
openrouter-key-manager bulk-rotate CCP555-student-2025-01-15.csv -y

# Rotate with confirmation prompt
openrouter-key-manager bulk-rotate CCP555-keys.csv

# Rotate using JSON file
openrouter-key-manager bulk-rotate keys.json -y

# Specify custom output filename
openrouter-key-manager bulk-rotate \
  --output ccp555-new-keys.csv \
  CCP555-old-keys.csv -y
```

**Output:**

Creates a CSV file with the new keys:

```csv
name,key,hash
alice@example.com CCP555 student 2025-01-15,sk-or-v1-xyz789...,hash-xyz789...
bob@example.com CCP555 student 2025-01-15,sk-or-v1-uvw456...,hash-uvw456...
```

**Important:**

- Old keys are **permanently deleted**
- New keys have the **same names and limits** as the old keys
- Users **must update** to the new API keys
- The old API keys will **no longer work**

**Use Cases:**

- Rotating all keys at semester end
- Security incident affecting multiple users
- Implementing periodic rotation policy
- Migrating to new key generation

**Default Filename:** `rotated-{date}.csv`

---

### `disable`

Disable one or more API keys. Disabled keys cannot be used but can be re-enabled later.

```bash
openrouter-key-manager disable [options]
```

**Options:**

- `-p, --pattern <pattern>` - Filter by glob pattern
- `--hash <hash>` - Specific key hash to disable
- `--all` - Select all keys in the workspace
- `-y, --confirm` - Skip confirmation prompt

**Note:** Exactly one of `--pattern`, `--hash`, or `--all` is required.

**Examples:**

```bash
# Disable specific key by hash
openrouter-key-manager disable --hash hash-abc123... -y

# Disable all keys matching pattern (with confirmation)
openrouter-key-manager disable --pattern "*CCP555*"

# Disable all keys for a user
openrouter-key-manager disable --pattern "alice@example.com*" -y
```

---

### `enable`

Re-enable one or more previously disabled API keys.

```bash
openrouter-key-manager enable [options]
```

**Options:**

- `-p, --pattern <pattern>` - Filter by glob pattern
- `--hash <hash>` - Specific key hash to enable
- `--all` - Select all keys in the workspace
- `-y, --confirm` - Skip confirmation prompt

**Note:** Exactly one of `--pattern`, `--hash`, or `--all` is required.

**Examples:**

```bash
# Enable specific key by hash
openrouter-key-manager enable --hash hash-abc123... -y

# Enable all keys matching pattern (with confirmation)
openrouter-key-manager enable --pattern "*CCP555*"

# Enable all keys for a user
openrouter-key-manager enable --pattern "alice@example.com*" -y
```

---

### `delete`

Permanently delete one or more API keys. **This cannot be undone.**

```bash
openrouter-key-manager delete [options]
```

**Options:**

- `-p, --pattern <pattern>` - Filter by glob pattern
- `--hash <hash>` - Specific key hash to delete
- `--all` - Select all keys in the workspace
- `-y, --confirm` - Skip confirmation prompt

**Note:** Exactly one of `--pattern`, `--hash`, or `--all` is required.

**Examples:**

```bash
# Delete specific key by hash
openrouter-key-manager delete --hash hash-abc123... -y

# Delete all keys matching pattern (with confirmation)
openrouter-key-manager delete --pattern "*CCP555*"

# Delete all keys from specific date
openrouter-key-manager delete --pattern "*2025-01-15*" -y

# Delete every key in a workspace (confirmation lists the keys first)
openrouter-key-manager delete --workspace custom-workspace --all

# Skip confirmation in automation
openrouter-key-manager delete --workspace custom-workspace --all -y
```

---

### `bulk-delete`

Delete multiple API keys using a CSV or JSON file.

```bash
openrouter-key-manager bulk-delete [options] <file>
```

**Arguments:**

- `<file>` - CSV or JSON file with key information

**Options:**

- `--delimiter <char>` - Field delimiter for CSV (auto-detected)
- `--skip-header [boolean]` - Skip first row (default: true)
- `-y, --confirm` - Skip confirmation prompt

**Input File Format:**

You can use the CSV file created by `create` or `bulk-create`, or create a simple CSV with just `name` and `hash` columns (i.e., the `key` itself is not needed):

**CSV (from bulk-create):**

```csv
name,key,hash
alice@example.com CCP555 student 2025-01-15,sk-or-v1-abc123...,hash-abc123...
bob@example.com CCP555 student 2025-01-15,sk-or-v1-def456...,hash-def456...
```

**CSV (minimal):**

```csv
name,hash
alice@example.com CCP555 student 2025-01-15,hash-abc123...
bob@example.com CCP555 student 2025-01-15,hash-def456...
```

**JSON:**

```json
[
  {
    "name": "alice@example.com CCP555 student 2025-01-15",
    "hash": "hash-abc123..."
  },
  {
    "name": "bob@example.com CCP555 student 2025-01-15",
    "hash": "hash-def456..."
  }
]
```

**Note:** The `bulk-delete` command only needs the `name` and `hash` columns. If your CSV has additional columns (like `key`), they will be ignored.

**Examples:**

```bash
# Delete using CSV from bulk-create
openrouter-key-manager bulk-delete CCP555-student-2025-01-15.csv -y

# Delete with confirmation prompt
openrouter-key-manager bulk-delete CCP555-keys.csv

# Delete using JSON file
openrouter-key-manager bulk-delete keys.json -y
```

Progress for each key is printed as it is deleted. If the request is rate
limited, the command pauses and retries automatically before continuing.

---

### `analytics`

Show curated usage analytics for current API keys in the selected workspace.
The default view has one row per key; `--summary` produces one workspace row,
and `--models` groups usage by model.

```bash
openrouter-key-manager analytics [options]
```

**Options:**

- `--summary` - Show one aggregate workspace row
- `--models` - Group usage by model
- `--period <period>` - Completed UTC window: `hour`, `day`, `7-days`,
  `30-days`, or `90-days` (default: `30-days`)
- `--from <date>` / `--to <date>` - Custom half-open UTC range
  `[from, to)` (`YYYY-MM-DD` or ISO 8601); both are required together
- `-p, --pattern <pattern>` - Select API keys by glob pattern
- `--include-disabled` - Include disabled keys (default: false)
- `-f, --format <format>` - Output `table`, `json`, or `csv` (default:
  `table`)
- `-o, --output <file>` - Write output to a file instead of stdout

`--summary` and `--models` are mutually exclusive. Fixed periods always exclude
the current partial UTC hour or day. All ranges are automatically split into
<=30-day chunks, merged client-side, and validated against the live analytics
metadata. Queries use an explicit `limit` up to 10,000 and recover from
truncation where possible by raising the limit or splitting windows. Duplicate
key names are disambiguated with per-key hash queries so attribution does not
drift between chunks. The command prints the resolved workspace name/ID and
warns when `--workspace` was omitted.

**Examples:**

```bash
# Previous 30 complete UTC days, one row per active key
openrouter-key-manager analytics

# Previous complete UTC day, summarized for the workspace
openrouter-key-manager analytics --summary --period day

# Custom semester range
openrouter-key-manager analytics \
  --models \
  --from 2026-09-01 \
  --to 2026-12-16 \
  --workspace "Course Workspace"

# Export the previous completed hour as CSV
openrouter-key-manager analytics \
  --period hour \
  --include-disabled \
  --format csv \
  --output hourly-analytics.csv
```

Every view includes requests, total spend, total/prompt/completion/reasoning/
cached tokens, cache hit rate, and blended cost per million tokens. Cache hit
rate is cached tokens divided by prompt tokens; blended cost is total spend
divided by total tokens, multiplied by one million. A zero denominator produces
zero.

The command uses OpenRouter's
[analytics query API](https://openrouter.ai/docs/api/api-reference/analytics/query-analytics-data),
not the older fixed-window activity endpoint. For arbitrary metrics/dimensions,
named datasets, historical key reconciliation, derived analysis, and reports,
use the `analytics query`, `analytics collect`, and `analytics report`
subcommands below.

---

### `analytics query`

Run a generic, validated, chunked, and merged analytics query.

```bash
openrouter-key-manager analytics query [options]
```

**Options:**

- `--query <file>` - JSON query body file (same shape as the OpenRouter
  analytics query body; `timeRange.start`/`end` may be strings or dates)
- `--from <date>` / `--to <date>` - Half-open UTC range `[from, to)`
- `--metrics <list>` - Comma-separated metric names
- `--dimensions <list>` - Comma-separated dimension names (max 2)
- `--granularity <granularity>` - e.g. `hour`, `day`, `week`, `month`
- `--filter <expr>` - Repeatable filter expression:
  `field=operator:value` (e.g. `model=eq:gpt-4o` or
  `api_key_id=in:hash1,hash2`; array values may also be JSON)
- `--limit <number>` - Rows per query, max 10,000 (default 10,000)
- `--group-limit <number>` - Max rows per dimension combination
- `--order-by <field:asc|desc>` - Ordering
- `--dry-run` - Print planned queries/windows without calling the query API
- `--concurrency <number>` - Max concurrent chunk queries (default 4)
- `--cache-dir <dir>` - Directory for resumable query-response caching
- `--refresh` - Ignore cached responses
- `--max-chunk-days <days>` - Chunk size in days, 1-31 (default 30)
- `-f, --format <format>` - `table`, `json`, or `csv` (default: `table`)
- `-o, --output <file>` - Write output to a file
- `--manifest <file>` - Write query manifest/provenance JSON separately

If no `workspace` filter is present, the resolved workspace (including the
Default workspace fallback if `--workspace` is omitted) is added explicitly. The
query is validated against `getAnalyticsMeta()`, known API constraints are
checked up front, incompatible request/error metrics are split into a separate
query when compatible with the dimensions, and failed possible-cache metric
queries retry without those metrics when other metrics remain. JSON output
contains the normalized `rows`, coverage, query stats, warnings, and a
`manifest`; CSV/table output contains the merged rows.

**Example:**

```bash
openrouter-key-manager analytics query \
  --workspace "Course Workspace" \
  --from 2026-09-01 --to 2026-12-16 \
  --metrics request_count,total_usage,tokens_total,tokens_prompt,tokens_completion,reasoning_tokens,cached_tokens \
  --dimensions api_key_id,model \
  --granularity day \
  --limit 10000 \
  --filter "model=in:openai/gpt-4o,anthropic/claude-sonnet-4" \
  --manifest key-models-manifest.json \
  --format json \
  --output key-models.json
```

**Query file example:**

```json
{
  "metrics": ["request_count", "total_usage", "tokens_total"],
  "dimensions": ["model"],
  "granularity": "day",
  "filters": [
    { "field": "workspace", "operator": "eq", "value": "<workspace-id>" }
  ],
  "timeRange": {
    "start": "2026-09-01T00:00:00Z",
    "end": "2026-12-16T00:00:00Z"
  },
  "orderBy": { "field": "total_usage", "direction": "desc" }
}
```

```bash
openrouter-key-manager analytics query \
  --query query.json --dry-run
```

---

### `analytics collect`

Collect named primary and derived datasets with automatic chunking, merging,
manifest provenance, optional outlier comparisons, and resumable caching.

```bash
openrouter-key-manager analytics collect --from <date> --to <date> [options]
```

**Options:**

- `--from <date>` / `--to <date>` - Required half-open UTC range
- `--datasets <list>` - Comma-separated dataset names (default: comprehensive
  set of primary + derived datasets below)
- `--metrics <list>` - Comma-separated additive metrics (default includes
  requests, usage, token kinds, cache/cost breakdowns, and cached response
  counts)
- `--out-dir <dir>` - Output directory (default: `analytics`)
- `--format <format>` - Dataset file format: `json`, `csv`, or `both`
  (default: `both`)
- `-p, --pattern <pattern>` - Select matching keys (switches to current-key
  filtering)
- `--exclude-disabled` - Exclude disabled keys from key-filtered selection
- `--key-filter <mode>` - `workspace` (default; explicit workspace filter
  captures historical/deleted keys when resolvable) or `current` (filter current
  key hashes; enables exact duplicate-name disambiguation)
- `--no-disambiguate-duplicate-keys` - Disable the default per-key hash queries
  for duplicate key names
- `--outlier <selector>` - `none` (default), `auto`, or a key hash/name/email
  to exclude; when active, also writes `*-excluding-outlier` datasets
- `--outlier-metric <metric>` - Metric for `--outlier auto` (default:
  `tokens_total`)
- `--identity <file>` - Identity overrides/section regex JSON
- `--classification <file>` - Coding-agent classification JSON
- `--concurrency <number>` - Max concurrent queries (default 4)
- `--cache-dir <dir>` - Directory for resumable query-response caching
- `--refresh` - Ignore cached responses
- `--max-chunk-days <days>` - Chunk size in days, 1-31 (default 30)
- `--dry-run` - Plan queries without executing or writing files

**Primary dataset specifications:**

- `keys` - per-key totals
- `key-models`, `key-apps` - per-key breakdowns
- `app-models` - app × model
- `daily`, `daily-key`, `daily-app`, `daily-model`, `daily-key-app`,
  `daily-app-model` - daily time series
- `skins`, `origins` - breakdowns by skin/origin (optional; skipped with a
  warning if absent from live metadata)
- `errors` - request/error metrics (`total_request_count`, `gateway_5xx_count`,
  `provider_5xx_count`) queried separately with compatible dimensions

**Derived datasets:**

- `summary` - one workspace aggregate row with key counts
- `models`, `apps` - rolled up from `app-models`
- `weekly`, plus `weekly-key`, `weekly-app`, `weekly-model`, `weekly-key-app`,
  `weekly-app-model` - ISO-week rollups (Monday UTC) with `isPartialWeek`
- `students` - duplicate/retry key consolidation by email with top model/app
  and coding-agent totals; `sections` - section-level rollup from students
- `coding-agent-app-models`, `coding-agent-models`, `coding-agent-weekly` -
  configurable coding-agent views, including active agent users per week

**Files written:**

- One JSON and/or CSV file per requested dataset: `<out-dir>/<dataset>.json`
  and `.csv`
- When outlier exclusion is active: matching
  `<out-dir>/<dataset>-excluding-outlier.json` / `.csv` files
- `all-keys.json` / `.csv` - full key metadata + derived identity snapshot
- `manifest.json` - workspace, requested vs actual coverage, chunks, query
  counts/time, truncation/warnings, per-dataset metadata, key summary (including
  unmatched/ambiguous IDs), outlier descriptor, and methodology notes

**Key identity and historical keys:**

- Default `workspace` filtering includes usage from deleted/rotated keys that
  are still returned by the analytics API. Rows are reconciled by hash first and
  unique name second; unmatched/deleted IDs are reported in the manifest and
  retained with derived email/section when parseable. Ambiguous duplicate names
  are marked rather than arbitrarily assigned.
- `--key-filter current` filters current key hashes and (by default) queries each
  duplicate-name key separately so per-key rows are exact. Use `--no-disambiguate-duplicate-keys`
  to disable that if query volume is a concern.
- `--outlier auto` detects the highest key row for `--outlier-metric`; excluding
  views subtract additive metrics from aggregate datasets using exact
  per-outlier-key queries (or filter key-dimension datasets directly) and
  recompute derived ratios afterward.

**Identity config example (`--identity`):**

```json
{
  "sectionPattern": "\\b(NAA|NBB|NSA|NSB|NCC|V1A)\\b",
  "overrides": {
    "<key-hash-or-exact-name>": {
      "email": "alice@example.com",
      "section": "NAA",
      "tags": ["example"]
    }
  }
}
```

**Coding-agent classification config example (`--classification`):**

```json
{
  "codingAgents": [
    "pi",
    "OpenCode",
    "Codex",
    "Claude Code",
    "my-agent-*",
    "/^internal-agent-v\\d$/"
  ],
  "excludeApps": ["My Custom Script"],
  "caseSensitive": false
}
```

Apps are classified into `coding-agent`, `other`, and an explicit `unknown`
bucket. Defaults include common coding agents; matching supports exact names,
globs, and `/regex/` patterns.

**Example:**

```bash
openrouter-key-manager analytics collect \
  --workspace "Course Workspace" \
  --from 2026-09-01 --to 2026-12-16 \
  --out-dir analytics \
  --datasets keys,key-models,key-apps,app-models,models,apps,weekly,students,sections \
  --outlier auto \
  --cache-dir .analytics-cache
```

---

### `analytics report`

Collect analytics and generate a self-contained HTML report (or PDF) with KPI
cards, weekly/cumulative charts, model/app/category breakdowns, cache/cost
detail, outlier comparison, projections, distributions, and section rollups.

```bash
openrouter-key-manager analytics report --from <date> --to <date> [options]
```

**Options:**

- `--from <date>` / `--to <date>` - Required half-open UTC range
- `--outlier <selector>` - `auto` (default), `none`, or key hash/name/email
- `--outlier-metric <metric>` - Auto-outlier metric (default: `tokens_total`)
- `--anon` / `--redact` - Produce an anonymized aggregate report and verify that
  no key names, hashes, emails, or unmatched identifiers appear in the output
- `--exclude-outlier` - Use excluding-outlier totals for main report views
  (comparison cards/tables still show with/without outlier values when
  available)
- `--no-individual-rows` - Omit individual student/key tables
- `--theme <theme>` - `light`, `dark`, or `auto` (default: `light`; print CSS
  forces a light print-friendly layout)
- `--format <format>` - `html` or `pdf` (default: `html`)
- `-o, --output <file>` - Output file (default:
  `analytics-report-YYYY-MM-DD.html` or `.pdf`)
- `--projection-weeks <number>` - Projection horizon (default: 14)
- `--adoptions <list>` - Comma-separated adoption scenarios between 0 and 1
  (default derives observed full-week adoption plus `0.75,0.9,1`; partial weeks
  are excluded from projection bases)
- `--collection-dir <dir>` - Also write the raw collection datasets and
  manifest used for the report
- `-p, --pattern <pattern>`, `--exclude-disabled`, `--key-filter <mode>`,
  `--no-disambiguate-duplicate-keys`, `--identity <file>`,
  `--classification <file>`, `--concurrency <number>`, `--cache-dir <dir>`,
  `--refresh`, `--max-chunk-days <days>` - Same collection controls as above

The report uses UTC ranges, flags partial ISO weeks, shows an explicit
Unknown/unclassified app bucket, and can compare outlier-included vs
outlier-excluded totals. Anonymized mode omits individual rows and outlier
identifiers, keeps only aggregate totals/distributions/group rollups, and runs
a post-render verification guard that fails if any collected identifier or
email-like value is found.

PDF export uses a local headless Chromium/Chrome/Edge or `wkhtmltopdf`
executable. Set `CHROME_PATH` or `OPENROUTER_PDF_BROWSER` if it is not on
`PATH`, or use `--format html` for a self-contained printable HTML file.

**Examples:**

```bash
# Full HTML report with automatic outlier comparison
openrouter-key-manager analytics report \
  --workspace "Course Workspace" \
  --from 2026-09-01 --to 2026-12-16 \
  --output report.html

# Leadership-safe anonymized PDF, main views excluding the outlier
openrouter-key-manager analytics report \
  --workspace "Course Workspace" \
  --from 2026-09-01 --to 2026-12-16 \
  --outlier auto --exclude-outlier --anon \
  --theme light --format pdf \
  --output report-anon.pdf

# Save collection artifacts alongside the report
openrouter-key-manager analytics report \
  --from 2026-09-01 --to 2026-12-16 \
  --collection-dir analytics \
  --no-individual-rows \
  --output report-aggregate.html
```

---

### `report`

Generate a comprehensive HTML report with usage statistics.

```bash
openrouter-key-manager report [options]
```

**Options:**

- `-p, --pattern <pattern>` - Filter by glob pattern
- `--include-disabled` - Include disabled keys (default: false)
- `-o, --output <file>` - Output filename (default:
  `report-YYYY-MM-DD.html`)

**Examples:**

```bash
# Generate report for all active keys
openrouter-key-manager report

# Generate report for specific pattern
openrouter-key-manager report \
  --pattern "*CCP555*" \
  --output ccp555-report.html

# Include disabled keys
openrouter-key-manager report --include-disabled

# Report for specific date
openrouter-key-manager report --pattern "*2025-01-15*"
```

**Report Contents:**

The HTML report includes:

**Summary Statistics:**

- Total keys (active/disabled)
- Total budget limit
- Total usage
- Total remaining budget

**Detailed Table (sorted by usage):**

- Key name
- Hash (hover to see full, click to copy)
- Disabled status
- Budget limit
- Remaining budget (highlighted if < $1)
- Total usage
- Daily/weekly/monthly usage
- Creation date

The report is a self-contained HTML file that works in any browser.

> [!NOTE]
> This `report` command is a current-key usage snapshot. For date-range
> analytics with charts, token/cache/cost breakdowns, model/app views, outlier
> comparison, projections, anonymization, and PDF export, use
> [`analytics report`](#analytics-report).

---

## Key Naming Convention

Keys are automatically named using this format:

```
{email} {tag1} {tag2} ... {YYYY-MM-DD}
```

**Examples:**

- `alice@example.com CCP555 student 2025-01-15`
- `bob@example.com research AI-lab 2025-01-15`
- `carol@example.com 2025-01-15` (no tags)

**Tag Rules:**

- Tags cannot contain spaces (use hyphens or underscores)
- Tags are optional
- Tags make filtering easier

---

## Complete Workflow Example

### Semester Setup

**1. Prepare student list (students.csv):**

```csv
email,course,role,section
alice@example.com,CCP555,student,A
bob@example.com,CCP555,student,A
carol@example.com,CCP555,student,B
dave@example.com,CCP555,TA
```

**2. Create keys with $15 limit:**

```bash
openrouter-key-manager bulk-create \
  --limit 15 \
  --expires-in "4 months" \
  --output ccp555-winter2025.csv \
  students.csv
```

**3. Distribute keys to students:**

The CSV file contains three columns:

- `name`: Key identifier
- `key`: The actual API key (distribute this to users)
- `hash`: Management identifier (keep for yourself)

You can:

- Extract the `key` column and email to students
- Create individual files per student
- Import into your LMS
- Use a script to send personalized emails

**Example: Extract keys for distribution**

```bash
# Extract just email and key columns
cut -d',' -f1,2 ccp555-winter2025.csv | tail -n +2 > keys-to-distribute.csv
```

### During Semester

**4. Check usage weekly:**

```bash
# Quick status check (truncated display)
openrouter-key-manager list --pattern "*CCP555*"

# Detailed report
openrouter-key-manager report \
  --pattern "*CCP555*" \
  --output weekly-report.html
```

**5. Handle budget issues:**

```bash
# Increase limits for students running low
openrouter-key-manager set-limit \
  --pattern "*CCP555*student*" \
  --limit 25 -y

# Or increase specific student's limit
openrouter-key-manager set-limit \
  --pattern "alice@example.com*" \
  --limit 30 -y
```

**6. Handle security issues:**

```bash
# Disable a specific student's key temporarily
openrouter-key-manager disable --pattern "alice@example.com*" -y

# Rotate compromised key (generates new key)
openrouter-key-manager rotate --pattern "alice@example.com*" -y

# Re-enable after issue is resolved
openrouter-key-manager enable --pattern "alice@example.com*" -y
```

### End of Semester

**7. Clean up:**

```bash
# Delete all course keys using the original CSV
openrouter-key-manager bulk-delete ccp555-winter2025.csv -y

# Or delete by pattern
openrouter-key-manager delete --pattern "*CCP555*" -y
```

---

## Best Practices

1. **Secure storage** - The CSV files from `create`/`bulk-create`/`rotate` contain
   actual API keys. Store them securely and distribute keys through secure
   channels.

2. **Keep creation CSVs** - Save the CSV output for later management
   operations (the hash column is needed for disable/delete/rotate/set-limit).

3. **Use meaningful tags** - Choose tags that make filtering easy (course
   codes, roles, sections).

4. **Consistent naming** - Establish tag conventions (e.g.,
   `COURSE-ROLE-SECTION`).

5. **Regular monitoring** - Generate reports periodically to track usage and
   identify students running low on credits.

6. **Proactive limit adjustments** - Use `set-limit` to increase budgets before
   students run out, rather than waiting for complaints.

7. **Disable before delete** - Test impact by disabling keys before permanent
   deletion. Use `enable` to restore access if needed.

8. **Rotate for security** - Use `rotate` instead of `delete` + `create` when
   you want to maintain the same key names and limits.

9. **Pattern matching** - Use glob patterns to manage groups efficiently.

10. **File organization** - Use descriptive output filenames:
    - `ccp555-winter2025.csv`
    - `research-team-keys.csv`
    - `admin-staff-2025.csv`

11. **Backup** - Keep copies of CSV files in version control or secure storage
    (encrypted if they contain API keys).

12. **Key distribution** - Extract just the `key` column when distributing to
    users. Don't share the `hash` column publicly.

13. **Use `-y` for automation** - The `-y` flag (shorthand for `--confirm`)
    is useful in scripts to skip confirmation prompts.

14. **Mutual exclusivity** - Remember that `--pattern`, `--hash`, and `--all`
    cannot be used together. Choose the appropriate one for your use case.

15. **Rotation vs. Creation** - Use `rotate` when you want to keep the same
    key names (e.g., semester transitions). Use `create` when you want new
    names with updated dates.

16. **Truncated display** - Use the default `list` output for quick overviews
    (shows just emails). Use `--full` when you need complete names and hashes
    for management operations.

---

## License

BSD-2-Clause
