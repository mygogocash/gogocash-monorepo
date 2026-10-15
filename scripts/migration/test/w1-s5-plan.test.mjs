// W1 S5 preview kit: the plan layer and the CLI's refusals (design P1-P12).
// Fakes only. The real runners refuse under node --test, and this file never
// spawns the CLI: it calls main() in process.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { SUBCOMMANDS, SQL_STEPS, PRECHECKS, READ_STEPS, WORKERS, D1_SCHEMAS, BRIDGE_SCHEMA_FILES, PlanError, bridgeObjects, buildPlan, psqlLine, renderPlan } from "../w1-s5/plan.mjs";
import { classifyTransaction, stripSql } from "../w1-s5/sqltext.mjs";
import { isEntryPoint } from "../../cloudflare-workers.mjs";
import { main } from "../w1-s5-preview.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..", "..");
const TEST_DIR = HERE;
const TARGET = "048d94ccd9d6f729";
const SENTINEL = ["sentinel", "fixture", "pw"].join("-");

const readRepo = (relative) => readFileSync(join(ROOT, relative), "utf8");

function harness(overrides = {}) {
  const out = [];
  const err = [];
  return {
    io: { out: (line) => out.push(line), err: (line) => err.push(line), env: {}, ...overrides },
    stdout: () => out.join("\n"),
    stderr: () => err.join("\n"),
  };
}

/** Runners that fail the test if the kit calls one. */
function runnerSpies() {
  const made = {};
  for (const name of ["keychain", "pg", "exec", "wrangler", "roleDiff"]) {
    made[name] = () => {
      made[name].calls += 1;
      throw new Error(`${name} must not run`);
    };
    made[name].calls = 0;
  }
  return made;
}

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

test("P1: main([]) prints the plan, exits 0 and calls no runner", async () => {
  const runners = runnerSpies();
  const h = harness();
  assert.equal(await main([], h.io, runners), 0);
  for (const name of Object.keys(runners)) assert.equal(runners[name].calls, 0, name);
  assert.match(h.stdout(), /^w1-s5: step draft:admin-session wrap /m);
});

test("P2: the step ids and order are the contract; roles-diff appears only as next", () => {
  assert.deepEqual(SQL_STEPS.map((step) => step.id), [
    "draft:admin-session",
    "draft:w1-reads",
    "draft:w1-public-reads",
    "roles",
    "hand-off",
  ]);
  assert.deepEqual(PRECHECKS, ["load-window-closed", "bridge-schema"]);
  assert.deepEqual(READ_STEPS, ["post-check"]);
  const lines = renderPlan(buildPlan({ draft: "definers", expectTarget: TARGET, readFile: readRepo }));
  const mentions = lines.filter((line) => line.includes("roles-diff"));
  assert.equal(mentions.length, 1);
  assert.match(mentions[0], /^w1-s5: next: /);
});

test("P3: each step's declared class equals the class its real file classifies to", () => {
  for (const step of SQL_STEPS) {
    assert.equal(classifyTransaction(readRepo(step.file)), step.tx, step.id);
  }
  assert.equal(SQL_STEPS[0].tx, "wrap");
});

test("P4: the classifier rejects unbalanced, stray, trailing and lexically broken text, and keeps bodies and comments out of its way", () => {
  assert.throws(() => classifyTransaction("BEGIN;\nSELECT 1;\n"), { code: "TX_UNBALANCED" });
  for (const text of ["SELECT 1;\nCOMMIT;\n", "SELECT 1;\nROLLBACK;\n", "SELECT 1;\nEND;\n"]) {
    assert.throws(() => classifyTransaction(text), { code: "TX_STRAY" });
  }
  assert.throws(() => classifyTransaction("BEGIN;\nSELECT 1;\nCOMMIT;\nSELECT 2;\n"), { code: "TX_TRAILING" });
  assert.throws(() => classifyTransaction("SELECT E'a\\'b';\n"), { code: "TX_LEX" });
  assert.throws(() => classifyTransaction("SELECT $fn$ open;\n"), { code: "TX_LEX" });
  assert.throws(() => classifyTransaction("SELECT 'open;\n"), { code: "TX_LEX" });
  assert.throws(() => classifyTransaction("SELECT 1; /* open\n"), { code: "TX_LEX" });

  const plpgsql = "CREATE FUNCTION x.f() RETURNS int LANGUAGE plpgsql AS $fn$\nBEGIN\n  RETURN 1;\nEND;\n$fn$;\n";
  const dollar = "CREATE FUNCTION x.g() RETURNS int LANGUAGE plpgsql AS $$\nBEGIN\n  RETURN 1;\nEND;\n$$;\n";
  for (const text of [plpgsql, dollar, "-- COMMIT;\nSELECT 1;\n", "/* COMMIT; */\nSELECT 1;\n", "SELECT 'x\nCOMMIT;\n';\n"]) {
    assert.equal(classifyTransaction(text), "wrap");
  }
  assert.equal(classifyTransaction("BEGIN;\nSELECT 1;\nCOMMIT;\n"), "self");
});

test("P5: a step whose file changes class is TX_MISMATCH in the plan, and the CLI exits 2", async () => {
  const flipped = (relative) =>
    relative === "packages/db/ddl/draft/w1-reads.sql" ? "BEGIN;\nCOMMIT;\n" : readRepo(relative);
  assert.throws(() => buildPlan({ draft: "definers", expectTarget: null, readFile: flipped }), { code: "TX_MISMATCH" });
  const h = harness({ readFile: flipped });
  assert.equal(await main([], h.io, runnerSpies()), 2);
});

test("P6: psql lines follow the wrap and self rules and never hold a URL", () => {
  const wrap = SQL_STEPS.find((step) => step.tx === "wrap");
  const self = SQL_STEPS.find((step) => step.tx === "self");
  assert.equal(
    psqlLine({ tx: "wrap", file: wrap.file }),
    `psql -X --single-transaction -v ON_ERROR_STOP=1 -d "$PGDATABASE" -f ${wrap.file}`,
  );
  assert.equal(psqlLine({ tx: "self", file: self.file }), `psql -X -v ON_ERROR_STOP=1 -d "$PGDATABASE" -f ${self.file}`);
  for (const step of SQL_STEPS) assert.ok(!psqlLine({ tx: step.tx, file: step.file }).includes("://"));
});

test("P7: each printed sha256 equals the sha256 of its file", () => {
  const lines = renderPlan(buildPlan({ draft: "definers", expectTarget: TARGET, readFile: readRepo }));
  for (const step of SQL_STEPS) {
    assert.ok(
      lines.includes(`w1-s5: step ${step.id} ${step.tx} ${step.file} sha256=${sha256(readRepo(step.file))}`),
      step.id,
    );
  }
});

test("P8: the digest is stable for one target, is null without one, and moves with the target, a step file or a bridge file", () => {
  const base = buildPlan({ draft: "definers", expectTarget: TARGET, readFile: readRepo });
  assert.match(base.planDigest, /^[0-9a-f]{16}$/);
  assert.equal(buildPlan({ draft: "definers", expectTarget: TARGET, readFile: readRepo }).planDigest, base.planDigest);
  assert.equal(buildPlan({ draft: "definers", expectTarget: null, readFile: readRepo }).planDigest, null);
  assert.notEqual(
    buildPlan({ draft: "definers", expectTarget: "1234567890abcdef", readFile: readRepo }).planDigest,
    base.planDigest,
  );
  const stepEdited = (relative) =>
    relative === "packages/db/ddl/draft/w1-reads.sql" ? `${readRepo(relative)}\n-- edited\n` : readRepo(relative);
  assert.notEqual(
    buildPlan({ draft: "definers", expectTarget: TARGET, readFile: stepEdited }).planDigest,
    base.planDigest,
  );
  const bridgeEdited = (relative) =>
    relative === "apps/sync-bridge/src/state/control-schema.sql" ? `${readRepo(relative)}\n-- edited\n` : readRepo(relative);
  assert.notEqual(
    buildPlan({ draft: "definers", expectTarget: TARGET, readFile: bridgeEdited }).planDigest,
    base.planDigest,
  );
});

test("P9: each refusal exits 2 before any runner, and never echoes a URL or a production name", async () => {
  const url = ["postgresql://", "sentinel-user:", SENTINEL, "@db.example.test:5432/gogocash-preview"].join("");
  const cases = [
    ["--worker", "gogocash-admin-api-prod"],
    ["plan", "--expect-target", "prod"],
    ["plan", url],
    ["frobnicate"],
    ["plan", "--x$y"],
    ["plan", "--draft", "full"],
    ["plan", "--expect-target", "zz"],
    ["rotate", "--apply", "--dry-run", "--railway-auth", "login"],
    ["db", "--preflight"],
    ["rotate", "--apply"],
    ["rotate", "--apply", "--railway-auth", "token"],
  ];
  for (const argv of cases) {
    const runners = runnerSpies();
    const h = harness();
    assert.equal(await main(argv, h.io, runners), 2, argv.join(" "));
    assert.ok(!h.stdout().includes(SENTINEL) && !h.stderr().includes(SENTINEL), "no sentinel echoed");
    assert.ok(!h.stderr().includes("db.example.test") && !h.stdout().includes("db.example.test"), "no host echoed");
    for (const name of Object.keys(runners)) assert.equal(runners[name].calls, 0, name);
  }
  const flagged = harness();
  assert.equal(await main(["plan", "--x$y"], flagged.io, runnerSpies()), 2);
  assert.match(flagged.stderr(), /an unknown flag/);
  assert.ok(!flagged.stderr().includes("--x$y"), "an unsafe flag is never echoed");
  const tls = harness({ env: { NODE_TLS_REJECT_UNAUTHORIZED: "0" } });
  assert.equal(await main([], tls.io, runnerSpies()), 2);
});

// Under NODE_DEBUG, Node prints each child's spawn options: the child's stdin (the rotated secret) and its env
// (a Railway token, or any token the operator exported). NODE_OPTIONS loads code into this process and into every child.
const NODE_CONTROLLED = [
  ["NODE_DEBUG", "child_process"],
  ["NODE_DEBUG", "*"],
  ["NODE_DEBUG", "child*"],
  ["NODE_OPTIONS", "--require=/nonexistent/preload.cjs"],
  ["NODE_OPTIONS", "--max-old-space-size=4096"],
];

test("P13: NODE_DEBUG and NODE_OPTIONS, set to any non-empty value, refuse every subcommand before any runner runs, and the value is never echoed", async () => {
  const argvs = [
    [],
    ["plan"],
    ["fingerprint"],
    ["db", "--preflight", "--expect-target", TARGET],
    ["roles-diff", "--expect-target", TARGET],
    ["hyperdrive-verify", "--worker", "gogocash-admin-api-preview", "--expect-target", TARGET],
    ["rotate"],
    ["rotate", "--apply", "--railway-auth", "keychain"],
  ];
  for (const [name, value] of NODE_CONTROLLED) {
    for (const argv of argvs) {
      const label = `${name}=<set> ${argv.join(" ")}`;
      const runners = runnerSpies();
      const h = harness({ env: { [name]: value }, isTTY: true });
      assert.equal(await main(argv, h.io, runners), 2, label);
      assert.match(h.stderr(), new RegExp(`^w1-s5: refused: ${name} is set: unset it`, "m"), label);
      assert.ok(!h.stdout().includes(value) && !h.stderr().includes(value), `${label}: the value is not echoed`);
      for (const runner of Object.keys(runners)) assert.equal(runners[runner].calls, 0, `${label}: ${runner}`);
    }
  }
});

test("P13b: an empty NODE_DEBUG or NODE_OPTIONS is not a refusal", async () => {
  for (const env of [{ NODE_DEBUG: "" }, { NODE_OPTIONS: "" }]) {
    const h = harness({ env });
    assert.equal(await main(["plan"], h.io, runnerSpies()), 0, Object.keys(env)[0]);
  }
});

test("P10: WORKERS are the two preview api registry entries, and D1_SCHEMAS match both load-close lists", () => {
  const registry = JSON.parse(readRepo("infra/cloudflare/workers.json")).workers;
  const previewApi = registry
    .filter((worker) => worker.lane === "preview" && /^gogocash-(admin|customer)-api-preview$/.test(worker.name))
    .map((worker) => worker.name)
    .sort();
  assert.equal(previewApi.length, 2);
  assert.deepEqual(Object.values(WORKERS).sort(), previewApi);

  const closeLines = readRepo("packages/db/roles/etl-load-close.sql").split("\n");
  const line29 = closeLines[28].match(/ON SCHEMA ([^]*?) FROM etl_loader;/)[1].split(/,\s*/);
  const doList = [...closeLines.slice(38, 42).join("\n").matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(line29)].sort(), [...new Set(doList)].sort());
  assert.deepEqual([...new Set(D1_SCHEMAS)].sort(), [...new Set(doList)].sort());
});

test("P11: bridgeObjects maps every real bridge statement, includes the caught-up columns, and refuses any other shape", () => {
  const objects = bridgeObjects(BRIDGE_SCHEMA_FILES.map(readRepo));
  assert.ok(objects.some((o) => o.schema === "sync" && o.table === "checkpoint" && o.column === "caught_up_at"));
  assert.ok(objects.some((o) => o.schema === "sync" && o.table === "checkpoint" && o.column === "caught_up_through"));
  assert.throws(() => bridgeObjects(["CREATE INDEX i ON sync.checkpoint (x);\n"]), { code: "SCHEMA_SHAPE" });
  assert.ok(new PlanError("SCHEMA_SHAPE") instanceof Error);
});

test("P12: no SQL step file holds table DDL outside comments, and no w1-s5 test imports the child-process module", () => {
  assert.equal(SQL_STEPS.length, 5, "the static scan covers every step");
  for (const step of SQL_STEPS) {
    const code = stripSql(readRepo(step.file), { bodies: false });
    for (const word of ["ALTER TABLE", "CREATE TABLE", "CREATE INDEX", "LOCK", "TRUNCATE", "REINDEX", "CLUSTER", "VACUUM"]) {
      assert.doesNotMatch(code, new RegExp(`\\b${word}\\b`, "i"), `${step.id} holds ${word}`);
    }
  }
  const needle = ["node:child", "process"].join("_");
  for (const name of readdirSync(TEST_DIR).filter((file) => /^w1-s5-.*\.test\.mjs$/.test(file))) {
    assert.ok(!readFileSync(join(TEST_DIR, name), "utf8").includes(needle), name);
  }
});

test("the subcommand table names every subcommand in the design", () => {
  assert.deepEqual(SUBCOMMANDS, ["plan", "fingerprint", "db", "roles-diff", "hyperdrive-verify", "rotate"]);
});

test("P-entry: the CLI runs through isEntryPoint, so a launch through a symlink still runs it", () => {
  const cli = join(ROOT, "scripts", "migration", "w1-s5-preview.mjs");
  const source = readFileSync(cli, "utf8");
  assert.match(source, /import \{[^}]*\bisEntryPoint\b[^}]*\} from "\.\.\/cloudflare-workers\.mjs";/);
  assert.ok(source.includes("if (isEntryPoint(import.meta.url, process.argv[1])) {"), "the guard is isEntryPoint");
  assert.equal(source.includes("resolve(process.argv[1]) === fileURLToPath"), false, "no bare path comparison");
  const dir = mkdtempSync(join(tmpdir(), "w1-s5-entry-"));
  try {
    const link = join(dir, "w1-s5-preview-link.mjs");
    symlinkSync(cli, link);
    assert.equal(isEntryPoint(pathToFileURL(cli).href, link), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("P-catch: an unexpected error in a subcommand exits 1 with a value-free FAIL line, and main never rejects", async () => {
  const h = harness({
    readFile: () => {
      throw Object.assign(new Error(`cannot read ${SENTINEL}`), { code: "EIO" });
    },
  });
  assert.equal(await main(["plan"], h.io, runnerSpies()), 1);
  assert.match(h.stderr(), /^w1-s5: FAIL internal error \(EIO\)/m);
  assert.ok(!h.stderr().includes(SENTINEL) && !h.stdout().includes(SENTINEL), "the thrown message is never printed");
});
