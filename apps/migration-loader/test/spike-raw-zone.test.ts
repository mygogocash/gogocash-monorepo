// The raw-zone spike's parts that need no mongod (#3019): the percentile
// maths, the value-free raw-zone-spike/v1 report, the CLI, the refusals that
// come before mongod starts, and the static contract of its image and bake
// target. The replay itself is the rs0 tier (test/rs0/spike-raw-zone.rs0.test.ts).
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { pgliteSqlClient } from "../../sync-bridge/test/support/pglite.ts";
import { parseSpikeArgs, SpikeUsageError, type SpikeArgs } from "../spike/raw-zone/args.ts";
import { spikeCli } from "../spike/raw-zone/cli.ts";
import { runRawZoneSpike } from "../spike/raw-zone/harness.ts";
import { SpikeStepError, startMongod } from "../spike/raw-zone/mongod.ts";
import {
  APPLY_P99_LIMIT_MS,
  assertSpikeReportValueFree,
  buildSpikeReport,
  latencySummary,
  percentile,
  SPIKE_SCHEMA,
  SpikeReportError,
  type RawZoneSpikeReport,
  type SpikeMeasurements,
} from "../spike/raw-zone/report.ts";

const NOW = new Date("2026-10-04T12:00:00.000Z");
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, k) => from + k);

// ------------------------------------------------------------------ percentiles

test("percentile is the nearest rank: the smallest sample with at least p% of samples at or below it", () => {
  const hundred = range(1, 100);
  assert.equal(percentile(hundred, 50), 50);
  assert.equal(percentile(hundred, 95), 95);
  assert.equal(percentile(hundred, 99), 99);
  assert.equal(percentile(hundred, 100), 100);
  // ceil(0.99 * 1000) = 990: the 990th smallest.
  assert.equal(percentile(range(1, 1000), 99), 990);
  // ceil(0.5 * 4) = 2; ceil(0.95 * 4) = 4; never an interpolated value.
  assert.equal(percentile([10, 20, 30, 40], 50), 20);
  assert.equal(percentile([10, 20, 30, 40], 95), 40);
  assert.equal(percentile([7], 50), 7);
  assert.equal(percentile([7], 99), 7);
});

test("percentile sorts a copy numerically and leaves the input alone", () => {
  const samples = [100, 9, 25, 3, 1000, 41];
  assert.equal(percentile(samples, 50), 25);
  assert.equal(percentile(samples, 99), 1000);
  assert.deepEqual(samples, [100, 9, 25, 3, 1000, 41]);
});

test("percentile of no samples is null; a p outside (0, 100] or a bad sample throws", () => {
  assert.equal(percentile([], 99), null);
  for (const p of [0, -1, 100.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => percentile([1, 2, 3], p), RangeError);
  }
  for (const sample of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
    assert.throws(() => percentile([1, sample, 3], 50), RangeError);
  }
});

test("latencySummary reports p50, p95, p99, max and mean, rounded to the microsecond", () => {
  assert.deepEqual(latencySummary(range(1, 100)), { p50: 50, p95: 95, p99: 99, max: 100, mean: 50.5 });
  assert.deepEqual(latencySummary([0.1234567, 0.2]), { p50: 0.123, p95: 0.2, p99: 0.2, max: 0.2, mean: 0.162 });
  assert.deepEqual(latencySummary([]), { p50: null, p95: null, p99: null, max: null, mean: null });
});

// ------------------------------------------------------------------ report

function measurements(overrides: Partial<SpikeMeasurements> = {}): SpikeMeasurements {
  return {
    input: { seedArchiveBytes: 4096, oplogBytes: 2048, oplogEntries: 40, contracts: 1 },
    seed: { collections: 3, documents: 12 },
    applyMs: [3, 5, 8, 13, 21],
    pg: {
      before: { databaseSize: 10_000_000, rawDocsBytes: 65_536 },
      after: { databaseSize: 10_500_000, rawDocsBytes: 98_304 },
      walBytes: 250_000,
    },
    bridge: { initExit: 0, runExit: 0, state: "STREAMING", reason: null, endReached: true },
    oracle: { collections: 3, compared: 14, diffs: 0, missing: 0, extra: 0 },
    elapsedMs: { replay: 1200, total: 9000 },
    ...overrides,
  };
}

test("a complete replay builds a PASS report with the latency percentiles and the growth fields", () => {
  const report = buildSpikeReport(measurements(), NOW);
  assert.equal(report.schema, SPIKE_SCHEMA);
  assert.equal(SPIKE_SCHEMA, "raw-zone-spike/v1");
  assert.equal(report.status, "PASS");
  assert.equal(report.failure, null);
  assert.equal(report.generated_at, "2026-10-04T12:00:00.000Z");
  assert.equal(report.groups, 5);
  assert.deepEqual(report.apply_ms, { p50: 8, p95: 21, p99: 21, max: 21, mean: 10 });
  assert.equal(APPLY_P99_LIMIT_MS, 1000);
  assert.equal(report.apply_p99_under_1s, true);
  assert.deepEqual(report.pg, {
    database_size_before: 10_000_000,
    database_size_after: 10_500_000,
    database_size_delta: 500_000,
    raw_docs_bytes_before: 65_536,
    raw_docs_bytes_after: 98_304,
    raw_docs_bytes_delta: 32_768,
    wal_bytes: 250_000,
    wal_bytes_per_group: 50_000,
  });
  // Backup growth is not measurable here: it is read from the PlanetScale console (S8).
  assert.deepEqual(report.backup_growth, { source: "planetscale-console-s8", bytes: null });
  assert.deepEqual(report.bridge, { init_exit: 0, run_exit: 0, state: "STREAMING", reason: null, end_reached: true });
  assert.deepEqual(report.oracle, { collections: 3, compared: 14, diffs: 0, missing: 0, extra: 0 });
  assertSpikeReportValueFree(report);
  assertSpikeReportValueFree(JSON.parse(JSON.stringify(report)));
});

test("an apply p99 at or over 1 s is recorded as a fact, not as a FAIL: decision 10 is the founder's", () => {
  const report = buildSpikeReport(measurements({ applyMs: [5, 1000] }), NOW);
  assert.equal(report.apply_ms.p99, 1000);
  assert.equal(report.apply_p99_under_1s, false);
  assert.equal(report.status, "PASS");
});

test("the status fails on the first broken invariant, with a value-free code", () => {
  const cases: [Partial<SpikeMeasurements>, string][] = [
    [{ failure: "seed-restore-failed" }, "seed-restore-failed"],
    [{ bridge: { initExit: 0, runExit: 4, state: "HALTED", reason: "src-ts-regressed", endReached: false } }, "bridge-halted"],
    [{ bridge: { initExit: 0, runExit: 0, state: "STREAMING", reason: null, endReached: false } }, "end-not-reached"],
    [{ oracle: { collections: 3, compared: 14, diffs: 1, missing: 0, extra: 0 } }, "oracle-mismatch"],
    [{ oracle: { collections: 3, compared: 13, diffs: 0, missing: 1, extra: 0 } }, "oracle-mismatch"],
    [{ oracle: { collections: 3, compared: 14, diffs: 0, missing: 0, extra: 2 } }, "oracle-mismatch"],
    [{ oracle: null }, "oracle-not-run"],
    [{ applyMs: [] }, "no-groups"],
  ];
  for (const [override, failure] of cases) {
    const report = buildSpikeReport(measurements(override), NOW);
    assert.equal(report.status, "FAIL", failure);
    assert.equal(report.failure, failure);
    assertSpikeReportValueFree(report);
  }
  const halted = buildSpikeReport(
    measurements({ bridge: { initExit: 0, runExit: 4, state: "HALTED", reason: "src-ts-regressed", endReached: false } }),
    NOW,
  );
  assert.equal(halted.bridge.reason, "src-ts-regressed");
});

test("a run that stopped before any measurement still reports, with nulls", () => {
  const report = buildSpikeReport(
    {
      input: { seedArchiveBytes: 4096, oplogBytes: 2048, oplogEntries: 40, contracts: 0 },
      seed: null,
      applyMs: [],
      pg: null,
      bridge: { initExit: null, runExit: null, state: null, reason: null, endReached: false },
      oracle: null,
      elapsedMs: { replay: null, total: 15 },
      failure: "target-not-empty",
    },
    NOW,
  );
  assert.equal(report.status, "FAIL");
  assert.equal(report.failure, "target-not-empty");
  assert.equal(report.seed, null);
  assert.equal(report.pg, null);
  assert.equal(report.apply_p99_under_1s, null);
  assert.deepEqual(report.apply_ms, { p50: null, p95: null, p99: null, max: null, mean: null });
  assertSpikeReportValueFree(report);
});

test("a failure or halt reason that is not a code is refused, so no value can ride in it", () => {
  for (const code of ["has space", "user@example", "x".repeat(65), "", "-leading", "quote\"d"]) {
    assert.throws(() => buildSpikeReport(measurements({ failure: code }), NOW), SpikeReportError);
    assert.throws(
      () =>
        buildSpikeReport(
          measurements({ bridge: { initExit: 0, runExit: 4, state: "HALTED", reason: code, endReached: false } }),
          NOW,
        ),
      SpikeReportError,
    );
  }
});

test("the value-free check refuses an unknown key, a wrong type and a string where a number belongs", () => {
  const good = () => JSON.parse(JSON.stringify(buildSpikeReport(measurements(), NOW)));
  const mutations: [string, (report: Record<string, any>) => void][] = [
    ["an extra top-level key", (r) => (r.database = "gogocash")],
    ["an extra nested key", (r) => (r.oracle.first_diff_id = "6501")],
    ["a missing key", (r) => delete r.groups],
    ["a string count", (r) => (r.groups = "5")],
    ["a negative count", (r) => (r.oracle.compared = -1)],
    ["a non-integer count", (r) => (r.seed.documents = 1.5)],
    ["a URL in a code", (r) => (r.failure = "postgresql://user@host/db")],
    ["another schema", (r) => (r.schema = "raw-zone-spike/v2")],
    ["another status", (r) => (r.status = "SKIPPED")],
    ["another backup source", (r) => (r.backup_growth.source = "guess")],
    ["an unknown bridge state", (r) => (r.bridge.state = "RUNNING")],
    ["a non-ISO timestamp", (r) => (r.generated_at = "yesterday")],
    ["an object where a number belongs", (r) => (r.apply_ms.p99 = { ms: 1 })],
    ["an array report", (r) => (r.oracle = [0])],
  ];
  for (const [what, mutate] of mutations) {
    const report = good();
    mutate(report);
    assert.throws(() => assertSpikeReportValueFree(report), SpikeReportError, what);
  }
  assert.throws(() => assertSpikeReportValueFree(null), SpikeReportError);
  assert.throws(() => assertSpikeReportValueFree([]), SpikeReportError);
});

test("a refusal names the key path, never the offending value", () => {
  const report = JSON.parse(JSON.stringify(buildSpikeReport(measurements(), NOW)));
  report.oracle.missing = "secret-value-6501";
  try {
    assertSpikeReportValueFree(report);
    assert.fail("expected a refusal");
  } catch (error) {
    assert.ok(error instanceof SpikeReportError);
    assert.equal(error.path, "oracle.missing");
    assert.doesNotMatch(error.message, /secret-value/);
  }
});

// ------------------------------------------------------------------ arguments

test("the CLI takes the seed archive, the oplog slice, the database and the report path", () => {
  const args = parseSpikeArgs([
    "--seed", "/tmp/day/seed.archive", "--oplog", "/tmp/day/oplog.bson", "--db", "gogocash", "--out", "/tmp/day/report.json",
  ]);
  assert.deepEqual(args, {
    seed: "/tmp/day/seed.archive",
    gzip: false,
    oplog: "/tmp/day/oplog.bson",
    database: "gogocash",
    out: "/tmp/day/report.json",
    contractsDir: null,
    mongod: "mongod",
    mongorestore: "mongorestore",
    deadlineMinutes: 240,
    workDir: null,
  });
  const full = parseSpikeArgs([
    "--seed", "s", "--gzip", "--oplog", "o", "--db", "d4p_workload_x", "--out", "r",
    "--contracts-dir", "/c", "--mongod", "/bin/mongod", "--mongorestore", "/bin/mongorestore", "--deadline-minutes", "30",
    "--work-dir", "/w",
  ]);
  assert.equal(full.gzip, true);
  assert.equal(full.contractsDir, "/c");
  assert.equal(full.mongod, "/bin/mongod");
  assert.equal(full.mongorestore, "/bin/mongorestore");
  assert.equal(full.deadlineMinutes, 30);
  assert.equal(full.workDir, "/w", "a real day's dbpath can be put on a large volume");
});

test("the CLI refuses a missing flag, an unknown flag, a server database and a bad deadline", () => {
  const base = ["--seed", "s", "--oplog", "o", "--db", "gogocash", "--out", "r"];
  const refused: string[][] = [
    [],
    base.slice(2),
    ["--seed", "s", "--oplog", "o", "--out", "r"],
    ["--seed", "s", "--oplog", "o", "--db", "gogocash"],
    [...base, "--pg-url", "postgresql://u@h/d"],
    [...base, "--seed"],
    ["--seed", "s", "--oplog", "o", "--db", "admin", "--out", "r"],
    ["--seed", "s", "--oplog", "o", "--db", "local", "--out", "r"],
    ["--seed", "s", "--oplog", "o", "--db", "bad name", "--out", "r"],
    [...base, "--deadline-minutes", "0"],
    [...base, "--deadline-minutes", "1.5"],
    [...base, "--seed", "again"],
  ];
  for (const argv of refused) {
    assert.throws(() => parseSpikeArgs(argv), SpikeUsageError, argv.join(" "));
  }
  try {
    parseSpikeArgs([...base, "--pg-url", "postgresql://u:pw@h/d"]);
  } catch (error) {
    assert.ok(error instanceof SpikeUsageError);
    assert.doesNotMatch(error.message, /pw@|postgresql:/, "a refusal never echoes an argument value");
  }
});

// ------------------------------------------------------------------ refusals before the replay

/** The bridge's config reads this; the SQL goes to PGlite (as the bridge's stage-child does). */
const CONFIG_PG_URL = "postgresql://bridge_rw@127.0.0.1:5432/gogocash?sslmode=verify-full";

/** A seed archive and an empty oplog slice: the inputs a refused run reads before anything starts. */
function inputs(dir: string): { seedArchive: string; oplogFile: string } {
  const seedArchive = join(dir, "seed.archive");
  const oplogFile = join(dir, "oplog.bson");
  writeFileSync(seedArchive, Buffer.alloc(64));
  writeFileSync(oplogFile, Buffer.alloc(0));
  return { seedArchive, oplogFile };
}

const runDirs = (dir: string) => readdirSync(dir).filter((name) => name.startsWith("raw-zone-spike-"));

test("a target that already holds a schema the spike would create is refused before mongod starts", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "raw-zone-spike-unit-"));
  try {
    // identity is a domain schema of a code contract; raw and sync are the bridge's.
    for (const ddl of ["CREATE SCHEMA identity", "CREATE SCHEMA raw", "CREATE SCHEMA sync"]) {
      const pg = new PGlite();
      try {
        await pg.exec(ddl);
        const report = await runRawZoneSpike({
          ...inputs(tmp),
          database: "gogocash",
          // Never started: a refused target stops the run first.
          mongod: join(tmp, "no-such-mongod"),
          mongorestore: join(tmp, "no-such-mongorestore"),
          targets: { pgUrl: CONFIG_PG_URL, bridge: () => assert.fail("no bridge command runs"), sql: pgliteSqlClient(pg) },
          tmpRoot: tmp,
          log: () => undefined,
          now: () => NOW,
        });
        assert.equal(report.status, "FAIL", ddl);
        assert.equal(report.failure, "target-not-empty", ddl);
        assert.deepEqual(report.bridge, { init_exit: null, run_exit: null, state: null, reason: null, end_reached: false });
        assert.equal(report.seed, null);
        assert.equal(report.pg, null);
        assert.equal(report.input.seed_archive_bytes, 64);
        assert.equal(report.input.oplog_entries, 0);
        assert.ok(report.input.contracts > 0, "the code contracts were read");
        assertSpikeReportValueFree(JSON.parse(JSON.stringify(report)));
      } finally {
        await pg.close();
      }
    }
    assert.deepEqual(runDirs(tmp), [], "the run's temporary directory is removed");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("a mongod that cannot start fails at once, not after the driver's 60 s server selection", { timeout: 30_000 }, async () => {
  const tmp = mkdtempSync(join(tmpdir(), "raw-zone-spike-unit-"));
  try {
    const missing = await startMongod({ binary: join(tmp, "no-such-mongod"), dir: join(tmp, "a") }).then(
      () => assert.fail("a missing binary must not start"),
      (error: unknown) => error,
    );
    assert.ok(missing instanceof SpikeStepError);
    assert.equal(missing.code, "mongod-not-started");
    // A binary that exits at once (bad options, a port taken, a dbpath it cannot lock).
    const exited = await startMongod({ binary: "/usr/bin/false", dir: join(tmp, "b") }).then(
      () => assert.fail("an exited mongod must not start"),
      (error: unknown) => error,
    );
    assert.ok(exited instanceof SpikeStepError);
    assert.equal(exited.code, "mongod-exited");

    // Through the harness: an empty target passes its check, and the run reports the code and touches nothing.
    const pg = new PGlite();
    try {
      const report = await runRawZoneSpike({
        ...inputs(tmp),
        database: "gogocash",
        mongod: join(tmp, "no-such-mongod"),
        mongorestore: join(tmp, "no-such-mongorestore"),
        targets: { pgUrl: CONFIG_PG_URL, bridge: () => assert.fail("no bridge command runs"), sql: pgliteSqlClient(pg) },
        tmpRoot: tmp,
        log: () => undefined,
        now: () => NOW,
      });
      assert.equal(report.failure, "mongod-not-started");
      const { rows } = await pg.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_namespace WHERE nspname IN ('sync', 'raw', 'identity')");
      assert.equal(rows[0]!.n, 0, "nothing was created in the target");
    } finally {
      await pg.close();
    }
    assert.deepEqual(runDirs(tmp), [], "the run's temporary directory is removed");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ CLI

interface CliRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly calls: { args: SpikeArgs; pgUrl: string }[];
}

async function cli(argv: readonly string[], env: Record<string, string>, report?: RawZoneSpikeReport): Promise<CliRun> {
  let stdout = "";
  let stderr = "";
  const calls: { args: SpikeArgs; pgUrl: string }[] = [];
  const code = await spikeCli(argv, {
    env,
    stdout: { write: (chunk: string) => (stdout += chunk) },
    stderr: { write: (chunk: string) => (stderr += chunk) },
    run: async (args, pgUrl) => {
      calls.push({ args, pgUrl });
      return report ?? assert.fail("the spike must not run");
    },
  });
  return { code, stdout, stderr, calls };
}

const SECRET = "hunter2-raw-zone-secret";
const GOOD_URL = `postgresql://bridge_rw:${SECRET}@spike-branch.example.com:5432/spike?sslmode=verify-full`;

test("the CLI refuses without RAW_ZONE_SPIKE_PG_URL, with a URL the bridge would refuse, and over an existing report", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "raw-zone-spike-cli-"));
  try {
    const out = join(tmp, "report.json");
    const argv = ["--seed", join(tmp, "seed"), "--oplog", join(tmp, "oplog"), "--db", "gogocash", "--out", out];

    const usage = await cli(["--seed"], { RAW_ZONE_SPIKE_PG_URL: GOOD_URL });
    assert.equal(usage.code, 2);
    assert.match(usage.stderr, /usage: cli\.ts/);

    const unset = await cli(argv, {});
    assert.equal(unset.code, 2);
    assert.match(unset.stderr, /RAW_ZONE_SPIKE_PG_URL is not set/);

    // The bridge's own URL rules apply before any connection: verify-full, one direct host, no pooler.
    for (const [url, code] of [
      [`postgresql://bridge_rw:${SECRET}@spike-branch.example.com:5432/spike?sslmode=disable`, "PG_URL_SSLMODE"],
      [`postgresql://bridge_rw:${SECRET}@spike-branch.example.com:6432/spike?sslmode=verify-full`, "PG_URL_POOLER"],
      [`postgresql://bridge_rw:${SECRET}@spike-branch.example.com:5432/?sslmode=verify-full`, "PG_URL_INVALID"],
    ] as const) {
      const refused = await cli(argv, { RAW_ZONE_SPIKE_PG_URL: url });
      assert.equal(refused.code, 2, code);
      assert.ok(refused.stderr.includes(code), code);
      assert.ok(!refused.stderr.includes(SECRET) && !refused.stderr.includes("spike-branch"), "a refusal never echoes the URL");
    }
    const tlsOff = await cli(argv, { RAW_ZONE_SPIKE_PG_URL: GOOD_URL, NODE_TLS_REJECT_UNAUTHORIZED: "0" });
    assert.equal(tlsOff.code, 2);
    assert.ok(tlsOff.stderr.includes("PG_TLS_VERIFY_DISABLED"));

    writeFileSync(out, "earlier report\n");
    const existing = await cli(argv, { RAW_ZONE_SPIKE_PG_URL: GOOD_URL });
    assert.equal(existing.code, 2);
    assert.match(existing.stderr, /already exists/);
    assert.equal(readFileSync(out, "utf8"), "earlier report\n", "a report is never overwritten");

    for (const run of [usage, unset, tlsOff, existing]) assert.deepEqual(run.calls, []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("the CLI writes the report once with mode 0600, prints a value-free line and exits 0 for PASS, 1 for FAIL", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "raw-zone-spike-cli-"));
  try {
    const argvFor = (out: string) => ["--seed", join(tmp, "seed"), "--oplog", join(tmp, "oplog"), "--db", "gogocash", "--out", out];
    const passOut = join(tmp, "pass.json");
    const pass = buildSpikeReport(measurements(), NOW);
    const passed = await cli(argvFor(passOut), { RAW_ZONE_SPIKE_PG_URL: GOOD_URL }, pass);
    assert.equal(passed.code, 0);
    assert.equal(passed.calls.length, 1);
    assert.equal(passed.calls[0]!.pgUrl, GOOD_URL);
    assert.equal(passed.calls[0]!.args.database, "gogocash");
    assert.equal(readFileSync(passOut, "utf8"), `${JSON.stringify(pass, null, 2)}\n`);
    assert.equal(statSync(passOut).mode & 0o777, 0o600);
    assert.match(passed.stdout, /raw-zone-spike\/v1 PASS: 5 groups, apply p99 21 ms/);
    for (const text of [passed.stdout, passed.stderr]) assert.ok(!text.includes(SECRET) && !text.includes("spike-branch"));

    const failOut = join(tmp, "fail.json");
    const fail = buildSpikeReport(measurements({ oracle: { collections: 3, compared: 13, diffs: 0, missing: 1, extra: 0 } }), NOW);
    const failed = await cli(argvFor(failOut), { RAW_ZONE_SPIKE_PG_URL: GOOD_URL }, fail);
    assert.equal(failed.code, 1);
    assert.ok(existsSync(failOut), "a FAIL report is written too");
    assert.match(failed.stdout, /raw-zone-spike\/v1 FAIL \(oracle-mismatch\)/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------------ image and bake target

const REPO = new URL("../../../", import.meta.url);
const readRepo = (path: string) => readFileSync(new URL(path, REPO), "utf8");
const SPIKE_DOCKERFILE = "apps/migration-loader/spike/raw-zone/Dockerfile";
const SPIKE_WORKSPACES = ["@gogocash/migration-loader", "@gogocash/sync-bridge", "@gogocash/data-model", "@gogocash/db"];

/** Dockerfile instructions in order, continuation lines joined and comment lines dropped, as Docker parses them. */
function instructions(source: string): { op: string; args: string }[] {
  const out: { op: string; args: string }[] = [];
  let pending = "";
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("#") || (pending === "" && line === "")) continue;
    const continued = line.endsWith("\\");
    pending += `${continued ? line.slice(0, -1) : line} `;
    if (continued) continue;
    const text = pending.trim();
    pending = "";
    const at = text.search(/\s/);
    out.push({ op: (at === -1 ? text : text.slice(0, at)).toUpperCase(), args: at === -1 ? "" : text.slice(at + 1).trim() });
  }
  assert.equal(pending, "", "the Dockerfile must not end inside a continuation");
  return out;
}

const fromImage = (args: string) => args.split(/\s+/).filter((part) => !part.startsWith("--"))[0]!;
const workspacesOf = (command: string, tool: RegExp) => {
  const at = command.search(tool);
  assert.notEqual(at, -1);
  const rest = command.slice(at).split("&&")[0]!;
  return [...rest.matchAll(/--workspace (\S+)/g)].map((match) => match[1]!).sort();
};

test("the spike image pins its bases, installs the loader and bridge closure without scripts, and runs the CLI", () => {
  const source = readRepo(SPIKE_DOCKERFILE);
  const list = instructions(source);
  const froms = list.filter((item) => item.op === "FROM");
  assert.equal(froms.length, 2, "a build stage and the runtime");
  for (const { args } of froms) assert.match(fromImage(args), /^[a-z0-9._/-]+:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}$/);
  assert.doesNotMatch(source, /^#\s*syntax\s*=/im, "no unpinned dockerfile frontend");
  assert.equal(list.filter((item) => item.op === "ADD").length, 0, "COPY only");
  assert.ok(!list.some((item) => /\b(?:curl|wget)\b/.test(item.args)), "nothing is downloaded");

  // The same bases as the rehearsal image: its node stage and its mongo runtime (mongod and mongorestore).
  const loader = instructions(readRepo("apps/migration-loader/Dockerfile")).filter((item) => item.op === "FROM").map((item) => fromImage(item.args));
  assert.equal(fromImage(froms[0]!.args), loader[0]);
  assert.equal(fromImage(froms[1]!.args), loader.at(-1));

  const runtimeAt = list.indexOf(froms[1]!);
  const build = list.slice(0, runtimeAt);
  const runtime = list.slice(runtimeAt);
  const ci = build.filter((item) => item.op === "RUN" && /\bnpm ci\b/.test(item.args));
  assert.equal(ci.length, 1, "exactly one npm ci");
  assert.match(ci[0]!.args, /npm ci --ignore-scripts --omit=dev --no-audit --no-fund\b/);
  assert.deepEqual(workspacesOf(ci[0]!.args, /npm ci/), [...SPIKE_WORKSPACES].sort());
  assert.deepEqual(workspacesOf(ci[0]!.args, /install-closure\.mjs/), [...SPIKE_WORKSPACES].sort(), "the closure check covers the same set");
  // npm ci reads the whole lockfile: every workspace manifest must be there.
  const lock = JSON.parse(readRepo("package-lock.json")) as { packages: Record<string, { link?: boolean }> };
  const workspaces = Object.keys(lock.packages).filter((path) => path !== "" && !path.includes("node_modules"));
  const copied = new Set(build.filter((item) => item.op === "COPY").map((item) => item.args.split(/\s+/)[0]));
  for (const workspace of workspaces) assert.ok(copied.has(`${workspace}/package.json`), `the build stage copies ${workspace}/package.json`);
  assert.equal(runtime.filter((item) => item.op === "RUN" && /\bnpm\b/.test(item.args)).length, 0, "the runtime runs no npm");

  const runtimeCopies = runtime.filter((item) => item.op === "COPY" && !item.args.startsWith("--from=")).map((item) => item.args.split(/\s+/)[0]);
  for (const path of ["apps/migration-loader/spike/raw-zone", "apps/sync-bridge/src", "packages/db/ddl", "packages/db/contracts/code"]) {
    assert.ok(runtimeCopies.includes(path), `the runtime copies ${path}`);
  }
  assert.ok(!runtimeCopies.includes("apps/migration-loader") && !runtimeCopies.includes("apps/migration-loader/src"), "the spike image carries the spike, not the loader");
  assert.ok(!list.some((item) => (item.op === "ENV" || item.op === "ARG") && /PG_URL|PASSWORD|SECRET|TOKEN/i.test(item.args)), "no credential is baked in");
  assert.deepEqual(runtime.filter((item) => item.op === "USER").map((item) => item.args), ["mongodb:mongodb"]);
  assert.deepEqual(runtime.filter((item) => item.op === "ENTRYPOINT").map((item) => item.args), ['["node", "/app/apps/migration-loader/spike/raw-zone/cli.ts"]']);

  // The rehearsal image's install closure is unchanged: it never installs the bridge's driver.
  const loaderCi = instructions(readRepo("apps/migration-loader/Dockerfile")).find((item) => item.op === "RUN" && /\bnpm ci\b/.test(item.args));
  assert.ok(loaderCi !== undefined && !loaderCi.args.includes("@gogocash/sync-bridge"));
});

test("the spike image is its own bake target, in no group, pushed nowhere", () => {
  const bake = readRepo("docker-bake.hcl");
  const block = /^target "migration-loader-spike" \{\n([\s\S]*?)^\}/m.exec(bake);
  assert.ok(block, 'docker-bake.hcl declares target "migration-loader-spike"');
  const body = block[1]!;
  assert.match(body, /^\s+context\s+= "\."$/m);
  assert.match(body, new RegExp(`^\\s+dockerfile\\s+= "${SPIKE_DOCKERFILE.replaceAll("/", "\\/")}"$`, "m"));
  assert.match(body, /^\s+platforms\s+= \["linux\/amd64"\]$/m);
  assert.match(body, /^\s+tags\s+= \["gogocash-migration-loader-spike-depot"\]$/m);
  assert.doesNotMatch(body, /ghcr|GHCR_PREFIX|inherits|secret|args|output/i);
  for (const group of bake.matchAll(/^group "([^"]+)" \{\n([\s\S]*?)^\}/gm)) {
    assert.doesNotMatch(group[2]!, /"migration-loader-spike"/, `the spike must not be in group ${group[1]}`);
  }
  const code = bake
    .replace(block[0], "")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
  assert.doesNotMatch(code, /migration-loader-spike|spike\/raw-zone/, "nothing else names the spike target");
  for (const file of [".depot/workflows/images.yml", ".depot/workflows/docker-cache.yml", ".depot/workflows/migration-image-publish.yml"]) {
    assert.doesNotMatch(readRepo(file), /migration-loader-spike/, `${file} must not build or publish the spike`);
  }
});
