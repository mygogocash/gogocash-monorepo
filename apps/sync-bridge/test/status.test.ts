// `sync-bridge status` and `init --archive-meta -` (#3020; runbook sections
// 6.1 and 8): the report, the two waits and their exits through runStatus()
// with fake ports; the source probe over fake stream batches; the checkpoint
// read on PGlite; the archive-meta input from stdin, through main() too; and
// the real bin/sync-bridge.ts dispatch. Every credential, host and resume
// token here is a sentinel that must never reach stdout or stderr.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { PGlite } from "@electric-sql/pglite";

import type { OplogTs } from "../../../packages/data-model/src/archive/oplog.ts";
import type { StreamBatch, StreamOptions, StreamStart } from "../src/capture/stream.ts";
import { EXIT, main, type Ports } from "../src/main.ts";
import { SqlError } from "../src/sql/client.ts";
import { applySyncSchema, createCheckpointStore, StoreError, tsToInt64 } from "../src/state/store.ts";
import { archiveMetaDigestLine, archiveMetaInput } from "../src/status/archive-meta-input.ts";
import { probeSource, readCheckpoint } from "../src/status/ports.ts";
import { runStatus, STATUS_EXIT, type CheckpointSnapshot, type SourceVerdict, type StatusDeps, type StatusPorts } from "../src/status/status.ts";
import { event, raw, SENTINEL_ID, SENTINEL_VALUE } from "./support/events.ts";
import { pgliteSqlClient } from "./support/pglite.ts";

const PASSWORD = "Sentinel-Pa55word";
const HOST = "sentinel-host.internal";
const ENV = {
  SYNC_BRIDGE_MONGO_URI: `mongodb://bridge_cdc:${PASSWORD}@${HOST}:27017/gogocash?replicaSet=rs0`,
  SYNC_BRIDGE_PG_URL: `postgresql://bridge_rw:${PASSWORD}@${HOST}:5432/gogocash?sslmode=verify-full`,
};
/** The stored resume token embeds document ids: never printed, in any encoding. */
const TOKEN_TEXT = "sentinel-token-doc-id";
const TOKEN = new TextEncoder().encode(TOKEN_TEXT);
const SENTINELS = [
  PASSWORD,
  HOST,
  "bridge_cdc",
  "bridge_rw",
  TOKEN_TEXT,
  Buffer.from(TOKEN).toString("hex"),
  Buffer.from(TOKEN).toString("base64"),
  SENTINEL_ID,
  SENTINEL_VALUE,
];

function assertValueFree(text: string): void {
  for (const sentinel of SENTINELS) assert.ok(!text.includes(sentinel), `the output must not carry ${sentinel.slice(0, 12)}...`);
}

const START_AT: OplogTs = { t: 1_700_000_000, i: 3 };
const T0: OplogTs = { t: 1_700_000_100, i: 7 };
const CHECKPOINT_CT: OplogTs = { t: 1_700_000_500, i: 2 };
const COMMITTED_AT = new Date(1_700_000_501_000);
/** The run's clock: 42 s after the checkpoint's clusterTime. */
const NOW_MS = 1_700_000_542_000;

function snapshot(over: Partial<CheckpointSnapshot> = {}): CheckpointSnapshot {
  return {
    state: "STREAMING",
    reason: null,
    haltKind: null,
    writerEpoch: 3n,
    startMode: "archive-oplog",
    startAt: START_AT,
    t0: T0,
    token: TOKEN,
    last: { seq: 41n, clusterTime: CHECKPOINT_CT, committedAt: COMMITTED_AT },
    routeCStaleSince: null,
    streamCounts: { namespaces: 3n, insert: 100n, update: 15n, replace: 0n, delete: 5n },
    ...over,
  };
}

const pending = (operationTime: OplogTs, firstPending: OplogTs): SourceVerdict => ({ kind: "pending", operationTime, firstPending });
const caughtUp = (operationTime: OplogTs, scannedTo: OplogTs): SourceVerdict => ({ kind: "caught-up", operationTime, scannedTo });
/** A pending verdict `lag` seconds behind operationTime. */
const behind = (lag: number): SourceVerdict => pending({ t: 1_700_000_530, i: 1 }, { t: 1_700_000_530 - lag, i: 1 });

type Read = CheckpointSnapshot | null | { readonly throws: unknown };

interface Options {
  /** What each read returns, in order; the last repeats. */
  readonly reads?: readonly Read[];
  /** What each probe returns, in order; the last repeats. */
  readonly verdicts?: readonly SourceVerdict[];
  readonly connectThrows?: unknown;
  readonly pollMs?: number;
}

function pick<T>(list: readonly T[], index: number): T {
  return list[Math.min(index, list.length - 1)]!;
}

function harness(options: Options = {}) {
  const reads = options.reads ?? [snapshot()];
  const verdicts = options.verdicts ?? [caughtUp({ t: 1_700_000_530, i: 1 }, { t: 1_700_000_530, i: 1 })];
  let clock = NOW_MS;
  const state = { stdout: "", stderr: "", reads: 0, connects: 0, closes: 0, sleeps: [] as number[], probes: [] as StreamStart[] };
  const ports: StatusPorts = {
    readCheckpoint: async () => {
      const next = pick(reads, state.reads);
      state.reads += 1;
      if (next !== null && "throws" in next) throw next.throws;
      return next;
    },
    probeSource: async (start) => {
      state.probes.push(start);
      return pick(verdicts, state.probes.length - 1);
    },
    close: async () => {
      state.closes += 1;
    },
  };
  const deps: StatusDeps = {
    env: ENV,
    stdout: { write: (chunk: string) => (state.stdout += chunk) },
    stderr: { write: (chunk: string) => (state.stderr += chunk) },
    now: () => new Date(clock),
    sleep: async (ms) => {
      state.sleeps.push(ms);
      clock += ms;
    },
    connect: async () => {
      state.connects += 1;
      if (options.connectThrows !== undefined) throw options.connectThrows;
      return ports;
    },
    pollMs: options.pollMs ?? 5_000,
  };
  return { deps, state, run: (argv: readonly string[]) => runStatus(argv, deps) };
}

const lines = (text: string) => text.split("\n").filter(Boolean);

test("status prints a value-free report: state, halt, writer epoch, the checkpoint and its age, the lag, the Route C mark and the stream counts", async () => {
  const h = harness({ verdicts: [pending({ t: 1_700_000_530, i: 1 }, { t: 1_700_000_505, i: 1 })] });
  assert.equal(await h.run(["status"]), STATUS_EXIT.OK);
  assert.deepEqual(lines(h.state.stdout), [
    "sync-bridge: status: STREAMING, writer epoch 3, start mode archive-oplog (start Timestamp(1700000000, 3), T0 Timestamp(1700000100, 7))",
    "sync-bridge: halt: none",
    `sync-bridge: checkpoint: Timestamp(1700000500, 2), 42 s old, committed at ${COMMITTED_AT.toISOString()}, history seq 41`,
    "sync-bridge: lag: 25 s behind operationTime Timestamp(1700000530, 1); the first change event after the checkpoint is at Timestamp(1700000505, 1)",
    "sync-bridge: route C stale: no",
    "sync-bridge: stream counts: 120 events in 3 namespaces (insert 100, update 15, replace 0, delete 5)",
  ]);
  assert.equal(h.state.stderr, "");
  // One read, one probe after the stored token, no sleep, closed once.
  assert.deepEqual(h.state.probes, [{ kind: "resume", token: TOKEN }]);
  assert.deepEqual([h.state.reads, h.state.sleeps.length, h.state.closes], [1, 0, 1]);
  assertValueFree(h.state.stdout + h.state.stderr);
});

test("status --json prints one JSON object with the same fields, and nothing else on stdout", async () => {
  const h = harness({ verdicts: [pending({ t: 1_700_000_530, i: 1 }, { t: 1_700_000_505, i: 1 })] });
  assert.equal(await h.run(["status", "--json"]), STATUS_EXIT.OK);
  assert.equal(lines(h.state.stdout).length, 1);
  assert.deepEqual(JSON.parse(h.state.stdout), {
    schema: "sync-bridge-status/v1",
    state: "STREAMING",
    reason: null,
    halt_kind: null,
    writer_epoch: 3,
    start_mode: "archive-oplog",
    start_at: START_AT,
    t0: T0,
    checkpoint: { cluster_time: CHECKPOINT_CT, age_seconds: 42, committed_at: COMMITTED_AT.toISOString(), history_seq: 41 },
    source: {
      operation_time: { t: 1_700_000_530, i: 1 },
      lag_seconds: 25,
      first_pending: { t: 1_700_000_505, i: 1 },
      scanned_to: null,
      code: null,
    },
    route_c_stale_since: null,
    stream_counts: { events: 120, namespaces: 3, insert: 100, update: 15, replace: 0, delete: 5 },
  });
  assert.equal(h.state.stderr, "");
  assertValueFree(h.state.stdout);
});

test("caught up, the lag is 0 s and the report names how far the source was read; before the first group the probe starts just after T0", async () => {
  const fresh = harness({
    reads: [snapshot({ token: null, last: null, streamCounts: { namespaces: 0n, insert: 0n, update: 0n, replace: 0n, delete: 0n } })],
    verdicts: [caughtUp({ t: 1_700_000_530, i: 4 }, { t: 1_700_000_530, i: 3 })],
  });
  assert.equal(await fresh.run(["status"]), STATUS_EXIT.OK);
  assert.deepEqual(fresh.state.probes, [{ kind: "archive", startAt: { t: T0.t, i: T0.i + 1 } }]);
  const out = lines(fresh.state.stdout);
  assert.equal(out[2], "sync-bridge: checkpoint: no group committed yet");
  assert.equal(out[3], "sync-bridge: lag: 0 s (operationTime Timestamp(1700000530, 4)); no change event after the checkpoint up to Timestamp(1700000530, 3)");
  assert.equal(out[5], "sync-bridge: stream counts: 0 events in 0 namespaces (insert 0, update 0, replace 0, delete 0)");

  const json = harness({ reads: [snapshot({ token: null, last: null })], verdicts: [caughtUp({ t: 1_700_000_530, i: 4 }, { t: 1_700_000_530, i: 3 })] });
  assert.equal(await json.run(["status", "--json"]), STATUS_EXIT.OK);
  const report = JSON.parse(json.state.stdout);
  assert.deepEqual(report.checkpoint, { cluster_time: null, age_seconds: null, committed_at: null, history_seq: null });
  assert.deepEqual(report.source, {
    operation_time: { t: 1_700_000_530, i: 4 },
    lag_seconds: 0,
    first_pending: null,
    scanned_to: { t: 1_700_000_530, i: 3 },
    code: null,
  });

  // A T0 at the last increment of its second rolls over to the next second.
  const edge = harness({ reads: [snapshot({ token: null, last: null, t0: { t: 1_700_000_100, i: 0xffff_ffff } })] });
  assert.equal(await edge.run(["status"]), STATUS_EXIT.OK);
  assert.deepEqual(edge.state.probes, [{ kind: "archive", startAt: { t: 1_700_000_101, i: 0 } }]);
});

test("a source status cannot read is reported by its code with the lag unknown; plain status still exits 0", async () => {
  const h = harness({ verdicts: [{ kind: "unknown", code: "network-error" }] });
  assert.equal(await h.run(["status"]), STATUS_EXIT.OK);
  assert.equal(lines(h.state.stdout)[3], "sync-bridge: lag: unknown (network-error); status could not read the source's position");
  const json = harness({ verdicts: [{ kind: "unknown", code: "ChangeStreamHistoryLost" }] });
  assert.equal(await json.run(["status", "--json"]), STATUS_EXIT.OK);
  assert.deepEqual(JSON.parse(json.state.stdout).source, {
    operation_time: null,
    lag_seconds: null,
    first_pending: null,
    scanned_to: null,
    code: "ChangeStreamHistoryLost",
  });
  // A code that could carry a value is never printed.
  const odd = harness({ verdicts: [{ kind: "unknown", code: `E11000 ${SENTINEL_VALUE}` }] });
  assert.equal(await odd.run(["status"]), STATUS_EXIT.OK);
  assert.match(lines(odd.state.stdout)[3]!, /lag: unknown \(unexpected-error\)/);
  assertValueFree(odd.state.stdout);
});

test("HALTED and RESEED_REQUIRED stores are reported with their code, kind and Route C mark; plain status exits 0", async () => {
  const staleSince = new Date(1_700_000_520_000);
  const halted = harness({ reads: [snapshot({ state: "HALTED", reason: "src-ts-regressed", haltKind: "apply" })] });
  assert.equal(await halted.run(["status"]), STATUS_EXIT.OK);
  assert.match(halted.state.stdout, /^sync-bridge: status: HALTED, writer epoch 3,/m);
  assert.match(halted.state.stdout, /^sync-bridge: halt: HALTED with src-ts-regressed \(kind apply\)$/m);

  const unrecorded = harness({ reads: [snapshot({ state: "HALTED", reason: "network-error", haltKind: null })] });
  assert.equal(await unrecorded.run(["status"]), STATUS_EXIT.OK);
  assert.match(unrecorded.state.stdout, /^sync-bridge: halt: HALTED with network-error \(kind not recorded\)$/m);

  const reseed = harness({ reads: [snapshot({ state: "RESEED_REQUIRED", reason: "ChangeStreamHistoryLost", routeCStaleSince: staleSince })] });
  assert.equal(await reseed.run(["status"]), STATUS_EXIT.OK);
  assert.match(reseed.state.stdout, /^sync-bridge: halt: RESEED_REQUIRED with ChangeStreamHistoryLost$/m);
  assert.match(reseed.state.stdout, new RegExp(`^sync-bridge: route C stale: since ${staleSince.toISOString()}$`, "m"));

  const json = harness({ reads: [snapshot({ state: "RESEED_REQUIRED", reason: "ChangeStreamHistoryLost", routeCStaleSince: staleSince })] });
  assert.equal(await json.run(["status", "--json"]), STATUS_EXIT.OK);
  const report = JSON.parse(json.state.stdout);
  assert.deepEqual([report.state, report.reason, report.halt_kind, report.route_c_stale_since], [
    "RESEED_REQUIRED",
    "ChangeStreamHistoryLost",
    null,
    staleSince.toISOString(),
  ]);

  // A stored reason that is not a code is never printed.
  const odd = harness({ reads: [snapshot({ state: "HALTED", reason: `bad ${SENTINEL_VALUE}`, haltKind: "unexpected" })] });
  assert.equal(await odd.run(["status"]), STATUS_EXIT.OK);
  assert.match(odd.state.stdout, /^sync-bridge: halt: HALTED with \(reason not printable\) \(kind unexpected\)$/m);
  const oddJson = harness({ reads: [snapshot({ state: "HALTED", reason: `bad ${SENTINEL_VALUE}`, haltKind: "unexpected" })] });
  assert.equal(await oddJson.run(["status", "--json"]), STATUS_EXIT.OK);
  assert.equal(JSON.parse(oddJson.state.stdout).reason, "(reason not printable)");
  assertValueFree(odd.state.stdout + oddJson.state.stdout);
});

test("before init status exits 5; a store it cannot read exits 4; neither probes the source, and every line is value-free", async () => {
  const cases: Array<[Read | "connect", number, RegExp]> = [
    [null, STATUS_EXIT.NOT_INITIALISED, /^sync-bridge: not initialised: run `sync-bridge init --archive-meta <path\|->` first$/m],
    [{ throws: new SqlError("42P01") }, STATUS_EXIT.NOT_INITIALISED, /^sync-bridge: not initialised for this bridge \(SqlError 42P01\): /m],
    [{ throws: new SqlError("42703") }, STATUS_EXIT.NOT_INITIALISED, /^sync-bridge: not initialised for this bridge \(SqlError 42703\): /m],
    [{ throws: new SqlError(null, "ECONNREFUSED") }, STATUS_EXIT.HALTED, /^sync-bridge: could not read the checkpoint \(SqlError ECONNREFUSED\); status writes nothing$/m],
    [{ throws: new SqlError("28P01") }, STATUS_EXIT.HALTED, /^sync-bridge: could not read the checkpoint \(SqlError 28P01\); status writes nothing$/m],
    [{ throws: new StoreError("bad-row") }, STATUS_EXIT.HALTED, /^sync-bridge: could not read the checkpoint \(StoreError bad-row\); status writes nothing$/m],
    [{ throws: Object.assign(new Error(`${PASSWORD}@${HOST}`), { name: "TypeError" }) }, STATUS_EXIT.HALTED, /could not read the checkpoint \(TypeError\)/],
    ["connect", STATUS_EXIT.HALTED, /^sync-bridge: could not prepare the targets \(MongoParseError\); nothing was read$/m],
  ];
  for (const [read, code, line] of cases) {
    const h = harness(
      read === "connect"
        ? { connectThrows: Object.assign(new Error(`${PASSWORD}@${HOST}`), { name: "MongoParseError" }) }
        : { reads: [read] },
    );
    assert.equal(await h.run(["status"]), code, String(line));
    assert.match(h.state.stderr, line);
    assert.equal(h.state.stdout, "");
    assert.deepEqual(h.state.probes, []);
    assert.equal(h.state.closes, read === "connect" ? 0 : 1);
    assertValueFree(h.state.stderr);
  }
});

test("usage refusals exit 2 before anything connects, never echoing a value", async () => {
  for (const argv of [
    ["status", "--wait-lag-zero"],
    ["status", "--timeout", "5"],
    ["status", "--wait-past", PASSWORD, "--timeout", "5"],
    ["status", ENV.SYNC_BRIDGE_PG_URL],
  ]) {
    const h = harness();
    assert.equal(await h.run(argv), STATUS_EXIT.USAGE, JSON.stringify(argv));
    assert.match(h.state.stderr, /^sync-bridge: USAGE: /);
    assert.equal(h.state.connects, 0);
    assertValueFree(h.state.stderr);
  }
  const noEnv = harness();
  assert.equal(await runStatus(["status"], { ...noEnv.deps, env: {} }), STATUS_EXIT.USAGE);
  assert.match(noEnv.state.stderr, /^sync-bridge: MONGO_URI_MISSING: /);
});

test("--wait-lag-zero polls until the lag is 0 s, then prints the report and exits 0; progress goes to stderr once a minute", async () => {
  const quick = harness({ verdicts: [behind(30), behind(5), caughtUp({ t: 1_700_000_531, i: 1 }, { t: 1_700_000_531, i: 1 })] });
  assert.equal(await quick.run(["status", "--wait-lag-zero", "--timeout", "600"]), STATUS_EXIT.OK);
  assert.deepEqual(quick.state.sleeps, [5_000, 5_000]);
  assert.deepEqual([quick.state.reads, quick.state.probes.length, quick.state.closes], [3, 3, 1]);
  assert.deepEqual(lines(quick.state.stderr), ["sync-bridge: waiting (0 s of 600 s): lag 30 s"]);
  const out = lines(quick.state.stdout);
  assert.equal(out.length, 7);
  assert.match(out[3]!, /^sync-bridge: lag: 0 s /);
  assert.equal(out[6], "sync-bridge: wait met: the lag is 0 s");

  // 25 polls 5 s apart: a progress line at 0 s, 60 s and 120 s only.
  const slow = harness({ verdicts: [...Array<SourceVerdict>(25).fill(behind(9)), caughtUp({ t: 1_700_000_531, i: 1 }, { t: 1_700_000_531, i: 1 })] });
  assert.equal(await slow.run(["status", "--wait-lag-zero", "--timeout", "600"]), STATUS_EXIT.OK);
  assert.deepEqual(lines(slow.state.stderr), [
    "sync-bridge: waiting (0 s of 600 s): lag 9 s",
    "sync-bridge: waiting (60 s of 600 s): lag 9 s",
    "sync-bridge: waiting (120 s of 600 s): lag 9 s",
  ]);

  // An unknown lag is not 0: the wait goes on until the source is read.
  const unknown = harness({ verdicts: [{ kind: "unknown", code: "network-error" }, caughtUp({ t: 1_700_000_531, i: 1 }, { t: 1_700_000_531, i: 1 })] });
  assert.equal(await unknown.run(["status", "--wait-lag-zero", "--timeout", "60"]), STATUS_EXIT.OK);
  assert.deepEqual(lines(unknown.state.stderr), ["sync-bridge: waiting (0 s of 60 s): lag unknown (network-error)"]);
  assert.equal(unknown.state.probes.length, 2);
});

test("--wait-lag-zero --json prints only the final JSON object on stdout, with the wait's outcome", async () => {
  const h = harness({ verdicts: [behind(30), caughtUp({ t: 1_700_000_531, i: 1 }, { t: 1_700_000_531, i: 1 })] });
  assert.equal(await h.run(["status", "--json", "--wait-lag-zero", "--timeout", "60"]), STATUS_EXIT.OK);
  assert.equal(lines(h.state.stdout).length, 1);
  const report = JSON.parse(h.state.stdout);
  assert.equal(report.source.lag_seconds, 0);
  assert.deepEqual(report.wait, { lag_zero: true, past: null, past_reached: null, timeout_seconds: 60, outcome: "met" });
  assert.deepEqual(lines(h.state.stderr), ["sync-bridge: waiting (0 s of 60 s): lag 30 s", "sync-bridge: wait met: the lag is 0 s"]);
});

test("a wait that does not hold before --timeout exits 7 with the last report, after a last read at the deadline", async () => {
  const h = harness({ verdicts: [behind(30)] });
  assert.equal(await h.run(["status", "--wait-lag-zero", "--timeout", "12"]), STATUS_EXIT.TIMED_OUT);
  assert.equal(STATUS_EXIT.TIMED_OUT, 7);
  // Reads at 0, 5, 10 and 12 s.
  assert.deepEqual(h.state.sleeps, [5_000, 5_000, 2_000]);
  assert.equal(h.state.reads, 4);
  assert.equal(h.state.closes, 1);
  assert.match(h.state.stdout, /^sync-bridge: lag: 30 s behind operationTime/m);
  assert.match(h.state.stderr, /^sync-bridge: timed out after 12 s waiting until the lag is 0 s$/m);

  const json = harness({ verdicts: [behind(30)] });
  assert.equal(await json.run(["status", "--json", "--wait-lag-zero", "--timeout", "1"]), STATUS_EXIT.TIMED_OUT);
  assert.equal(JSON.parse(json.state.stdout).wait.outcome, "timed-out");
});

test("a wait stops at once on a HALTED (exit 4), RESEED_REQUIRED (exit 3) or uninitialised (exit 5) store", async () => {
  const halted = harness({ reads: [snapshot(), snapshot({ state: "HALTED", reason: "src-ts-regressed", haltKind: "apply" })], verdicts: [behind(30)] });
  assert.equal(await halted.run(["status", "--wait-lag-zero", "--timeout", "600"]), STATUS_EXIT.HALTED);
  assert.equal(halted.state.reads, 2);
  assert.match(halted.state.stdout, /^sync-bridge: halt: HALTED with src-ts-regressed \(kind apply\)$/m);
  assert.match(
    halted.state.stderr,
    /^sync-bridge: the store is HALTED \(src-ts-regressed\): the bridge applies nothing until clear-halt, so the wait stops$/m,
  );

  const reseed = harness({ reads: [snapshot({ state: "RESEED_REQUIRED", reason: "ChangeStreamHistoryLost" })] });
  assert.equal(await reseed.run(["status", "--json", "--wait-past", "1700000600:5", "--timeout", "600"]), STATUS_EXIT.RESEED_REQUIRED);
  assert.equal(JSON.parse(reseed.state.stdout).wait.outcome, "reseed-required");
  assert.match(reseed.state.stderr, /^sync-bridge: the store is RESEED_REQUIRED \(ChangeStreamHistoryLost\): re-seed from a fresh archive \(plan §7\.3\), so the wait stops$/m);

  const uninitialised = harness({ reads: [null] });
  assert.equal(await uninitialised.run(["status", "--wait-lag-zero", "--timeout", "600"]), STATUS_EXIT.NOT_INITIALISED);
  assert.deepEqual(uninitialised.state.sleeps, []);
});

test("--wait-past holds until every change event at or before the clusterTime is committed and the source has reached it", async () => {
  const past: OplogTs = { t: 1_700_000_600, i: 5 };
  const op: OplogTs = { t: 1_700_000_610, i: 1 };
  const h = harness({
    verdicts: [
      // The first event after the checkpoint is at the clusterTime itself: not past.
      pending(op, past),
      // Nothing after the checkpoint, but the source was read only up to just before it.
      caughtUp({ t: 1_700_000_600, i: 4 }, { t: 1_700_000_600, i: 4 }),
      // The first pending event is after it: everything at or before it is committed.
      pending(op, { t: 1_700_000_600, i: 6 }),
    ],
  });
  assert.equal(await h.run(["status", "--wait-past", "Timestamp(1700000600, 5)", "--timeout", "600"]), STATUS_EXIT.OK);
  assert.equal(h.state.probes.length, 3);
  assert.deepEqual(lines(h.state.stderr), ["sync-bridge: waiting (0 s of 600 s): lag 10 s; past Timestamp(1700000600, 5): no"]);
  assert.match(h.state.stdout, /^sync-bridge: wait met: every change event at or before Timestamp\(1700000600, 5\) is committed$/m);

  // Caught up with the source read past it passes at once.
  const scanned = harness({ verdicts: [caughtUp(op, past)] });
  assert.equal(await scanned.run(["status", "--json", "--wait-past", "1700000600:5", "--timeout", "600"]), STATUS_EXIT.OK);
  assert.deepEqual(JSON.parse(scanned.state.stdout).wait, { lag_zero: false, past, past_reached: true, timeout_seconds: 600, outcome: "met" });

  // Both waits: past alone is not enough while the lag is not 0.
  const both = harness({ verdicts: [pending(op, { t: 1_700_000_601, i: 1 }), caughtUp(op, op)] });
  assert.equal(await both.run(["status", "--wait-lag-zero", "--wait-past", "1700000600:5", "--timeout", "600"]), STATUS_EXIT.OK);
  assert.equal(both.state.probes.length, 2);
  assert.match(both.state.stdout, /^sync-bridge: wait met: the lag is 0 s and every change event at or before Timestamp\(1700000600, 5\) is committed$/m);

  const unknown = harness({ verdicts: [{ kind: "unknown", code: "network-error" }] });
  assert.equal(await unknown.run(["status", "--json", "--wait-past", "1700000600:5", "--timeout", "1"]), STATUS_EXIT.TIMED_OUT);
  assert.equal(JSON.parse(unknown.state.stdout).wait.past_reached, null);
});

test("while waiting, a failed read after the first is reported and retried; a failed first read exits 4", async () => {
  const retried = harness({
    reads: [snapshot(), { throws: new SqlError("57P01") }, snapshot()],
    verdicts: [behind(30), caughtUp({ t: 1_700_000_531, i: 1 }, { t: 1_700_000_531, i: 1 })],
  });
  assert.equal(await retried.run(["status", "--wait-lag-zero", "--timeout", "600"]), STATUS_EXIT.OK);
  assert.equal(retried.state.reads, 3);
  assert.match(retried.state.stderr, /^sync-bridge: could not read the checkpoint \(SqlError 57P01\); retrying$/m);

  const first = harness({ reads: [{ throws: new SqlError(null, "ECONNREFUSED") }, snapshot()] });
  assert.equal(await first.run(["status", "--wait-lag-zero", "--timeout", "600"]), STATUS_EXIT.HALTED);
  assert.equal(first.state.reads, 1);

  // Failing reads up to the deadline: exit 7 with the last report that was read.
  const failing = harness({ reads: [snapshot(), { throws: new SqlError("57P01") }], verdicts: [behind(30)] });
  assert.equal(await failing.run(["status", "--json", "--wait-lag-zero", "--timeout", "6"]), STATUS_EXIT.TIMED_OUT);
  assert.deepEqual(failing.state.sleeps, [5_000, 1_000]);
  const report = JSON.parse(failing.state.stdout);
  assert.deepEqual([report.source.lag_seconds, report.wait.outcome], [30, "timed-out"]);
  assert.match(failing.state.stderr, /^sync-bridge: timed out after 6 s waiting until the lag is 0 s$/m);
});

// ---------------------------------------------------------------------------
// The source probe.
// ---------------------------------------------------------------------------

function streamOf(batches: readonly StreamBatch[], options: { readonly throws?: unknown } = {}) {
  const calls: Array<{ start: StreamStart; options: StreamOptions }> = [];
  const state = { yielded: 0, closed: false, signal: null as AbortSignal | null };
  const stream = (start: StreamStart, streamOptions: StreamOptions) => {
    calls.push({ start, options: streamOptions });
    state.signal = streamOptions.signal ?? null;
    return (async function* () {
      try {
        for (const batch of batches) {
          state.yielded += 1;
          yield batch;
        }
        if (options.throws !== undefined) throw options.throws;
      } finally {
        state.closed = true;
      }
    })();
  };
  return { stream, calls, state };
}

const empty = (operationTime: OplogTs | null, resumeClusterTime: OplogTs | null): StreamBatch => ({
  events: [],
  postBatchResumeToken: null,
  operationTime,
  resumeClusterTime,
});
const START: StreamStart = { kind: "resume", token: TOKEN };

test("the probe reads one event per batch from the start it is given and reports the first pending event's clusterTime", async () => {
  const s = streamOf([
    empty({ t: 100, i: 5 }, { t: 90, i: 1 }),
    { events: [event({ ct: [95, 2] })], postBatchResumeToken: null, operationTime: { t: 101, i: 1 }, resumeClusterTime: { t: 95, i: 2 } },
    empty({ t: 102, i: 1 }, { t: 102, i: 1 }),
  ]);
  assert.deepEqual(await probeSource(s.stream, START), { kind: "pending", operationTime: { t: 101, i: 1 }, firstPending: { t: 95, i: 2 } });
  assert.equal(s.calls.length, 1);
  assert.deepEqual(s.calls[0]!.start, START);
  assert.equal(s.calls[0]!.options.batchSize, 1);
  assert.equal(s.state.yielded, 2, "it stops at the first event");
  assert.ok(s.state.closed && s.state.signal?.aborted, "the stream is ended and its signal aborted");
});

test("the probe is caught up only once an empty batch's postBatchResumeToken reaches the first reply's operationTime", async () => {
  const atOnce = streamOf([empty({ t: 100, i: 5 }, { t: 100, i: 5 })]);
  assert.deepEqual(await probeSource(atOnce.stream, START), { kind: "caught-up", operationTime: { t: 100, i: 5 }, scannedTo: { t: 100, i: 5 } });

  // The bar is the first reply's operationTime; a later, higher one does not move it.
  const later = streamOf([empty({ t: 100, i: 5 }, { t: 99, i: 1 }), empty({ t: 103, i: 1 }, { t: 100, i: 5 }), empty({ t: 104, i: 1 }, { t: 104, i: 1 })]);
  assert.deepEqual(await probeSource(later.stream, START), { kind: "caught-up", operationTime: { t: 103, i: 1 }, scannedTo: { t: 100, i: 5 } });
  assert.equal(later.state.yielded, 2);

  // A scan that does not reach it within the batch limit is unknown, not caught up.
  const short = streamOf(Array.from({ length: 20 }, () => empty({ t: 100, i: 5 }, { t: 99, i: 1 })));
  assert.deepEqual(await probeSource(short.stream, START, { maxBatches: 4 }), { kind: "unknown", code: "source-scan-incomplete" });
  assert.equal(short.state.yielded, 4);
  assert.ok(short.state.closed);

  // A batch without a postBatchResumeToken's clusterTime proves nothing either.
  const tokenless = streamOf([empty({ t: 100, i: 5 }, null)]);
  assert.deepEqual(await probeSource(tokenless.stream, START), { kind: "unknown", code: "source-scan-incomplete" });
});

test("without an operationTime, with a malformed event, or when the stream fails, the probe is unknown with a value-free code", async () => {
  assert.deepEqual(await probeSource(streamOf([empty(null, { t: 100, i: 5 })]).stream, START), { kind: "unknown", code: "operation-time-unknown" });
  const noClusterTime = { events: [event({ ct: null })], postBatchResumeToken: null, operationTime: { t: 101, i: 1 }, resumeClusterTime: null };
  assert.deepEqual(await probeSource(streamOf([noClusterTime]).stream, START), { kind: "unknown", code: "malformed-event" });
  const garbage = { events: [raw([["operationType", "insert"]])], postBatchResumeToken: null, operationTime: { t: 101, i: 1 }, resumeClusterTime: null };
  assert.deepEqual(await probeSource(streamOf([garbage]).stream, START), { kind: "unknown", code: "malformed-event" });
  const lost = Object.assign(new Error(`${SENTINEL_VALUE}`), { name: "MongoServerError", code: 286, codeName: "ChangeStreamHistoryLost" });
  assert.deepEqual(await probeSource(streamOf([], { throws: lost }).stream, START), { kind: "unknown", code: "ChangeStreamHistoryLost" });
  const network = Object.assign(new Error(HOST), { name: "MongoServerSelectionError" });
  assert.deepEqual(await probeSource(streamOf([], { throws: network }).stream, START), { kind: "unknown", code: "network-error" });
  // A stream that ends before any verdict.
  assert.deepEqual(await probeSource(streamOf([]).stream, START), { kind: "unknown", code: "source-scan-incomplete" });
});

// ---------------------------------------------------------------------------
// The checkpoint read, on PGlite.
// ---------------------------------------------------------------------------

test("readCheckpoint reads the row, its last history row and the stream-count totals in one statement", async () => {
  const pg = new PGlite();
  try {
    const sql = pgliteSqlClient(pg);
    await assert.rejects(readCheckpoint(sql), (error: unknown) => error instanceof SqlError && error.sqlState === "42P01");
    await applySyncSchema(sql);
    assert.equal(await readCheckpoint(sql), null);

    const store = createCheckpointStore(sql);
    await store.init({ startAt: START_AT, t0: T0 });
    const fresh = await readCheckpoint(sql);
    assert.deepEqual(fresh, {
      state: "STREAMING",
      reason: null,
      haltKind: null,
      writerEpoch: 0n,
      startMode: "archive-oplog",
      startAt: START_AT,
      t0: T0,
      token: null,
      last: null,
      routeCStaleSince: null,
      streamCounts: { namespaces: 0n, insert: 0n, update: 0n, replace: 0n, delete: 0n },
    });

    // Two committed groups, as the applier writes them, and their counts.
    for (const [seq, ct] of [[1n, { t: 1_700_000_200, i: 1 }], [2n, CHECKPOINT_CT]] as const) {
      await sql.query(
        "INSERT INTO sync.checkpoint_history (seq, group_max_cluster_time, resume_token, lsn_before) VALUES ($1, $2, $3, '0/16B3748')",
        [seq, tsToInt64(ct), TOKEN],
      );
    }
    await sql.query("UPDATE sync.checkpoint SET resume_token = $1, last_seq = 2, writer_epoch = 4 WHERE id = 1", [TOKEN]);
    for (const [ns, op, events] of [["gogocash.a", "insert", 7n], ["gogocash.a", "update", 2n], ["gogocash.b", "delete", 1n], ["gogocash.b", "insert", 3n]] as const) {
      await sql.query("INSERT INTO sync.stream_counts (ns, op, events) VALUES ($1, $2, $3)", [ns, op, events]);
    }
    await store.markReseedRequired("ChangeStreamHistoryLost");
    const read = await readCheckpoint(sql);
    assert.ok(read !== null && read.last !== null && read.routeCStaleSince !== null);
    assert.deepEqual(
      { ...read, last: { ...read.last, committedAt: null }, routeCStaleSince: null },
      {
        state: "RESEED_REQUIRED",
        reason: "ChangeStreamHistoryLost",
        haltKind: null,
        writerEpoch: 4n,
        startMode: "archive-oplog",
        startAt: START_AT,
        t0: T0,
        token: TOKEN,
        last: { seq: 2n, clusterTime: CHECKPOINT_CT, committedAt: null },
        routeCStaleSince: null,
        streamCounts: { namespaces: 2n, insert: 10n, update: 2n, replace: 0n, delete: 1n },
      },
    );
    assert.ok(read.last.committedAt instanceof Date && Math.abs(read.last.committedAt.getTime() - Date.now()) < 600_000);
    assert.ok(read.routeCStaleSince instanceof Date && Math.abs(read.routeCStaleSince.getTime() - Date.now()) < 600_000);
  } finally {
    await pg.close();
  }
});

test("readCheckpoint refuses a row the bridge did not write as StoreError bad-row", async () => {
  const good = {
    state: "STREAMING",
    reason: null,
    halt_kind: null,
    writer_epoch: 1n,
    start_mode: "archive-oplog",
    start_at: tsToInt64(START_AT),
    t0: tsToInt64(T0),
    resume_token: null,
    stale_ms: null,
    last_seq: null,
    last_ct: null,
    committed_ms: null,
    namespaces: 0n,
    inserts: 0n,
    updates: 0n,
    replaces: 0n,
    deletes: 0n,
  };
  const reading = (row: Record<string, unknown>) => readCheckpoint({ query: async () => ({ rows: [row], rowCount: 1 }) as never });
  assert.equal((await reading(good))?.state, "STREAMING");
  for (const bad of [
    { state: "PAUSED" },
    { halt_kind: "sideways" },
    { start_mode: "now" },
    { writer_epoch: 1 },
    { resume_token: "token" },
    { last_seq: 1n },
    { inserts: -1n },
    { reason: 7 },
  ]) {
    await assert.rejects(reading({ ...good, ...bad }), (error: unknown) => error instanceof StoreError && error.code === "bad-row", JSON.stringify(Object.keys(bad)));
  }
});

// ---------------------------------------------------------------------------
// init --archive-meta -: the archive-meta input.
// ---------------------------------------------------------------------------

const META_LINE = `${JSON.stringify({ schema: "archive-meta/v1", namespaces: [], oplog: { entries: 9, first_ts: START_AT, last_ts: T0 } })}\n`;
const sha256 = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function stdinOf(chunks: ReadonlyArray<string | Uint8Array>, isTTY?: boolean) {
  const stream = Readable.from(chunks.map((chunk) => (typeof chunk === "string" ? chunk : Buffer.from(chunk))), { objectMode: true });
  return Object.assign(stream, isTTY === undefined ? {} : { isTTY });
}

test("archive-meta input: - reads stdin to its end and digests the exact bytes; a path reads the file; nothing is digested before a read", async () => {
  let files = 0;
  const half = Math.floor(META_LINE.length / 2);
  const input = archiveMetaInput({
    stdin: () => stdinOf([Buffer.from(META_LINE.slice(0, half)), META_LINE.slice(half)]),
    readFile: async () => {
      files += 1;
      return new TextEncoder().encode(META_LINE);
    },
  });
  assert.equal(input.digest(), null);
  assert.equal(await input.read("-"), META_LINE);
  assert.equal(files, 0);
  assert.deepEqual(input.digest(), { sha256: sha256(META_LINE), bytes: Buffer.byteLength(META_LINE), source: "stdin" });

  let stdinTouched = false;
  const file = archiveMetaInput({
    stdin: () => {
      stdinTouched = true;
      return stdinOf([]);
    },
    readFile: async () => new TextEncoder().encode(META_LINE),
  });
  assert.equal(await file.read("/evidence/archive.meta.json"), META_LINE);
  assert.equal(stdinTouched, false, "stdin is only touched for -");
  assert.deepEqual(file.digest(), { sha256: sha256(META_LINE), bytes: Buffer.byteLength(META_LINE), source: "file" });

  const line = archiveMetaDigestLine(input.digest()!);
  assert.equal(line, `archive-meta sha256 ${sha256(META_LINE)} (${Buffer.byteLength(META_LINE)} bytes from stdin; record it in the ledger)`);
  assert.ok(!line.includes("archive-meta/v1") && !line.includes(String(START_AT.t)), "the line carries the digest, never the content");
});

test("archive-meta input refuses a terminal on stdin and an input over the limit, by error name only", async () => {
  const tty = archiveMetaInput({ stdin: () => stdinOf([META_LINE], true), readFile: async () => new Uint8Array() });
  await assert.rejects(tty.read("-"), (error: unknown) => error instanceof Error && error.name === "StdinIsATerminal" && !("code" in error));
  assert.equal(tty.digest(), null);

  const big = archiveMetaInput({ stdin: () => stdinOf(["x".repeat(600), "y".repeat(600)]), readFile: async () => new Uint8Array(), maxBytes: 1_000 });
  await assert.rejects(big.read("-"), (error: unknown) => error instanceof Error && error.name === "ArchiveMetaTooLarge");
  const bigFile = archiveMetaInput({ stdin: () => stdinOf([]), readFile: async () => new Uint8Array(1_001), maxBytes: 1_000 });
  await assert.rejects(bigFile.read("/m.json"), (error: unknown) => error instanceof Error && error.name === "ArchiveMetaTooLarge");
  assert.equal(big.digest(), null);
});

test("init --archive-meta - records the bounds piped on stdin through main(), and the digest is the piped bytes' sha256", async () => {
  const pg = new PGlite();
  try {
    const sql = pgliteSqlClient(pg);
    const input = archiveMetaInput({ stdin: () => stdinOf([META_LINE]), readFile: async () => assert.fail("no file is read for -") });
    let output = "";
    const unused = () => assert.fail("init uses the store only");
    const code = await main(["init", "--archive-meta", "-"], {
      env: ENV,
      stdout: { write: (chunk: string) => (output += chunk) },
      stderr: { write: (chunk: string) => (output += chunk) },
      readFile: input.read,
      now: () => new Date(NOW_MS),
      connect: async () => {
        await applySyncSchema(sql);
        const ports: Ports<StreamBatch, never> = {
          store: createCheckpointStore(sql),
          preOpen: unused,
          stream: unused,
          grouper: unused,
          applier: { apply: unused, resumeFrom: unused },
          writerLock: { acquire: unused, held: false, confirm: unused },
          probe: unused,
          close: async () => undefined,
        };
        return ports;
      },
    });
    assert.equal(code, EXIT.OK, output);
    assert.match(output, /^sync-bridge: initialised \(archive-oplog\): start Timestamp\(1700000000, 3\), T0 Timestamp\(1700000100, 7\)$/m);
    const stored = await createCheckpointStore(sql).load();
    assert.deepEqual([stored?.startAt, stored?.t0], [START_AT, T0]);
    assert.equal(input.digest()?.sha256, sha256(META_LINE));
    assertValueFree(output);
  } finally {
    await pg.close();
  }
});

// ---------------------------------------------------------------------------
// The real entry: bin/sync-bridge.ts dispatches status and reads stdin for -.
// ---------------------------------------------------------------------------

const BIN = fileURLToPath(new URL("../bin/sync-bridge.ts", import.meta.url));
/** Well-formed targets on a closed loopback port: nothing listens there. */
const CLOSED_ENV = {
  SYNC_BRIDGE_MONGO_URI: "mongodb://127.0.0.1:1/gogocash",
  SYNC_BRIDGE_PG_URL: `postgres://bridge_rw:${PASSWORD}@127.0.0.1:1/gogocash?sslmode=verify-full`,
};

function bin(args: readonly string[], options: { readonly env?: Record<string, string>; readonly input?: string } = {}) {
  const child = spawnSync(process.execPath, [BIN, ...args], {
    env: options.env ?? {},
    input: options.input ?? "",
    encoding: "utf8",
    timeout: 90_000,
  });
  assert.equal(child.error, undefined);
  return { code: child.status, stdout: child.stdout, stderr: child.stderr };
}

test("bin: status refuses a wait without --timeout (exit 2) and reports a store it cannot reach (exit 4), value-free", { timeout: 200_000 }, () => {
  const usage = bin(["status", "--wait-lag-zero"]);
  assert.equal(usage.code, 2, usage.stderr);
  assert.match(usage.stderr, /^sync-bridge: USAGE: --wait-lag-zero and --wait-past need --timeout <seconds>/m);
  assert.equal(usage.stdout, "");

  const closed = bin(["status"], { env: CLOSED_ENV });
  assert.equal(closed.code, 4, closed.stderr);
  assert.match(closed.stderr, /^sync-bridge: could not read the checkpoint \(SqlError ECONNREFUSED\); status writes nothing$/m);
  assert.equal(closed.stdout, "");
  for (const text of [closed.stderr, usage.stderr]) {
    assert.ok(!text.includes(PASSWORD) && !text.includes("127.0.0.1"), "no credential or host is echoed");
  }
});

test("bin: init --archive-meta - reads the archive-meta line from stdin and refuses an invalid one before connecting", { timeout: 200_000 }, () => {
  const invalid = bin(["init", "--archive-meta", "-"], { env: CLOSED_ENV, input: `{"schema":"other","note":"${SENTINEL_VALUE}"}\n` });
  assert.equal(invalid.code, 2, invalid.stderr);
  assert.match(invalid.stderr, /^sync-bridge: ARCHIVE_META_INVALID: the archive-meta file is not archive-meta\/v1$/m);
  assert.equal(invalid.stdout, "");
  assertValueFree(invalid.stderr);
  assert.ok(!invalid.stderr.includes("127.0.0.1"));
});
