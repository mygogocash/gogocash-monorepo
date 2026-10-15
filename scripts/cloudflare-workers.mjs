// Shared constants, readers and checks for the Cloudflare Workers delivery
// tooling (migration program P1). Node built-ins only: no network, no wrangler.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

export const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
export const WRANGLER_PIN_PATH = "infra/cloudflare/package.json";
export const REGISTRY_PATH = "infra/cloudflare/workers.json";
export const TRACKED_CONFIG_PATTERN = /(^|\/)wrangler[^/]*\.(json|jsonc|toml)$/;
export const HYPERDRIVE_SQL_ROOTS_PATH = "packages/workers-kernel/test/hyperdrive-sql-roots.json";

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
  "telemetry",
  "knownGood",
];
const KNOWN_GOOD_KEYS = ["versionId", "sha", "recordedBy", "recordedOn", "evidence"];
// A Worker's telemetry policy (approved program P1 item 7, §3, §10). Each key is
// required: see checkTelemetry below.
const TELEMETRY_KEYS = ["secretUrls", "observability", "logpush", "tailConsumers"];
// The policy for a Worker that sees secret URLs and keeps every log and trace in
// Cloudflare: nothing on, no Logpush, no tail consumer.
const TELEMETRY_OFF = {
  secretUrls: true,
  observability: { enabled: false },
  logpush: false,
  tailConsumers: [],
};
// The fields that wrangler 4.146.0 accepts under observability (its
// config-schema.json). "bool", "rate" (0 to 1) and "names" (a list of strings)
// are leaves; a nested object is a group. A field that a later wrangler adds is
// refused until this map is reviewed.
const OBSERVABILITY_FIELDS = {
  enabled: "bool",
  head_sampling_rate: "rate",
  redact_query_string: "bool",
  issues: { enabled: "bool" },
  logs: {
    enabled: "bool",
    head_sampling_rate: "rate",
    invocation_logs: "bool",
    persist: "bool",
    destinations: "names",
  },
  traces: {
    enabled: "bool",
    head_sampling_rate: "rate",
    persist: "bool",
    destinations: "names",
  },
};
// approved program §3: gogocash-ingress keeps logs and traces off, with no
// Logpush and no tail consumer.
const INGRESS_NAME_PATTERN = /^gogocash-ingress(?:-|$)/;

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

// Tail consumers are sorted, unique Worker names, and never the Worker itself.
function tailConsumersOk(names, ownName) {
  return (
    Array.isArray(names) &&
    names.every(
      (name) => isString(name) && WORKER_NAME_PATTERN.test(name) && name !== ownName,
    ) &&
    isDeepStrictEqual(names, [...names].sort()) &&
    new Set(names).size === names.length
  );
}

// Walks a value against a field map. A problem names its path. Missing fields
// are not reported here; the caller decides which ones are required.
function checkFieldMap(value, fields, at, problems) {
  if (!isPlainObject(value)) {
    problems.push(`${at} must be an object`);
    return;
  }
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(fields, key)) problems.push(`${at} has unknown key ${key}`);
  }
  for (const [key, kind] of Object.entries(fields)) {
    if (!Object.hasOwn(value, key)) continue;
    const field = value[key];
    const where = `${at}.${key}`;
    if (isPlainObject(kind)) {
      checkFieldMap(field, kind, where, problems);
    } else if (kind === "bool" && typeof field !== "boolean") {
      problems.push(`${where} must be a boolean`);
    } else if (
      kind === "rate" &&
      !(typeof field === "number" && field >= 0 && field <= 1)
    ) {
      problems.push(`${where} must be a number from 0 to 1`);
    } else if (
      kind === "names" &&
      !(Array.isArray(field) && field.every(isString))
    ) {
      problems.push(`${where} must be a list of names`);
    }
  }
}

function checkObservability(value, t, problems) {
  const at = `${t}.observability`;
  checkFieldMap(value, OBSERVABILITY_FIELDS, at, problems);
  if (isPlainObject(value) && !Object.hasOwn(value, "enabled")) {
    problems.push(`${at}.enabled must be a boolean`);
  }
}

// Checks one Worker's telemetry policy. The shape is checked first. The hard
// rules (H1-H4) run only when the shape is clean, so each problem is reported
// once. Messages name the policy path, `workers[i].telemetry`.
function checkTelemetry(worker, at, problems) {
  const t = `${at}.telemetry`;
  const policy = worker.telemetry;
  if (!isPlainObject(policy)) {
    problems.push(`${t} must be an object`);
    return;
  }
  const shapeStart = problems.length;
  for (const key of Object.keys(policy)) {
    if (!TELEMETRY_KEYS.includes(key)) problems.push(`${t} has unknown key ${key}`);
  }
  for (const key of TELEMETRY_KEYS) {
    if (!Object.hasOwn(policy, key)) problems.push(`${t} is missing ${key}`);
  }
  if (Object.hasOwn(policy, "secretUrls") && typeof policy.secretUrls !== "boolean") {
    problems.push(`${t}.secretUrls must be a boolean`);
  }
  if (Object.hasOwn(policy, "logpush") && typeof policy.logpush !== "boolean") {
    problems.push(`${t}.logpush must be a boolean`);
  }
  if (
    Object.hasOwn(policy, "tailConsumers") &&
    !tailConsumersOk(policy.tailConsumers, worker.name)
  ) {
    problems.push(
      `${t}.tailConsumers must be sorted, unique Worker names other than its own`,
    );
  }
  if (Object.hasOwn(policy, "observability")) {
    checkObservability(policy.observability, t, problems);
  }
  if (problems.length > shapeStart) return;

  const observability = policy.observability;
  const logs = observability.logs;
  const traces = observability.traces;
  // H1: logs and traces stay in Cloudflare (approved program P1 item 7, PDPA).
  if (
    (logs?.destinations ?? []).length > 0 ||
    (traces?.destinations ?? []).length > 0
  ) {
    problems.push(`${t}: logs and traces stay in Cloudflare (destinations must be empty)`);
  }
  // H2: traces are off for a Worker that sees secret URLs. An explicit
  // traces.enabled false is required, because top-level enabled does not
  // decide traces on its own.
  if (
    policy.secretUrls &&
    (traces?.enabled === true ||
      (observability.enabled === true && traces?.enabled !== false))
  ) {
    problems.push(`${t}: traces must be off on a Worker that sees secret URLs`);
  }
  // H3: invocation logs are off for a Worker that sees secret URLs.
  if (
    policy.secretUrls &&
    (observability.enabled === true || logs?.enabled === true) &&
    logs?.invocation_logs !== false
  ) {
    problems.push(`${t}: invocation logs must be off on a Worker that sees secret URLs`);
  }
  // H4: gogocash-ingress keeps logs and traces off, with nothing else declared.
  if (
    isString(worker.name) &&
    INGRESS_NAME_PATTERN.test(worker.name) &&
    !isDeepStrictEqual(policy, TELEMETRY_OFF)
  ) {
    problems.push(`${t}: gogocash-ingress keeps logs and traces off (approved program §3)`);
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
  if (has("telemetry")) checkTelemetry(worker, at, problems);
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
    // A tail Worker receives every request's URL and headers, so each named tail
    // consumer must be a registered Worker with its own policy.
    const registered = new Set(
      registry.workers
        .map((worker) => (isPlainObject(worker) ? worker.name : undefined))
        .filter(isString),
    );
    registry.workers.forEach((worker, index) => {
      if (!isPlainObject(worker) || !isPlainObject(worker.telemetry)) return;
      const names = worker.telemetry.tailConsumers;
      if (!tailConsumersOk(names, worker.name)) return;
      for (const name of names) {
        if (!registered.has(name)) {
          problems.push(
            `workers[${index}].telemetry.tailConsumers names ${name}, which is not a registered Worker`,
          );
        }
      }
    });
  }
  return problems;
}

// A config's tail_consumers match the registry when every entry is exactly
// {service: string} and the services, sorted, equal the registry's names.
function tailConsumersMatch(value, names) {
  if (!Array.isArray(value) || !Array.isArray(names)) return false;
  if (
    !value.every(
      (item) =>
        isPlainObject(item) && Object.keys(item).length === 1 && isString(item.service),
    )
  ) {
    return false;
  }
  return isDeepStrictEqual(
    value.map((item) => item.service).sort(),
    [...names].sort(),
  );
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
  // Telemetry (approved program P1 item 7, §10): each setting must be declared
  // in the config and equal the registry's policy. Declaring it is what makes a
  // deploy that loads the config apply it (preview runbook §2).
  if (!isPlainObject(entry.telemetry)) {
    problems.push("the registry entry has no telemetry policy");
    return problems;
  }
  const policy = entry.telemetry;
  if (config.observability === undefined) {
    problems.push("observability must be set explicitly");
  } else if (!isDeepStrictEqual(config.observability, policy.observability)) {
    problems.push("observability must equal the registry's telemetry.observability");
  }
  if (config.logpush === undefined) {
    problems.push("logpush must be set explicitly");
  } else if (config.logpush !== policy.logpush) {
    problems.push("logpush must equal the registry's telemetry.logpush");
  }
  if (config.tail_consumers === undefined) {
    problems.push("tail_consumers must be set explicitly");
  } else if (!tailConsumersMatch(config.tail_consumers, policy.tailConsumers)) {
    problems.push("tail_consumers must equal the registry's telemetry.tailConsumers");
  }
  // Streaming tail consumers are not declarable: wrangler never sends them with
  // an upload, so they would bypass the reviewed path (design F5).
  if (config.streaming_tail_consumers === undefined) {
    problems.push("streaming_tail_consumers must be set explicitly");
  } else if (!isDeepStrictEqual(config.streaming_tail_consumers, [])) {
    problems.push("streaming_tail_consumers are not allowed");
  }
  if (config.logfwdr !== undefined && !isDeepStrictEqual(config.logfwdr, { bindings: [] })) {
    problems.push("logfwdr bindings are not allowed");
  }
  if (config.previews !== undefined) {
    problems.push("previews (Worker Previews) are not allowed");
  }
  // unsafe.metadata is copied over the upload metadata, so it could set
  // telemetry past every setting above.
  if (config.unsafe?.metadata !== undefined) {
    problems.push("unsafe.metadata is not allowed");
  }
  return problems;
}

// A Worker that binds Hyperdrive sends its SQL through the Hyperdrive lint (program §4, A1.9),
// which reads only the modules under the lint roots. Its main must sit under one of them.
export function hyperdriveRootProblems(config, configPath, roots) {
  if (!Array.isArray(config.hyperdrive) || config.hyperdrive.length === 0) return [];
  const main = posix.normalize(posix.join(posix.dirname(configPath), config.main ?? ""));
  if (roots.some((root) => main.startsWith(`${root}/`))) return [];
  return [
    `${configPath} binds Hyperdrive, but its main ${main} is outside the SQL lint roots in ${HYPERDRIVE_SQL_ROOTS_PATH}`,
  ];
}

// Service bindings (owner routing, migration P2): a Worker may call another Worker only through
// a registered Worker on its own lane, under a unique SCREAMING_SNAKE binding name, and an
// entrypoint, when one is named, is PascalCase. Each binding reports at most one problem.
const SERVICE_BINDING_NAME = /^[A-Z][A-Z0-9_]*$/;
const ENTRYPOINT_NAME = /^[A-Z][A-Za-z0-9]*$/;
const SERVICE_BINDING_KEYS = ["binding", "service", "entrypoint"];

// The owner Workers and the gateway's AdminUpstream (owner routing, design §2.5; the gateway README,
// "Owner routing"). Each owner is reached only through its lane's gateway, on the entrypoint the gateway
// calls (OWNER_BINDINGS in infra/cloudflare/gateway/routing.mjs). AdminUpstream forwards with an IP its caller
// chooses, so only the lane's admin Worker may bind it: any other caller would skip the gateway's brakes and
// force_nest. Names are lane-less, and the lane is appended. The gateway's default fetch is the public route
// that admin-mcp calls (G10), so it has no caller rule here.
const ADMIN_UPSTREAM = "AdminUpstream";
export const OWNER_ENTRYPOINTS = Object.freeze({
  "gogocash-customer-api": null,
  "gogocash-admin-api": ADMIN_UPSTREAM,
});
const GATEWAY_NAME = "gogocash-gateway";
const ADMIN_NAME = "gogocash-admin";

/**
 * The problem with a binding that reaches an owner or the gateway's AdminUpstream, or null. An owner is bound
 * only on its reviewed entrypoint and only by its lane's gateway; the gateway's AdminUpstream only by the
 * lane's admin Worker.
 */
function reviewedBindingProblem(binding, entry) {
  const entrypoint = binding.entrypoint ?? null;
  for (const [owner, reviewed] of Object.entries(OWNER_ENTRYPOINTS)) {
    if (binding.service !== `${owner}-${entry.lane}`) continue;
    if (entrypoint !== reviewed) {
      return `${binding.binding} must bind ${binding.service} through ${reviewed ?? "its default entrypoint"}`;
    }
    const gateway = `${GATEWAY_NAME}-${entry.lane}`;
    return entry.name === gateway ? null : `${binding.binding} binds ${binding.service}, which only ${gateway} may bind`;
  }
  if (binding.service === `${GATEWAY_NAME}-${entry.lane}` && entrypoint === ADMIN_UPSTREAM) {
    const admin = `${ADMIN_NAME}-${entry.lane}`;
    return entry.name === admin
      ? null
      : `${binding.binding} binds ${binding.service} through AdminUpstream, which only ${admin} may bind`;
  }
  return null;
}

export function serviceBindingProblems(config, entry, registry) {
  if (config.services === undefined) return [];
  if (!Array.isArray(config.services)) return ["services must be an array"];
  const lanes = new Map(
    (Array.isArray(registry.workers) ? registry.workers : [])
      .filter(isPlainObject)
      .map((worker) => [worker.name, worker.lane]),
  );
  const problems = [];
  const bound = new Set();
  config.services.forEach((binding, index) => {
    const at = `services[${index}]`;
    const shaped =
      isPlainObject(binding) &&
      Object.keys(binding).every((key) => SERVICE_BINDING_KEYS.includes(key)) &&
      isString(binding.binding) &&
      isString(binding.service) &&
      (binding.entrypoint === undefined || isString(binding.entrypoint));
    if (!shaped) {
      problems.push(`${at} must be {binding, service, entrypoint?}`);
      return;
    }
    if (!SERVICE_BINDING_NAME.test(binding.binding)) {
      problems.push(`${at}: ${sanitize(binding.binding)} is not a SCREAMING_SNAKE binding name`);
    } else if (bound.has(binding.binding)) {
      problems.push(`${at}: ${binding.binding} is bound twice`);
    } else if (binding.service === entry.name) {
      problems.push(`${at}: ${binding.binding} binds the Worker itself`);
    } else if (!lanes.has(binding.service)) {
      problems.push(`${at}: ${binding.binding} binds ${sanitize(binding.service)}, which is not a registered Worker`);
    } else if (lanes.get(binding.service) !== entry.lane) {
      problems.push(`${at}: ${binding.binding} binds ${sanitize(binding.service)}, which is on another lane`);
    } else if (binding.entrypoint !== undefined && !ENTRYPOINT_NAME.test(binding.entrypoint)) {
      problems.push(`${at}: entrypoint ${sanitize(binding.entrypoint)} is not PascalCase`);
    } else {
      const reviewed = reviewedBindingProblem(binding, entry);
      if (reviewed !== null) problems.push(`${at}: ${reviewed}`);
    }
    bound.add(binding.binding);
  });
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
