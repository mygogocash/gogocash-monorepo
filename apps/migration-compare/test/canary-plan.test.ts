// K10 (#3017): `canary plan`. Deterministic synthetic sync_canary documents
// and manifest entries from a night and a seed, checked against the manifest
// loader's own allow-list, and proven end to end: the documents planted in
// each mode, compared on PGlite, give exactly the planned diff set (a
// COUNTING verdict). Synthetic seeds, documents and keys only.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { BSON, EJSON, Int32 } from "bson";

import { MANIFEST_FORMAT } from "../src/canary/manifest.ts";
import {
  CanaryPlanError,
  checkUnsigned,
  MAX_CANARIES,
  planCanaries,
  PLAN_FORMAT,
  seedOfHex,
  type CanaryPlanErrorCode,
  type CanaryPlanInput,
  type PlannedCanary,
} from "../src/canary/plan.ts";
import { verdictOf } from "../src/canary/verdict.ts";
import { runCompare } from "../src/compare/run-compare.ts";
import { sqlTargetReader } from "../src/compare/target.ts";
import { EXIT, main } from "../src/main.ts";
import {
  archiveOf,
  archiveStream,
  clusterTimeOf,
  entry,
  noopOp,
  seedRawDocs,
} from "./support/archives.ts";
import { applySyncSchema, pgliteConnection } from "./support/pglite.ts";

const NIGHT = "2026-10-05";
const ARCHIVE_KEY = "mongo/gogocash-production-2026-10-05T190000Z.archive.gz";
const SEED_HEX = "5eed".repeat(16);
const SEED = seedOfHex(SEED_HEX)!;
const CREATED_MS = Date.UTC(2026, 9, 5, 19, 30, 0);
const T0 = { t: 1_790_000_000, i: 1 };

const INPUT: CanaryPlanInput = {
  night: NIGHT,
  database: "gogocash",
  seed: SEED,
  count: 6,
  manifest: { archiveKey: ARCHIVE_KEY, createdAtMs: CREATED_MS },
};

let dir: string;
before(() => {
  dir = mkdtempSync(join(tmpdir(), "canary-plan-"));
});
after(() => rmSync(dir, { recursive: true, force: true }));

function codeOf(fn: () => unknown): CanaryPlanErrorCode {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof CanaryPlanError, `expected a CanaryPlanError, got ${String(error)}`);
    assert.equal(error.message, error.code);
    return error.code;
  }
  assert.fail("expected the planner to refuse");
}

test("the same night, database, seed and count give the same plan, byte for byte", () => {
  const first = planCanaries(INPUT);
  const second = planCanaries({ ...INPUT, seed: seedOfHex(SEED_HEX)! });
  assert.equal(first.planText, second.planText);
  assert.deepEqual(first.entries, second.entries);
  assert.deepEqual(first.manifestBytes, second.manifestBytes);
  // The plan file is the same without the manifest: it holds no time.
  const unsigned = planCanaries({ night: NIGHT, database: "gogocash", seed: SEED, count: 6 });
  assert.equal(unsigned.planText, first.planText);
  assert.equal(unsigned.manifestBytes, null);

  const ids = (plan: { entries: readonly { id: string }[] }) => plan.entries.map((e) => e.id);
  assert.equal(new Set(ids(first)).size, 6, "ids repeat within one plan");
  const otherSeed = planCanaries({ ...INPUT, seed: seedOfHex("a1".repeat(32))! });
  const otherNight = planCanaries({
    ...INPUT,
    night: "2026-10-06",
    manifest: { archiveKey: "mongo/gogocash-production-2026-10-06T190000Z.archive.gz", createdAtMs: CREATED_MS },
  });
  const otherDatabase = planCanaries({ ...INPUT, database: "test" });
  for (const other of [otherSeed, otherNight, otherDatabase]) {
    for (const id of ids(other)) assert.ok(!ids(first).includes(id), "an id repeats across inputs");
  }
});

test("modes cycle insert, update, delete, each with the diff the compare reports for it", () => {
  const plan = planCanaries(INPUT);
  assert.equal(plan.ns, "gogocash.sync_canary");
  assert.deepEqual(
    plan.canaries.map((c) => [c.mode, c.expect.target, c.expect.path, c.expect.kind]),
    [
      ["withheld-insert", "raw", "", "missing-in-target"],
      ["withheld-update", "raw", "v", "value"],
      ["withheld-delete", "raw", "", "extra-in-target"],
      ["withheld-insert", "raw", "", "missing-in-target"],
      ["withheld-update", "raw", "v", "value"],
      ["withheld-delete", "raw", "", "extra-in-target"],
    ],
  );
  assert.deepEqual(
    plan.entries,
    plan.canaries.map((c) => ({ ns: plan.ns, id: c.id, ...c.expect })),
  );
  for (const canary of plan.canaries) {
    assert.match(canary.id, /^objectId:[0-9a-f]{24}$/);
    assert.equal(canary.id, `objectId:${canary.document._id.$oid}`);
  }
});

test("the plan holds only the synthetic fields: _id, night, n and v", () => {
  const plan = planCanaries(INPUT);
  const file = JSON.parse(plan.planText) as Record<string, unknown>;
  assert.deepEqual(Object.keys(file), ["format", "night", "ns", "canaries"]);
  assert.equal(file.format, PLAN_FORMAT);
  assert.equal(file.night, NIGHT);
  assert.equal(file.ns, "gogocash.sync_canary");
  const canaries = file.canaries as Record<string, unknown>[];
  assert.equal(canaries.length, 6);
  canaries.forEach((canary, k) => {
    assert.deepEqual(Object.keys(canary), ["id", "mode", "document", "update", "expect"]);
    const document = canary.document as Record<string, unknown>;
    assert.deepEqual(Object.keys(document), ["_id", "night", "n", "v"]);
    assert.deepEqual(document.night, NIGHT);
    assert.deepEqual(document.n, { $numberInt: String(k) });
    assert.deepEqual(document.v, { $numberInt: "0" });
    assert.deepEqual(
      canary.update,
      canary.mode === "withheld-update" ? { $set: { v: { $numberInt: "1" } } } : null,
    );
  });

  const manifest = JSON.parse(new TextDecoder().decode(plan.manifestBytes!)) as Record<string, unknown>;
  assert.deepEqual(Object.keys(manifest), ["format", "night", "archive_key", "created_at", "entries"]);
  assert.equal(manifest.format, MANIFEST_FORMAT);
  assert.equal(manifest.created_at, "2026-10-05T19:30:00.000Z");
  assert.deepEqual(manifest.entries, plan.entries);
});

test("the manifest passes every loader check but the signature, against the loader's own allow-list", () => {
  const plan = planCanaries(INPUT);
  const loaded = checkUnsigned(plan.manifestBytes!, {
    night: NIGHT,
    archiveKey: ARCHIVE_KEY,
    runStartedAtMs: CREATED_MS + 1,
    database: "gogocash",
  });
  assert.deepEqual(loaded.entries, plan.entries);
  assert.equal(loaded.createdAt, "2026-10-05T19:30:00.000Z");
});

test("inputs the planner refuses carry a code and nothing else", () => {
  const cases: [CanaryPlanErrorCode, Partial<CanaryPlanInput>][] = [
    ["night-invalid", { night: "2026-02-30" }],
    ["night-invalid", { night: "20261005" }],
    ["database-invalid", { database: "admin" }],
    ["database-invalid", { database: "app.users" }],
    ["seed-invalid", { seed: new Uint8Array(15) }],
    ["seed-invalid", { seed: new Uint8Array(65) }],
    ["count-invalid", { count: 0 }],
    ["count-invalid", { count: MAX_CANARIES + 1 }],
    ["count-invalid", { count: 1.5 }],
    ["archive-key-invalid", { manifest: { archiveKey: "mongo/SENTINEL.archive.gz", createdAtMs: CREATED_MS } }],
    [
      "night-mismatch",
      { manifest: { archiveKey: "mongo/gogocash-production-2026-10-04T190000Z.archive.gz", createdAtMs: CREATED_MS } },
    ],
    ["created-at-invalid", { manifest: { archiveKey: ARCHIVE_KEY, createdAtMs: Number.NaN } }],
    ["created-at-invalid", { manifest: { archiveKey: ARCHIVE_KEY, createdAtMs: 8.64e15 } }],
    ["created-at-invalid", { manifest: { archiveKey: ARCHIVE_KEY, createdAtMs: 9e15 } }],
  ];
  for (const [code, over] of cases) {
    assert.equal(codeOf(() => planCanaries({ ...INPUT, ...over })), code, JSON.stringify(over));
  }
  assert.equal(seedOfHex("ab".repeat(15)), null);
  assert.equal(seedOfHex("AB".repeat(16)), null);
  assert.equal(seedOfHex("ab".repeat(65)), null);
  assert.equal(seedOfHex("ab".repeat(16))?.length, 16);
});

// --- End to end: what each mode plants is what the compare reports ---------

/** Canonical Extended JSON to the BSON bytes a planter would insert. */
const bsonOf = (document: unknown): Uint8Array =>
  BSON.serialize(EJSON.deserialize(document as Record<string, unknown>, { relaxed: false }));

/**
 * Mongo at T0 (the archive) and the bridge's raw.docs once the mode's event
 * is withheld: an insert never reaches raw.docs, an update leaves the
 * inserted v, a delete leaves the row.
 */
function plantedStates(canary: PlannedCanary): { source: Uint8Array | null; mirror: Uint8Array | null } {
  const inserted = bsonOf(canary.document);
  switch (canary.mode) {
    case "withheld-insert":
      return { source: inserted, mirror: null };
    case "withheld-update": {
      const updated = EJSON.deserialize(canary.document as unknown as Record<string, unknown>, { relaxed: false });
      updated.v = new Int32(Number(canary.update!.$set.v.$numberInt));
      return { source: BSON.serialize(updated), mirror: inserted };
    }
    case "withheld-delete":
      return { source: null, mirror: inserted };
  }
}

test("planted in their modes and compared, the canaries give exactly the planned diffs: COUNTING", async () => {
  const contractsDir = mkdtempSync(join(dir, "no-contracts-"));
  const conn = await pgliteConnection();
  try {
    await applySyncSchema(conn);
    const plan = planCanaries(INPUT);
    const states = plan.canaries.map(plantedStates);
    await seedRawDocs(
      conn,
      states.flatMap(({ mirror }) =>
        mirror === null ? [] : [{ ns: plan.ns, doc: mirror, clusterTime: clusterTimeOf(T0.t - 10, 1) }],
      ),
    );
    const archive = archiveOf(
      [
        {
          db: "gogocash",
          collection: "sync_canary",
          docs: states.flatMap(({ source }) => (source === null ? [] : [source])),
        },
      ],
      [entry(T0.t, T0.i, noopOp())],
    );
    const run = await runCompare(archiveStream(archive), sqlTargetReader(conn), {
      t0: T0,
      database: "gogocash",
      contractsDir,
    });
    const manifest = checkUnsigned(plan.manifestBytes!, {
      night: NIGHT,
      archiveKey: ARCHIVE_KEY,
      runStartedAtMs: CREATED_MS + 1,
      database: "gogocash",
    });
    assert.equal(run.report.complete, true);
    assert.equal(run.diffs.length, 6);
    assert.deepEqual(verdictOf(run, manifest), {
      kind: "COUNTING",
      reasons: [],
      planned: 6,
      found: 6,
      missed: 0,
      unplanned: 0,
      unresolved: 0,
    });
  } finally {
    await conn.end();
  }
});

// --- The CLI ----------------------------------------------------------------

async function run(argv: readonly string[], env: Record<string, string | undefined> = {}) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await main(argv, env, {
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  });
  const text = [...stdout, ...stderr].join("\n");
  assert.ok(!text.includes(dir), "output named a path");
  assert.ok(!text.includes(SEED_HEX), "output echoed the seed");
  assert.ok(!text.includes("SENTINEL"), "output echoed a sentinel value");
  return { code, text };
}

const planArgv = (name: string, extra: readonly string[] = []) => [
  "canary",
  "plan",
  "--night",
  NIGHT,
  "--database",
  "gogocash",
  "--seed",
  SEED_HEX,
  "--count",
  "4",
  "--out",
  join(dir, `${name}.plan.json`),
  ...extra,
];

test("canary plan writes the plan, and with --archive-key the manifest the loader accepts", async () => {
  const before = Date.now();
  const manifestPath = join(dir, "cli.manifest.json");
  const { code, text } = await run(
    planArgv("cli", ["--archive-key", ARCHIVE_KEY, "--manifest-out", manifestPath]),
  );
  assert.equal(code, 0, text);
  const plan = planCanaries({ night: NIGHT, database: "gogocash", seed: SEED, count: 4 });
  assert.equal(readFileSync(join(dir, "cli.plan.json"), "utf8"), plan.planText);
  const bytes = new Uint8Array(readFileSync(manifestPath));
  const loaded = checkUnsigned(bytes, {
    night: NIGHT,
    archiveKey: ARCHIVE_KEY,
    runStartedAtMs: Date.now() + 1,
    database: "gogocash",
  });
  assert.deepEqual(loaded.entries, plan.entries);
  assert.ok(Date.parse(loaded.createdAt) >= before - 1);
  assert.match(text, /canary plan: 4 canaries/);

  const only = await run(planArgv("only"));
  assert.equal(only.code, 0, only.text);
  assert.equal(readFileSync(join(dir, "only.plan.json"), "utf8"), plan.planText);
});

test("canary plan usage errors exit 2, write nothing and echo no value", async () => {
  const manifestPath = join(dir, "bad.manifest.json");
  for (const [argv, rule] of [
    [["canary"], /usage/],
    [["canary", "draw"], /usage/],
    [planArgv("a").filter((arg, n, all) => arg !== "--seed" && all[n - 1] !== "--seed"), /--seed is required/],
    [planArgv("b", ["--archive-key", ARCHIVE_KEY]), /--archive-key and --manifest-out go together/],
    [planArgv("c", ["--manifest-out", manifestPath]), /--archive-key and --manifest-out go together/],
    [planArgv("d").map((arg) => (arg === SEED_HEX ? "SENTINEL" : arg)), /--seed/],
    [planArgv("e").map((arg) => (arg === "4" ? "0" : arg)), /count-invalid/],
    [planArgv("f").map((arg) => (arg === "gogocash" ? "admin" : arg)), /database-invalid/],
    [planArgv("g", ["--archive-key", "mongo/SENTINEL.archive.gz", "--manifest-out", manifestPath]), /archive-key-invalid/],
    [planArgv("h", ["--unknown", "x"]), /unknown flag/],
    [planArgv("i", ["--night", NIGHT]), /--night given twice/],
    [planArgv("j", ["--manifest-out", join(dir, "j.plan.json"), "--archive-key", ARCHIVE_KEY]), /must differ/],
  ] as const) {
    const { code, text } = await run(argv);
    assert.equal(code, EXIT.USAGE, `${JSON.stringify(argv.slice(0, 3))}: ${text}`);
    assert.match(text, rule);
  }
  for (const name of ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"]) {
    assert.equal(existsSync(join(dir, `${name}.plan.json`)), false, `${name} wrote a plan`);
  }
  assert.equal(existsSync(manifestPath), false);
});

test("a URL-shaped canary argument is refused without echo, before anything else", async () => {
  const { code, text } = await run(planArgv("url", ["--note", "postgres://SENTINEL@h/db"]));
  assert.equal(code, EXIT.USAGE);
  assert.match(text, /COMPARE_PG_URL/);
});
