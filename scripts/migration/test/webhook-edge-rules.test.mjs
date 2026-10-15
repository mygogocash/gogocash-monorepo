// Tests for scripts/migration/webhook-edge-rules.mjs (P1 step 6, design E1-E12).
// Runners are none: the generator is pure except for the CLI's file reads and
// writes, which these tests point at temp files.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import * as edge from "../webhook-edge-rules.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..", "..");
const MANIFEST_PATH = join(ROOT, "docs", "migration", "inbound-manifest.json");
const DOC_PATH = join(ROOT, "docs", "migration", "webhook-edge-rules.md");
const SOURCE_PATH = join(ROOT, "scripts", "migration", "webhook-edge-rules.mjs");
const PREVIEW = "api-preview.gogocash.co";
const PRODUCTION = "api.gogocash.co";
const BEGIN =
  "<!-- BEGIN GENERATED: webhook-edge-rules (node scripts/migration/webhook-edge-rules.mjs --write) -->";
const END = "<!-- END GENERATED: webhook-edge-rules -->";

const COMMITTED = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));

function route(method, path, extra = {}) {
  return {
    key: `${method} ${path}`,
    method,
    path,
    classification: "internal",
    guards: ["Guard"],
    raw_body: false,
    provider: "provider",
    auth: "auth",
    writes: [],
    strategy: "edge-hold",
    preconditions: [],
    unverified: [],
    ...extra,
  };
}

function manifest(routes) {
  return { schema: "gogocash.inbound-manifest.v1", routes };
}

function captured() {
  const out = [];
  const err = [];
  return {
    io: { out: (line) => out.push(line), err: (line) => err.push(line) },
    stdout: () => out.join("\n"),
    stderr: () => err.join("\n"),
  };
}

/** The error code a build throws, or null; any other exception is rethrown. */
function codeOf(run) {
  try {
    run();
  } catch (error) {
    if (error instanceof edge.EdgeRuleError) return error.code;
    throw error;
  }
  return null;
}

test("E1 drift: the committed doc block equals the block rendered from the committed manifest", () => {
  const doc = readFileSync(DOC_PATH, "utf8");
  const rules = edge.buildEdgeRules(COMMITTED, edge.EDGE_STEPS);
  assert.equal(edge.extractBlock(doc), edge.renderBlock(rules));
});

test("E2 coverage: each route is one table row per step, and each step has one clause per distinct path", () => {
  const rules = edge.buildEdgeRules(COMMITTED, edge.EDGE_STEPS);
  const block = edge.renderBlock(rules);
  const paths = new Set(COMMITTED.routes.map((entry) => entry.path));
  for (const step of rules.steps) {
    const clauses = step.expression.match(/\(http\.request\.uri\.path eq "/g) ?? [];
    assert.equal(clauses.length, paths.size, `clauses in ${step.step}`);
    for (const entry of COMMITTED.routes) {
      const clause = new RegExp(
        `\\(http\\.request\\.uri\\.path eq "${entry.path}" and http\\.request\\.method in \\{[^}]*"${entry.method}"[^}]*\\}\\)`,
      );
      assert.match(step.expression, clause, `${entry.key} clause in ${step.step}`);
      const row = `| ${step.step} | ${step.hosts.join(", ")} | ${entry.method} | ${entry.path} |`;
      assert.equal(block.split("\n").filter((line) => line.startsWith(row)).length, 1, `${entry.key} row in ${step.step}`);
    }
  }
});

test("E3 exact match only: no contains, matches, wildcard, regex or lower() in any expression", () => {
  for (const step of edge.buildEdgeRules(COMMITTED).steps) {
    for (const token of ["contains", "matches", "starts_with", "ends_with", "wildcard", "~", "*", "lower(", "raw.", "len("]) {
      assert.ok(!step.expression.includes(token), `token ${token} in ${step.step}`);
    }
  }
});

test("E4 hosts: step 1 names the preview host only, and step 2 is the union of both lanes", () => {
  const [one, two] = edge.buildEdgeRules(COMMITTED).steps;
  assert.deepEqual(one.hosts, [PREVIEW]);
  assert.ok(!one.expression.includes(PRODUCTION), "step 1 never names the production host");
  assert.deepEqual(two.hosts, [PREVIEW, PRODUCTION]);
});

test("E5 determinism: shuffled routes give byte-identical output", () => {
  const shuffled = manifest([...COMMITTED.routes].reverse());
  assert.equal(
    edge.renderBlock(edge.buildEdgeRules(shuffled)),
    edge.renderBlock(edge.buildEdgeRules(COMMITTED)),
  );
});

test("E6 negatives: each validation code is raised for its fixture", () => {
  for (const path of ["/a/", "/a//b", "/a/*", '/a"b', "/A", "/a/../b", "/a?b", "a"]) {
    assert.equal(codeOf(() => edge.buildEdgeRules(manifest([route("GET", path)]))), "PATH", path);
  }
  for (const method of ["get", "TRACE"]) {
    assert.equal(codeOf(() => edge.buildEdgeRules(manifest([route(method, "/a")]))), "METHOD", method);
  }
  assert.equal(codeOf(() => edge.buildEdgeRules(manifest([{ ...route("GET", "/a"), key: "GET /b" }]))), "KEY");
  assert.equal(codeOf(() => edge.buildEdgeRules(manifest([route("GET", "/a"), route("GET", "/a")]))), "DUPLICATE");
  assert.equal(codeOf(() => edge.buildEdgeRules({ schema: "other", routes: [route("GET", "/a")] })), "SCHEMA");
  assert.equal(codeOf(() => edge.buildEdgeRules(manifest([]))), "ROUTES");
  assert.equal(codeOf(() => edge.buildEdgeRules({ schema: "gogocash.inbound-manifest.v1", routes: "nope" })), "ROUTES");
  for (const host of ["API.gogocash.co", "api.example.com", 'a"b.gogocash.co']) {
    const steps = [{ step: "preview", hosts: [host] }];
    assert.equal(codeOf(() => edge.buildEdgeRules(manifest([route("GET", "/a")]), steps)), "HOST", host);
  }
  assert.equal(
    codeOf(() => edge.buildEdgeRules(manifest([route("GET", "/a")]), [{ step: "preview", hosts: [] }])),
    "STEPS",
  );
  assert.equal(
    codeOf(() =>
      edge.buildEdgeRules(manifest([route("GET", "/a")]), [
        { step: "preview", hosts: [PREVIEW] },
        { step: "both", hosts: [PRODUCTION] },
      ]),
    ),
    "STEPS",
  );
  const tooMany = manifest(Array.from({ length: 400 }, (_, index) => route("GET", `/r${index}`)));
  assert.equal(codeOf(() => edge.buildEdgeRules(tooMany)), "TOO_LONG");
});

test("E6 limit: the largest route count whose expressions fit EXPRESSION_LIMIT builds, and one more route is TOO_LONG", () => {
  const routesOf = (count) => manifest(Array.from({ length: count }, (_, index) => route("GET", `/r${index}`)));
  const fits = (count) => codeOf(() => edge.buildEdgeRules(routesOf(count))) === null;
  let low = 1;
  let high = 400;
  assert.ok(fits(low), "one route fits");
  assert.ok(!fits(high), "400 routes do not fit");
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (fits(middle)) low = middle;
    else high = middle;
  }
  const rules = edge.buildEdgeRules(routesOf(low));
  assert.ok(rules.steps.every((step) => step.length <= edge.EXPRESSION_LIMIT), "every expression is within the limit");
  assert.equal(codeOf(() => edge.buildEdgeRules(routesOf(high))), "TOO_LONG");
});

test("E7 spliceBlock refuses missing, doubled or reversed markers and keeps a good splice stable", () => {
  assert.throws(() => edge.spliceBlock(`a\n${END}\n`, "x\n"), { code: "MARKERS" });
  assert.throws(() => edge.spliceBlock(`${BEGIN}\n${BEGIN}\n${END}\n`, "x\n"), { code: "MARKERS" });
  assert.throws(() => edge.spliceBlock(`${END}\n${BEGIN}\n`, "x\n"), { code: "MARKERS" });
  const spliced = edge.spliceBlock(`a\n${BEGIN}\nold\n${END}\nb\n`, "x\n");
  assert.equal(spliced, `a\n${BEGIN}\nx\n${END}\nb\n`);
  assert.equal(edge.spliceBlock(spliced, "x\n"), spliced);
});

test("E8 CLI: a stale doc fails --check with the --write hint, and --write then --check pass", () => {
  const dir = mkdtempSync(join(tmpdir(), "edge-rules-"));
  try {
    const doc = join(dir, "doc.md");
    writeFileSync(doc, `# Temp\n\n${BEGIN}\nstale\n${END}\n`);
    const stale = captured();
    assert.equal(edge.main(["--check", "--manifest", MANIFEST_PATH, "--doc", doc], stale.io), 1);
    assert.match(stale.stderr(), /node scripts\/migration\/webhook-edge-rules\.mjs --write/);
    assert.equal(edge.main(["--write", "--manifest", MANIFEST_PATH, "--doc", doc], captured().io), 0);
    assert.equal(edge.main(["--check", "--manifest", MANIFEST_PATH, "--doc", doc], captured().io), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("E8 CLI: an unknown flag exits 2", () => {
  const c = captured();
  assert.equal(edge.main(["--bogus"], c.io), 2);
});

test("E8 CLI: a bad manifest exits 2 and never echoes its content", () => {
  const dir = mkdtempSync(join(tmpdir(), "edge-rules-"));
  try {
    const bad = join(dir, "bad.json");
    writeFileSync(bad, JSON.stringify({ schema: "wrong-SENTINEL-value", routes: [] }));
    const c = captured();
    assert.equal(edge.main(["--check", "--manifest", bad, "--doc", DOC_PATH], c.io), 2);
    assert.ok(!c.stdout().includes("SENTINEL"), "stdout holds no manifest text");
    assert.ok(!c.stderr().includes("SENTINEL"), "stderr holds no manifest text");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("E9 static: only the four allowed imports, and no network call", () => {
  const source = readFileSync(SOURCE_PATH, "utf8");
  const specifiers = [...source.matchAll(/^import\s[^;]*?from\s+"([^"]+)";/gm)].map((m) => m[1]).sort();
  assert.deepEqual(specifiers, ["node:crypto", "node:fs", "node:path", "node:url"]);
  assert.ok(!source.includes("fetch("), "no fetch call");
});

test("E10 doc: names the gate, the zone and Super Bot Fight Mode, orders step 1 before step 2 on one rule, and states the callback check", () => {
  const doc = readFileSync(DOC_PATH, "utf8");
  for (const phrase of ["Gate 2", "zone", "Super Bot Fight Mode", "never call Cloudflare"]) {
    assert.ok(doc.includes(phrase), `doc names "${phrase}"`);
  }
  const section3 = doc.slice(doc.indexOf("## 3. "), doc.indexOf("## 4. "));
  assert.ok(section3.indexOf("Step 1") >= 0, "section 3 names step 1");
  assert.ok(section3.indexOf("Step 1") < section3.indexOf("Step 2"), "step 1 comes before step 2");
  assert.match(section3, /same rule/);
  const section4 = doc.slice(doc.indexOf("## 4. "), doc.indexOf("## 5. "));
  assert.match(section4, /callback URL path/);
  assert.match(section4, /trailing slash/);
});

test("E11 golden: the three-route fixture gives the two pinned expressions", () => {
  const golden = manifest([route("GET", "/a/hook"), route("POST", "/a/hook"), route("POST", "/z/hook")]);
  const [one, two] = edge.buildEdgeRules(golden, edge.EDGE_STEPS).steps;
  const clauses =
    '((http.request.uri.path eq "/a/hook" and http.request.method in {"GET" "POST"}) or (http.request.uri.path eq "/z/hook" and http.request.method in {"POST"}))';
  assert.equal(one.expression, `(http.host in {"${PREVIEW}"} and ${clauses})`);
  assert.equal(two.expression, `(http.host in {"${PREVIEW}" "${PRODUCTION}"} and ${clauses})`);
});

test("E12 projection: other manifest fields leave the block byte-identical, and a method, path, provider or auth change moves the hash", () => {
  const base = edge.buildEdgeRules(COMMITTED);
  const baseBlock = edge.renderBlock(base);

  const mutated = structuredClone(COMMITTED);
  for (const entry of mutated.routes) {
    entry.strategy = "changed";
    entry.guards = ["Changed"];
    entry.writes = ["changed"];
    entry.classification = "changed";
    entry.raw_body = !entry.raw_body;
    entry.preconditions = ["changed"];
    entry.unverified = ["changed"];
  }
  const unchanged = edge.buildEdgeRules(mutated);
  assert.equal(unchanged.sourceSha256, base.sourceSha256);
  assert.equal(edge.renderBlock(unchanged), baseBlock);

  for (const field of ["provider", "auth"]) {
    const changed = structuredClone(COMMITTED);
    changed.routes[0][field] = `${changed.routes[0][field]} changed`;
    assert.notEqual(edge.buildEdgeRules(changed).sourceSha256, base.sourceSha256, field);
  }
  const moved = structuredClone(COMMITTED);
  moved.routes[0].path = `${moved.routes[0].path}x`;
  moved.routes[0].key = `${moved.routes[0].method} ${moved.routes[0].path}`;
  assert.notEqual(edge.buildEdgeRules(moved).sourceSha256, base.sourceSha256, "path");
  const methodChanged = structuredClone(COMMITTED);
  methodChanged.routes[0].method = "PUT";
  methodChanged.routes[0].key = `PUT ${methodChanged.routes[0].path}`;
  assert.notEqual(edge.buildEdgeRules(methodChanged).sourceSha256, base.sourceSha256, "method");

  const projection = edge.routingProjection(COMMITTED);
  assert.equal(createHash("sha256").update(projection).digest("hex"), base.sourceSha256);
});

test("E13 entry: a launch through a symlink runs the CLI, so --check reports a current doc and exits 1 on a stale one", () => {
  const dir = mkdtempSync(join(tmpdir(), "edge-link-"));
  try {
    const link = join(dir, "webhook-edge-rules-link.mjs");
    symlinkSync(SOURCE_PATH, link);
    const run = (args) => spawnSync(process.execPath, [link, ...args], { encoding: "utf8" });
    const current = run(["--check", "--manifest", MANIFEST_PATH, "--doc", DOC_PATH]);
    assert.equal(current.status, 0, current.stderr);
    assert.match(current.stdout, /^webhook-edge-rules: doc block current$/m);

    const doc = join(dir, "doc.md");
    writeFileSync(doc, `# Temp\n\n${BEGIN}\nstale\n${END}\n`);
    const stale = run(["--check", "--manifest", MANIFEST_PATH, "--doc", doc]);
    assert.equal(stale.status, 1);
    assert.match(stale.stderr, /doc block is stale/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
