// Static sweep for #3015 G6 step 2: every root script that opens its own Mongo
// connection announces a driver appName of its own, so the G0-b auth census
// (#3030) can tell its traffic from the API's and from every other script's.
//
// The rule, on the raw source of scripts/** (.mjs, .cjs, .js, .ts and the node
// heredocs inside .sh files; tests, fixtures and node_modules excluded): each
// `mongoose.connect(`, `mongoose.createConnection(`, `new MongoClient(`,
// `MongoClient.connect(`, `MongooseModule.forRoot(` or
// `MongooseModule.forRootAsync(` call carries, inside its own argument list,
// the literal `appName: "gogocash-script-<name>"`, where `<name>` is the file's
// basename without its extension, lowercased, with any character outside
// [a-z0-9-] turned into `-`. apps/api has the same rule as a Jest sweep
// (apps/api/src/common/script-mongo-app-name.sweep.spec.ts), where scripts
// call the scriptMongoAppNameOption helper; the CI job that runs this file is
// path-filtered on scripts/**, hence two guards.
//
// This file also checks the names across both trees: no two files announce
// the same name, and every name survives the census redaction rule
// (lib/safe-label.mjs) unchanged, so the census never prints it as
// "(redacted)". Nothing here connects to a database.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { safeLabel } from "../lib/safe-label.mjs";

const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const PREFIX = "gogocash-script-";
const ROOT_SOURCE = /\.(?:mjs|cjs|js|ts|sh)$/;
const API_SOURCE = /\.(?:ts|cjs|mjs|js)$/;
const TEST_FILE = /\.(?:spec|test|e2e-spec)\.[a-z]+$/;
const SKIPPED_DIRS = new Set(["node_modules", "dist", "test", "tests", "__tests__", "fixtures"]);

/**
 * Root scripts that announce a deliberate appName of their own: the migration
 * tools whose names the runbooks and the census already use. Each still has to
 * set `appName` and contain the listed names.
 */
const OWN_APP_NAMES = {
  "scripts/migration/capture-probes/harness.mjs": {
    reason: "the capture-probe harness sets capture-probes on every client; probes add capture-probes-* for their extra clients",
    names: ["capture-probes"],
  },
  "scripts/migration/d4p-workload.mjs": {
    reason: "the D4-P workload generator's CLIENT_OPTIONS name it; the first MongoClient only parses the URI and never connects",
    names: ["d4p-workload"],
  },
  "scripts/migration/g6-negative-probe.mjs": {
    reason: "the negative probe passes its APP_NAME into the connect options so its refused writes are attributable",
    names: ["g6-negative-probe"],
  },
};

const CONNECTION_CALL =
  /\bmongoose\s*\.\s*(?:connect|createConnection)\s*\(|\bnew\s+MongoClient\s*\(|\bMongoClient\s*\.\s*connect\s*\(|\bMongooseModule\s*\.\s*forRoot(?:Async)?\s*\(/g;
const APP_NAME_KEY = /\bappName\s*:/;
const APP_NAME_KEYS = /\bappName\s*:/g;

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The appName suffix a file must announce: its basename, made a safe token. */
function scriptNameFor(path) {
  return basename(path)
    .replace(/\.[^.]+$/, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-");
}

/** The text between a call's parentheses, skipping quoted strings. */
function argumentList(source, open) {
  let depth = 0;
  let quote = null;
  for (let index = open; index < source.length; index += 1) {
    const char = source[index];
    if (quote) {
      if (char === "\\") index += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"' || char === "`") quote = char;
    else if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, index);
    }
  }
  return source.slice(open + 1);
}

function connectionSites(source) {
  return [...source.matchAll(CONNECTION_CALL)].map((match) => ({
    line: source.slice(0, match.index).split("\n").length,
    args: argumentList(source, match.index + match[0].length - 1),
  }));
}

/** True when the argument list sets exactly one appName, `gogocash-script-<name>`. */
function namesScript(args, name) {
  const literal = new RegExp(`\\bappName\\s*:\\s*(['"\`])${escapeRegExp(PREFIX + name)}\\1`);
  return literal.test(args) && args.match(APP_NAME_KEYS)?.length === 1;
}

function listFiles(dir, accept) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (!SKIPPED_DIRS.has(entry)) out.push(...listFiles(full, accept));
      continue;
    }
    if (accept.test(entry) && !TEST_FILE.test(entry)) out.push(full);
  }
  return out;
}

function connectingFiles(dirs, accept) {
  const files = [];
  for (const dir of dirs) {
    for (const full of listFiles(join(REPO, dir), accept)) {
      const sites = connectionSites(readFileSync(full, "utf8"));
      if (sites.length > 0) files.push({ rel: relative(REPO, full), sites });
    }
  }
  return files;
}

const rootFiles = connectingFiles(["scripts"], ROOT_SOURCE);
// apps/api's own sweep owns its rule; here its files only feed the cross-tree
// name checks. Its pre-#3015 names are on that sweep's allowlist, and the
// API/worker connection in app.module.ts announces the service appName
// (#3089), not a script name; that sweep's service list checks it.
const API_NOT_SCRIPT_NAMED = new Set([
  "apps/api/scripts/audit-money-precision.ts",
  "apps/api/scripts/audit-referral-cap-overpayment.ts",
  "apps/api/scripts/export-mongo-index-baseline.ts",
  "apps/api/scripts/read-only-audit-cli.ts",
  "apps/api/src/app.module.ts",
]);
const apiScanned = connectingFiles(["apps/api/scripts", "apps/api/src"], API_SOURCE);
const apiFiles = apiScanned.filter(({ rel }) => !API_NOT_SCRIPT_NAMED.has(rel));
// apps/api scripts that boot AppModule name its connection by setting
// process.env.MONGO_APP_NAME = "gogocash-script-<name>" before loading
// app.module (the Jest sweep checks where and how). Some open no connection of
// their own, so they claim their name here too.
const MONGO_APP_NAME_ENV = /\bprocess\.env\.MONGO_APP_NAME\s*=\s*(['"`])gogocash-script-[a-z0-9-]+\1/;
const apiEnvNamed = ["apps/api/scripts", "apps/api/src"]
  .flatMap((dir) => listFiles(join(REPO, dir), API_SOURCE))
  .filter((full) => MONGO_APP_NAME_ENV.test(readFileSync(full, "utf8")))
  .map((full) => relative(REPO, full));

test("the matcher sees a call inside a node heredoc in a shell script", () => {
  const source = [
    "node <<'NODE'",
    "(async () => {",
    "  await mongoose.connect(process.env.MONGO_URI, {",
    "    autoIndex: false,",
    "    appName: 'gogocash-script-demo-qa',",
    "  });",
    "})();",
    "NODE",
  ].join("\n");
  const sites = connectionSites(source);
  assert.deepEqual(
    sites.map((site) => site.line),
    [3],
  );
  assert.equal(namesScript(sites[0].args, "demo-qa"), true);
});

test("the matcher sees MongooseModule.forRoot and forRootAsync calls, not prose naming them", () => {
  const [bare] = connectionSites("MongooseModule.forRoot(uri, { autoCreate: false, autoIndex: false })");
  assert.equal(namesScript(bare.args, "demo"), false);
  for (const source of [
    'MongooseModule.forRoot(uri, { autoIndex: false, appName: "gogocash-script-demo" })',
    'MongooseModule.forRootAsync({ useFactory: () => ({ uri, appName: "gogocash-script-demo" }) })',
  ]) {
    const [site] = connectionSites(source);
    assert.equal(namesScript(site.args, "demo"), true, source);
  }
  assert.deepEqual(connectionSites("// the app-level MongooseModule.forRoot leaves autoIndex on"), []);
});

test("the matcher refuses a missing, unprefixed, copied or overridden appName", () => {
  for (const source of [
    "new MongoClient(uri)",
    'new MongoClient(uri, { readPreference: "secondaryPreferred" })',
    'MongoClient.connect(uri, { appName: "demo" })',
    'new MongoClient(uri, { appName: "gogocash-script-other" })',
    'new MongoClient(uri, { appName: "gogocash-script-demo", appName: "x" })',
  ]) {
    const [site] = connectionSites(source);
    assert.equal(namesScript(site.args, "demo"), false, source);
  }
  assert.deepEqual(connectionSites("// calls mongoose.connect once, then MongoClient"), []);
});

test("the scan finds the root scripts that connect, so an empty scan cannot pass", () => {
  const rels = rootFiles.map(({ rel }) => rel);
  for (const expected of [
    "scripts/mongo-compare.mjs",
    "scripts/reconcile-affiliate-mint-reservations.cjs",
    "scripts/policy-category-integrity-qa.sh",
    "scripts/ops/tiktok-shop-1525-audit.mjs",
  ]) {
    assert.ok(rels.includes(expected), `${expected} was not scanned`);
  }
  assert.ok(apiFiles.length > 90, `only ${apiFiles.length} apps/api files scanned`);
  const apiRels = apiScanned.map(({ rel }) => rel);
  for (const expected of [
    "apps/api/src/quest-provisional-score/quest-provisional-score.operator-runtime.ts",
    "apps/api/src/app.module.ts",
  ]) {
    assert.ok(apiRels.includes(expected), `${expected} was not scanned`);
  }
  for (const rel of API_NOT_SCRIPT_NAMED) {
    assert.ok(apiRels.includes(rel), `${rel} no longer opens a connection`);
  }
  for (const expected of [
    "apps/api/scripts/reconcile-quest-task-events.ts",
    "apps/api/scripts/generate-legacy-reward-evidence.ts",
  ]) {
    assert.ok(apiEnvNamed.includes(expected), `${expected} no longer sets MONGO_APP_NAME`);
  }
});

test("every root connection site announces gogocash-script-<its file basename>", () => {
  const offenders = [];
  for (const { rel, sites } of rootFiles) {
    const name = scriptNameFor(rel);
    for (const site of sites) {
      const ok = OWN_APP_NAMES[rel] ? true : namesScript(site.args, name);
      if (!ok) offenders.push(`${rel}:${site.line}: set appName: "${PREFIX}${name}"`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("the own-appName allowlist names files that still set those names", () => {
  const scanned = new Set(rootFiles.map(({ rel }) => rel));
  for (const [rel, { names }] of Object.entries(OWN_APP_NAMES)) {
    assert.ok(scanned.has(rel), `${rel} no longer opens a connection`);
    const source = readFileSync(join(REPO, rel), "utf8");
    assert.match(source, APP_NAME_KEY, `${rel} no longer sets an appName`);
    for (const name of names) {
      assert.ok(source.includes(`"${name}"`), `${rel} no longer names ${name}`);
    }
  }
});

test("script appNames are unique across apps/api and scripts and survive the census redaction", () => {
  const owners = new Map();
  const claim = (name, rel) => owners.set(name, [...(owners.get(name) ?? []), rel]);
  const apiRels = new Set([...apiFiles.map(({ rel }) => rel), ...apiEnvNamed]);
  for (const rel of [...rootFiles.map((file) => file.rel), ...apiRels]) {
    if (OWN_APP_NAMES[rel]) OWN_APP_NAMES[rel].names.forEach((name) => claim(name, rel));
    else claim(`${PREFIX}${scriptNameFor(rel)}`, rel);
  }

  assert.deepEqual(
    [...owners].filter(([, rels]) => rels.length > 1),
    [],
  );
  for (const name of owners.keys()) {
    assert.match(name, /^[a-z0-9][a-z0-9-]*$/, name);
    assert.ok(Buffer.byteLength(name) <= 128, name);
    assert.equal(safeLabel(name), name, `the census would print ${name} as ${safeLabel(name)}`);
  }
  for (const service of ["gogocash-api", "gogocash-worker", "gogocash-api-local"]) {
    assert.equal(owners.has(service), false, service);
  }
});
