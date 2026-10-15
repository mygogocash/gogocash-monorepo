#!/usr/bin/env node
// Generates the P1 step 6 edge rules from docs/migration/inbound-manifest.json:
// the exact-path WAF skip expression for one zone rule, in two steps (preview
// host first, then both lanes), and the host and path list that Bot Fight Mode
// must never challenge. The output is a generated block in
// docs/migration/webhook-edge-rules.md. The generator writes that doc block and
// nothing else. It never calls Cloudflare, and nothing here applies a rule.
//
//   node scripts/migration/webhook-edge-rules.mjs            print the block
//   node scripts/migration/webhook-edge-rules.mjs --write    splice it into the doc
//   node scripts/migration/webhook-edge-rules.mjs --check    exit 1 when the doc is stale
//
// Only the routing fields feed the output: path, method, provider and auth.
// Classification, guards, raw_body, writes, strategy, preconditions and
// unverified can change without touching the block.
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCHEMA = "gogocash.inbound-manifest.v1";
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const PATH_PATTERN = /^\/[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*$/;
const HOST_PATTERN = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.gogocash\.co$/;
export const EXPRESSION_LIMIT = 4096;

/** Step 1 runs on the preview host alone; step 2 adds the production host. */
export const EDGE_STEPS = Object.freeze([
  Object.freeze({ step: "preview", hosts: Object.freeze(["api-preview.gogocash.co"]) }),
  Object.freeze({
    step: "both",
    hosts: Object.freeze(["api-preview.gogocash.co", "api.gogocash.co"]),
  }),
]);

const HEADINGS = Object.freeze({ preview: "Step 1: Preview", both: "Step 2: Both lanes" });
const BEGIN =
  "<!-- BEGIN GENERATED: webhook-edge-rules (node scripts/migration/webhook-edge-rules.mjs --write) -->";
const END = "<!-- END GENERATED: webhook-edge-rules -->";
const USAGE =
  "webhook-edge-rules: usage: node scripts/migration/webhook-edge-rules.mjs [--check | --write] [--manifest <path>] [--doc <path>]";
const DEFAULT_MANIFEST = fileURLToPath(
  new URL("../../docs/migration/inbound-manifest.json", import.meta.url),
);
const DEFAULT_DOC = fileURLToPath(new URL("../../docs/migration/webhook-edge-rules.md", import.meta.url));

/** A validation failure. The message is the code alone, so no manifest text is ever echoed. */
export class EdgeRuleError extends Error {
  constructor(code) {
    super(code);
    this.name = "EdgeRuleError";
    this.code = code;
  }
}

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const quote = (value) => `"${value}"`;
const cell = (value) => String(value).replace(/\|/g, "\\|");

function sortedRoutes(routes) {
  return [...routes].sort((a, b) => byCodeUnit(a.path, b.path) || byCodeUnit(a.method, b.method));
}

function validateRoutes(manifest) {
  if (manifest === null || typeof manifest !== "object" || manifest.schema !== SCHEMA) {
    throw new EdgeRuleError("SCHEMA");
  }
  if (!Array.isArray(manifest.routes) || manifest.routes.length === 0) {
    throw new EdgeRuleError("ROUTES");
  }
  const seen = new Set();
  for (const entry of manifest.routes) {
    if (entry === null || typeof entry !== "object") throw new EdgeRuleError("ROUTES");
    if (typeof entry.provider !== "string" || typeof entry.auth !== "string") {
      throw new EdgeRuleError("ROUTES");
    }
    if (!METHODS.includes(entry.method)) throw new EdgeRuleError("METHOD");
    if (typeof entry.path !== "string" || !PATH_PATTERN.test(entry.path)) {
      throw new EdgeRuleError("PATH");
    }
    const key = `${entry.method} ${entry.path}`;
    if (entry.key !== key) throw new EdgeRuleError("KEY");
    if (seen.has(key)) throw new EdgeRuleError("DUPLICATE");
    seen.add(key);
  }
}

function validateSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) throw new EdgeRuleError("STEPS");
  let previous = null;
  for (const step of steps) {
    if (step === null || typeof step !== "object" || !Object.hasOwn(HEADINGS, step.step)) {
      throw new EdgeRuleError("STEPS");
    }
    if (!Array.isArray(step.hosts) || step.hosts.length === 0) throw new EdgeRuleError("STEPS");
    for (const host of step.hosts) {
      if (typeof host !== "string" || !HOST_PATTERN.test(host)) throw new EdgeRuleError("HOST");
    }
    if (new Set(step.hosts).size !== step.hosts.length) throw new EdgeRuleError("HOST");
    if (previous !== null && !previous.every((host) => step.hosts.includes(host))) {
      throw new EdgeRuleError("STEPS");
    }
    previous = step.hosts;
  }
}

/**
 * The routing projection the block's source hash covers: path, method,
 * provider and auth per route, sorted by path then method.
 */
export function routingProjection(manifest) {
  const routes = sortedRoutes(manifest.routes).map((entry) => [
    entry.path,
    entry.method,
    entry.provider,
    entry.auth,
  ]);
  return JSON.stringify({ v: 1, routes });
}

/**
 * Validates the manifest and builds the rules: one expression per step, and
 * one table row per step and route. The expression is exact-match only: one
 * path clause per distinct path, with its methods, inside the host set.
 */
export function buildEdgeRules(manifest, steps = EDGE_STEPS) {
  validateRoutes(manifest);
  validateSteps(steps);
  const routes = sortedRoutes(manifest.routes);
  const paths = [...new Set(routes.map((entry) => entry.path))].sort(byCodeUnit);
  const clauses = paths.map((path) => {
    const methods = routes
      .filter((entry) => entry.path === path)
      .map((entry) => entry.method)
      .sort(byCodeUnit);
    return `(http.request.uri.path eq ${quote(path)} and http.request.method in {${methods.map(quote).join(" ")}})`;
  });
  const builtSteps = steps.map((step) => {
    const expression = `(http.host in {${step.hosts.map(quote).join(" ")}} and (${clauses.join(" or ")}))`;
    if (expression.length > EXPRESSION_LIMIT) throw new EdgeRuleError("TOO_LONG");
    return {
      step: step.step,
      heading: HEADINGS[step.step],
      hosts: [...step.hosts],
      expression,
      length: expression.length,
      sha256: sha256(expression),
    };
  });
  const rows = builtSteps.flatMap((step) =>
    routes.map((entry) => [
      step.step,
      step.hosts.join(", "),
      entry.method,
      entry.path,
      entry.provider,
      entry.auth,
    ]),
  );
  return {
    sourceSha256: sha256(routingProjection(manifest)),
    routeCount: routes.length,
    pathCount: paths.length,
    steps: builtSteps,
    rows,
  };
}

/** The generated block's text, ending in one newline. */
export function renderBlock(rules) {
  const lines = [
    `inbound-manifest.json routing projection sha256 ${rules.sourceSha256}: ${rules.routeCount} routes on ${rules.pathCount} paths`,
    "",
  ];
  for (const step of rules.steps) {
    lines.push(
      `### ${step.heading}`,
      "",
      `Hosts: ${step.hosts.map((host) => `\`${host}\``).join(", ")}.`,
      "",
      `Expression: ${step.length} characters, sha256 \`${step.sha256}\`.`,
      "",
      "```text",
      step.expression,
      "```",
      "",
    );
  }
  lines.push(
    "### Hosts and paths Bot Fight Mode must never challenge",
    "",
    "| Lane | Host | Method | Path | Provider | Auth |",
    "| --- | --- | --- | --- | --- | --- |",
  );
  for (const row of rules.rows) lines.push(`| ${row.map(cell).join(" | ")} |`);
  lines.push("");
  return lines.join("\n");
}

/** Positions of a marker that sits alone on its own line. */
function markerLines(doc, marker) {
  const found = [];
  let from = 0;
  for (;;) {
    const at = doc.indexOf(marker, from);
    if (at < 0) return found;
    const lineStart = at === 0 || doc[at - 1] === "\n";
    const after = at + marker.length;
    const lineEnd = after === doc.length || doc[after] === "\n";
    if (lineStart && lineEnd) found.push(at);
    from = after;
  }
}

/** The span between the BEGIN line's newline and the END line's start. */
function blockSpan(doc) {
  const begins = markerLines(doc, BEGIN);
  const ends = markerLines(doc, END);
  if (begins.length !== 1 || ends.length !== 1) throw new EdgeRuleError("MARKERS");
  const afterBegin = begins[0] + BEGIN.length;
  if (doc[afterBegin] !== "\n") throw new EdgeRuleError("MARKERS");
  const start = afterBegin + 1;
  if (ends[0] < start) throw new EdgeRuleError("MARKERS");
  return { start, end: ends[0] };
}

/** The block currently in a doc, as the drift check compares it. */
export function extractBlock(doc) {
  const { start, end } = blockSpan(doc);
  return doc.slice(start, end);
}

/** The doc with its block replaced. Markers stay; everything else is untouched. */
export function spliceBlock(doc, block) {
  const { start, end } = blockSpan(doc);
  return doc.slice(0, start) + block + doc.slice(end);
}

function parseArgs(argv) {
  const options = {
    write: false,
    check: false,
    manifest: DEFAULT_MANIFEST,
    doc: DEFAULT_DOC,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--write") options.write = true;
    else if (arg === "--check") options.check = true;
    else if (arg === "--manifest" || arg === "--doc") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error("usage");
      options[arg.slice(2)] = resolve(value);
      index += 1;
    } else throw new Error("usage");
  }
  if (options.write && options.check) throw new Error("usage");
  return options;
}

export function main(argv, io) {
  let options;
  try {
    options = parseArgs(argv);
  } catch {
    io.err(USAGE);
    return 2;
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(options.manifest, "utf8"));
  } catch {
    io.err("webhook-edge-rules: manifest unreadable or not JSON");
    return 2;
  }
  let rules;
  try {
    rules = buildEdgeRules(manifest, EDGE_STEPS);
  } catch (error) {
    if (error instanceof EdgeRuleError) {
      io.err(`webhook-edge-rules: manifest rejected (${error.code})`);
      return 2;
    }
    throw error;
  }
  const block = renderBlock(rules);
  if (!options.write && !options.check) {
    for (const line of block.replace(/\n$/, "").split("\n")) io.out(line);
    return 0;
  }
  let doc;
  try {
    doc = readFileSync(options.doc, "utf8");
  } catch {
    io.err("webhook-edge-rules: doc unreadable");
    return 2;
  }
  let next;
  try {
    next = spliceBlock(doc, block);
  } catch {
    io.err("webhook-edge-rules: doc markers missing or malformed (MARKERS)");
    return 2;
  }
  if (options.write) {
    if (next !== doc) writeFileSync(options.doc, next);
    io.out("webhook-edge-rules: doc block written");
    return 0;
  }
  if (next !== doc) {
    io.err(
      "webhook-edge-rules: doc block is stale; run node scripts/migration/webhook-edge-rules.mjs --write",
    );
    return 1;
  }
  io.out("webhook-edge-rules: doc block current");
  return 0;
}

/**
 * True when this file is the launched script. Both paths are resolved through
 * symlinks, so a launch through a linked path (macOS /tmp, a linked checkout)
 * still runs the CLI. A path that cannot be resolved is not the entry.
 */
function isLaunchedDirectly() {
  if (process.argv[1] === undefined) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isLaunchedDirectly()) {
  process.exitCode = main(process.argv.slice(2), {
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  });
}
