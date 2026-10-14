// Shared constants, readers and checks for the Cloudflare Workers delivery
// tooling (migration program P1). Node built-ins only: no network, no wrangler.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

export const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
export const WRANGLER_PIN_PATH = "infra/cloudflare/package.json";
export const REGISTRY_PATH = "infra/cloudflare/workers.json";
export const TRACKED_CONFIG_PATTERN = /(^|\/)wrangler[^/]*\.(json|jsonc|toml)$/;

const NAME_LIMIT = 100;
export const SHA_PATTERN = /^[0-9a-f]{40}$/;
export const VERSION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const ACCOUNT_ID_PATTERN = /^[0-9a-f]{32}$/;
const WORKER_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
// Preview only (P1): a Worker on the preview lane is named -preview, so the lane
// label alone cannot register a production Worker. admin-mcp is the one
// exception; its host is mcp-admin-preview.gogocash.co. Add a name here only in a
// reviewed change.
const PREVIEW_NAME_EXCEPTIONS = new Set(["gogocash-admin-mcp"]);
const CONFIG_PATH_PATTERN = /^(?:[a-z0-9._-]+\/)*wrangler[^/]*\.jsonc$/;
const NAME_LIST_ITEM_PATTERN = /^[A-Z][A-Z0-9_]*$/;
const EVIDENCE_PATH_PATTERN =
  /^docs\/migration\/ledger\/entries\/[a-z0-9][a-z0-9.-]*\.md$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const REGISTRY_TOP_KEYS = ["$comment", "schema", "workers"];
const WORKER_KEYS = [
  "name",
  "config",
  "lane",
  "secrets",
  "uploadVars",
  "routes",
  "knownGood",
];
const KNOWN_GOOD_KEYS = ["versionId", "sha", "recordedBy", "recordedOn", "evidence"];

export function readWranglerPin({ repoRoot = REPO_ROOT } = {}) {
  const pin = JSON.parse(
    readFileSync(join(repoRoot, WRANGLER_PIN_PATH), "utf8"),
  );
  return pin.devDependencies?.wrangler;
}

// JSONC as the repository reads it: full-line // comments and trailing commas
// are removed. Any other comment makes JSON.parse throw, so the parse fails
// closed.
export function parseWranglerJsonc(raw) {
  return JSON.parse(
    raw.replace(/^\s*\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1"),
  );
}

export function sanitize(value) {
  return String(value).replace(/[^\w.:@%-]/g, "").slice(0, 64);
}

function isString(value) {
  return typeof value === "string";
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNameList(value) {
  if (
    !Array.isArray(value) ||
    !value.every((name) => isString(name) && NAME_LIST_ITEM_PATTERN.test(name))
  ) {
    return false;
  }
  return (
    isDeepStrictEqual(value, [...value].sort()) &&
    new Set(value).size === value.length
  );
}

function isIsoDate(value) {
  if (!isString(value) || !ISO_DATE_PATTERN.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

function checkKnownGood(entry, at, seen, problems) {
  if (!isPlainObject(entry)) {
    problems.push(`${at} must be an object`);
    return;
  }
  for (const key of Object.keys(entry)) {
    if (!KNOWN_GOOD_KEYS.includes(key)) problems.push(`${at} has unknown key ${key}`);
  }
  for (const key of KNOWN_GOOD_KEYS) {
    if (!Object.hasOwn(entry, key)) problems.push(`${at} is missing ${key}`);
  }
  const has = (key) => Object.hasOwn(entry, key);
  if (
    has("versionId") &&
    !(isString(entry.versionId) && VERSION_ID_PATTERN.test(entry.versionId))
  ) {
    problems.push(`${at}.versionId must be a lowercase UUID`);
  }
  if (has("sha") && !(isString(entry.sha) && SHA_PATTERN.test(entry.sha))) {
    problems.push(`${at}.sha must be a 40-hex lowercase SHA`);
  }
  if (
    has("recordedBy") &&
    !(
      isString(entry.recordedBy) &&
      entry.recordedBy.length >= 1 &&
      entry.recordedBy.length <= 64
    )
  ) {
    problems.push(`${at}.recordedBy must be 1-64 characters`);
  }
  if (has("recordedOn") && !isIsoDate(entry.recordedOn)) {
    problems.push(`${at}.recordedOn must be a YYYY-MM-DD date`);
  }
  if (
    has("evidence") &&
    !(isString(entry.evidence) && EVIDENCE_PATH_PATTERN.test(entry.evidence))
  ) {
    problems.push(
      `${at}.evidence must be a docs/migration/ledger/entries/*.md path`,
    );
  }
  if (isString(entry.versionId)) {
    if (seen.versionIds.has(entry.versionId)) {
      problems.push(`duplicate known-good version ${entry.versionId}`);
    }
    seen.versionIds.add(entry.versionId);
  }
}

function checkWorker(worker, index, seen, problems) {
  const at = `workers[${index}]`;
  if (!isPlainObject(worker)) {
    problems.push(`${at} must be an object`);
    return;
  }
  for (const key of Object.keys(worker)) {
    if (!WORKER_KEYS.includes(key)) problems.push(`${at} has unknown key ${key}`);
  }
  for (const key of WORKER_KEYS) {
    if (!Object.hasOwn(worker, key)) problems.push(`${at} is missing ${key}`);
  }
  const has = (key) => Object.hasOwn(worker, key);
  if (
    has("name") &&
    !(isString(worker.name) && WORKER_NAME_PATTERN.test(worker.name))
  ) {
    problems.push(`${at}.name is not a Worker name`);
  }
  if (
    has("config") &&
    !(isString(worker.config) && CONFIG_PATH_PATTERN.test(worker.config))
  ) {
    problems.push(`${at}.config must be a wrangler*.jsonc path`);
  }
  if (has("lane") && worker.lane !== "preview") {
    problems.push(`${at}.lane must be preview`);
  }
  if (
    worker.lane === "preview" &&
    isString(worker.name) &&
    WORKER_NAME_PATTERN.test(worker.name) &&
    !worker.name.endsWith("-preview") &&
    !PREVIEW_NAME_EXCEPTIONS.has(worker.name)
  ) {
    problems.push(`${at}.name must end in -preview`);
  }
  if (has("secrets") && !isNameList(worker.secrets)) {
    problems.push(`${at}.secrets must be sorted, unique UPPER_SNAKE names`);
  }
  if (has("uploadVars") && !isNameList(worker.uploadVars)) {
    problems.push(`${at}.uploadVars must be sorted, unique UPPER_SNAKE names`);
  }
  if (has("routes") && !Array.isArray(worker.routes)) {
    problems.push(`${at}.routes must be an array`);
  }
  if (has("knownGood") && !Array.isArray(worker.knownGood)) {
    problems.push(`${at}.knownGood must be an array`);
  }
  if (has("name") && isString(worker.name)) {
    if (seen.names.has(worker.name)) {
      problems.push(`duplicate Worker name ${worker.name}`);
    }
    seen.names.add(worker.name);
  }
  if (has("config") && isString(worker.config)) {
    if (seen.configs.has(worker.config)) {
      problems.push(`duplicate config ${worker.config}`);
    }
    seen.configs.add(worker.config);
  }
  if (has("knownGood") && Array.isArray(worker.knownGood)) {
    worker.knownGood.forEach((entry, j) =>
      checkKnownGood(entry, `${at}.knownGood[${j}]`, seen, problems),
    );
  }
}

// Returns every problem in traversal order; an empty array means the
// registry is valid.
export function validateWorkerRegistry(registry) {
  if (!isPlainObject(registry)) return ["the registry must be a JSON object"];
  const problems = [];
  for (const key of Object.keys(registry)) {
    if (!REGISTRY_TOP_KEYS.includes(key)) {
      problems.push(`unknown top-level key ${key}`);
    }
  }
  if (!Object.hasOwn(registry, "schema")) {
    problems.push("the registry is missing schema");
  } else if (registry.schema !== 1) {
    problems.push("schema must be 1");
  }
  if (!Object.hasOwn(registry, "workers")) {
    problems.push("the registry is missing workers");
  } else if (!Array.isArray(registry.workers) || registry.workers.length === 0) {
    problems.push("workers must be a non-empty array");
  } else {
    const seen = { names: new Set(), configs: new Set(), versionIds: new Set() };
    registry.workers.forEach((worker, index) =>
      checkWorker(worker, index, seen, problems),
    );
  }
  return problems;
}

// Checks one Wrangler config against its registry entry. The rules run in a
// fixed order, and each returns its own message.
export function checkWorkerConfig(config, entry) {
  if (!isPlainObject(config)) return ["the config is not a JSON object"];
  const problems = [];
  if (config.name !== entry.name) {
    problems.push(
      `name is ${sanitize(config.name)}, but the registry says ${entry.name}`,
    );
  }
  if (config.workers_dev !== false) problems.push("workers_dev must be false");
  if (config.preview_urls !== false) {
    problems.push("preview_urls must be false");
  }
  if (config.env !== undefined) {
    problems.push("named environments (env) are not allowed");
  }
  if (config.route !== undefined) {
    problems.push("route (singular) is not allowed");
  }
  if (!isDeepStrictEqual(config.routes ?? [], entry.routes)) {
    problems.push(
      entry.routes.length === 0
        ? "no route may be declared"
        : "routes must equal the registry allowance",
    );
  }
  const names = [
    ...Object.keys(config.vars ?? {}),
    ...entry.secrets,
    ...entry.uploadVars,
  ];
  const counts = new Map();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  const duplicated = [...counts]
    .filter(([, count]) => count > 1)
    .map(([name]) => name)
    .sort();
  for (const name of duplicated) {
    problems.push(`${name} is declared more than once`);
  }
  if (counts.size > NAME_LIMIT) {
    problems.push(`${counts.size} names; the limit is ${NAME_LIMIT} per Worker`);
  }
  return problems;
}

// Reads and parses the registry without validating it. A read or parse error
// is rethrown with the registry path, so callers can refuse with it.
export function loadWorkerRegistry({ repoRoot = REPO_ROOT } = {}) {
  try {
    return JSON.parse(readFileSync(join(repoRoot, REGISTRY_PATH), "utf8"));
  } catch (error) {
    throw new Error(`${REGISTRY_PATH} is invalid: ${error.message}`);
  }
}

// The wrangler version installed under node_modules, or undefined.
export function installedWranglerVersion({ repoRoot = REPO_ROOT } = {}) {
  try {
    return JSON.parse(
      readFileSync(join(repoRoot, "node_modules/wrangler/package.json"), "utf8"),
    ).version;
  } catch {
    return undefined;
  }
}

// True when the module at moduleUrl is the script that Node was started with.
// Both paths are compared by realpath: Node resolves symlinks in
// import.meta.url by default but keeps them under --preserve-symlinks-main, so
// a raw comparison would skip the CLI block for a symlinked path.
export function isEntryPoint(moduleUrl, argvPath) {
  if (typeof argvPath !== "string" || argvPath === "") return false;
  try {
    return realpathSync(argvPath) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}

// A failed wrangler call keeps its subcommand, its exit status or timeout, and
// one redacted stderr line. Account ids in API paths become <account>. Stdout
// and the rest of stderr are never echoed.
function redactedFailure(args, error) {
  const failure = error ?? {};
  const exit = Number.isInteger(failure.status)
    ? ` (exit ${failure.status})`
    : failure.code === "ETIMEDOUT"
      ? " (timed out)"
      : "";
  const firstLine =
    String(failure.stderr ?? "")
      .split("\n")
      .find((line) => line.trim() !== "") ?? "";
  const detail = firstLine
    .replace(/[0-9a-f]{32}/gi, "<account>")
    .replace(/[^\x20-\x7e]/g, "")
    .trim()
    .slice(0, 160);
  const suffix = detail ? `: ${detail}` : "";
  return Object.assign(
    new Error(`wrangler ${args[0]} ${args[1]} failed${exit}${suffix}`),
    { status: failure.status },
  );
}

// Runs the pinned wrangler binary from an empty temporary directory, so no
// wrangler config or .env file is found there. Under node --test the real exec
// is refused unless a test injects execFile.
export function createWranglerRunner({
  accountId,
  repoRoot = REPO_ROOT,
  execFile,
  baseEnv = process.env,
}) {
  if (execFile === undefined && process.env.NODE_TEST_CONTEXT) {
    throw new Error(
      "refusing to run the real wrangler under node --test; inject execFile",
    );
  }
  const exec = execFile ?? execFileSync;
  return (args) => {
    const cwd = mkdtempSync(join(tmpdir(), "gogocash-wrangler-"));
    try {
      return exec(join(repoRoot, "node_modules/.bin/wrangler"), args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 120_000,
        maxBuffer: 16 * 1024 * 1024,
        env: {
          ...baseEnv,
          CLOUDFLARE_ACCOUNT_ID: accountId,
          WRANGLER_SEND_METRICS: "false",
        },
      });
    } catch (error) {
      throw redactedFailure(args, error);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  };
}
