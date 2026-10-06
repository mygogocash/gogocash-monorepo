// `sync-bridge wait-barrier` (#3020 leftover of #3016; plan §8 step 2): the
// report and exits through runWaitBarrier() with fake ports; lag 0, a timeout,
// a halt and not-initialised on PGlite; and the real bin/sync-bridge.ts
// dispatch. Every credential, host and barrier id here is a sentinel that
// must never reach stdout or stderr.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";

import { PGlite } from "@electric-sql/pglite";
import { BSON } from "mongodb";

import { createApplier } from "../src/apply/applier.ts";
import type { BridgeFoldResult } from "../src/capture/fold.ts";
import { BARRIER_COLLECTION, BarrierError } from "../src/flip/barrier.ts";
import { runWaitBarrier, WAIT_BARRIER_EXIT, type WaitBarrierDeps, type WaitBarrierPorts } from "../src/flip/wait-command.ts";
import { SqlError } from "../src/sql/client.ts";
import { applySyncSchema, createCheckpointStore } from "../src/state/store.ts";
import { START, T0, ct, groupOf, testRegistry } from "./support/applier-suite.ts";
import { pgliteSqlClient } from "./support/pglite.ts";

const PASSWORD = "Sentinel-Pa55word";
const HOST = "sentinel-host.internal";
const BARRIER_ID = "barrier-20261004T101500Z-3f9a0c12";
const AT = ct(20, 3);
const DB = "gogocash";
const ENV = {
  SYNC_BRIDGE_PG_URL: `postgresql://bridge_rw:${PASSWORD}@${HOST}:5432/gogocash?sslmode=verify-full`,
};
const SENTINELS = [PASSWORD, HOST, "bridge_rw", BARRIER_ID];

function assertValueFree(text: string): void {
  for (const sentinel of SENTINELS) assert.ok(!text.includes(sentinel), `the output must not carry ${sentinel.slice(0, 12)}...`);
}

const WAIT_ARGV = [
  "wait-barrier",
  "--id",
  BARRIER_ID,
  "--operation-time",
  `Timestamp(${AT.t}, ${AT.i})`,
  "--timeout",
  "30",
  "--database",
  DB,
] as const;

function barrierUpsert(id = BARRIER_ID): BridgeFoldResult {
  return {
    kind: "upsert",
    ns: `${DB}.${BARRIER_COLLECTION}`,
    documentKey: BSON.serialize({ _id: id }),
    postImage: BSON.serialize({ _id: id, at: new Date("2026-10-04T10:15:00.123Z") }),
  };
}

interface Options {
  readonly result?: { readonly appliedAt: { readonly t: number; readonly i: number }; readonly checkpointAt: { readonly t: number; readonly i: number }; readonly waitedMs: number; readonly polls: number };
  readonly throws?: unknown;
  readonly connectThrows?: unknown;
}

function harness(options: Options = {}) {
  const state = { stdout: "", stderr: "", connects: 0, closes: 0, queries: 0 };
  const close = async () => {
    state.closes += 1;
  };
  const deps: WaitBarrierDeps = {
    env: ENV,
    stdout: { write: (chunk: string) => (state.stdout += chunk) },
    stderr: { write: (chunk: string) => (state.stderr += chunk) },
    now: () => 1_000_000,
    sleep: async () => undefined,
    connect: async () => {
      state.connects += 1;
      if (options.connectThrows !== undefined) throw options.connectThrows;
      const ports: WaitBarrierPorts = {
        sql: {
          query: async <Row extends Record<string, unknown>>() => {
            state.queries += 1;
            if (options.throws !== undefined) throw options.throws;
            if (options.result !== undefined) {
              const result = options.result;
              const applied = (BigInt(result.appliedAt.t) << 32n) | BigInt(result.appliedAt.i);
              const checkpoint = (BigInt(result.checkpointAt.t) << 32n) | BigInt(result.checkpointAt.i);
              return {
                rows: [{ state: "STREAMING", checkpoint_ct: checkpoint, barrier_ct: applied }] as unknown as Row[],
                rowCount: 1,
              };
            }
            throw new Error("the fake ports must not be queried; waitForBarrier is not used here");
          },
        },
        close,
      };
      return ports;
    },
  };
  return { deps, state, run: (argv: readonly string[]) => runWaitBarrier(argv, deps) };
}

const lines = (text: string) => text.split("\n").filter(Boolean);

test("wait-barrier prints a value-free lag-0 report, and --json prints the same fields without the id", async () => {
  const h = harness({ result: { appliedAt: AT, checkpointAt: AT, waitedMs: 0, polls: 1 } });
  assert.equal(await h.run([...WAIT_ARGV]), WAIT_BARRIER_EXIT.OK);
  assert.deepEqual(lines(h.state.stdout), [
    "sync-bridge: wait-barrier: lag 0",
    `sync-bridge: applied_at Timestamp(${AT.t}, ${AT.i})`,
    `sync-bridge: checkpoint_at Timestamp(${AT.t}, ${AT.i})`,
    "sync-bridge: waited_ms 0",
    "sync-bridge: polls 1",
  ]);
  assert.equal(h.state.stderr, "");
  assert.deepEqual([h.state.connects, h.state.closes], [1, 1]);
  assertValueFree(h.state.stdout);

  const json = harness({ result: { appliedAt: AT, checkpointAt: { t: AT.t, i: AT.i + 1 }, waitedMs: 0, polls: 1 } });
  assert.equal(await json.run([...WAIT_ARGV, "--json"]), WAIT_BARRIER_EXIT.OK);
  assert.equal(lines(json.state.stdout).length, 1);
  assert.deepEqual(JSON.parse(json.state.stdout), {
    lag: 0,
    applied_at: AT,
    checkpoint_at: { t: AT.t, i: AT.i + 1 },
    waited_ms: 0,
    polls: 1,
  });
  assert.equal(json.state.stderr, "");
  assertValueFree(json.state.stdout);
  assert.ok(!inspect(JSON.parse(json.state.stdout)).includes(BARRIER_ID));
});

test("usage refusals exit 2 before anything connects, never echoing a value", async () => {
  for (const argv of [
    ["wait-barrier"],
    ["wait-barrier", "--id", BARRIER_ID],
    ["wait-barrier", "--id", PASSWORD, "--operation-time", `Timestamp(${AT.t}, ${AT.i})`, "--timeout", "30", "--database", DB],
    ["wait-barrier", ENV.SYNC_BRIDGE_PG_URL],
  ]) {
    const h = harness();
    assert.equal(await h.run(argv), WAIT_BARRIER_EXIT.USAGE, JSON.stringify(argv));
    assert.match(h.state.stderr, /^sync-bridge: USAGE: /);
    assert.equal(h.state.connects, 0);
    assertValueFree(h.state.stderr);
  }
  const noEnv = harness();
  assert.equal(await runWaitBarrier([...WAIT_ARGV], { ...noEnv.deps, env: {} }), WAIT_BARRIER_EXIT.USAGE);
  assert.match(noEnv.state.stderr, /^sync-bridge: PG_URL_MISSING: /);
});

test("a BarrierError maps to its exit; a failed read of the checkpoint exits 4 or 5, value-free", async () => {
  const cases: Array<[unknown, number, RegExp]> = [
    [new BarrierError("barrier-invalid"), WAIT_BARRIER_EXIT.USAGE, /^sync-bridge: wait-barrier: barrier-invalid$/m],
    [new BarrierError("barrier-timeout"), WAIT_BARRIER_EXIT.TIMED_OUT, /^sync-bridge: wait-barrier: barrier-timeout$/m],
    [new BarrierError("barrier-halted"), WAIT_BARRIER_EXIT.HALTED, /^sync-bridge: wait-barrier: barrier-halted$/m],
    [new BarrierError("barrier-reseed-required"), WAIT_BARRIER_EXIT.RESEED_REQUIRED, /^sync-bridge: wait-barrier: barrier-reseed-required$/m],
    [new BarrierError("barrier-not-initialised"), WAIT_BARRIER_EXIT.NOT_INITIALISED, /^sync-bridge: wait-barrier: barrier-not-initialised$/m],
    [new SqlError("42P01"), WAIT_BARRIER_EXIT.NOT_INITIALISED, /^sync-bridge: not initialised for this bridge \(SqlError 42P01\): /m],
    [new SqlError("42703"), WAIT_BARRIER_EXIT.NOT_INITIALISED, /^sync-bridge: not initialised for this bridge \(SqlError 42703\): /m],
    [new SqlError(null, "ECONNREFUSED"), WAIT_BARRIER_EXIT.HALTED, /^sync-bridge: could not read the checkpoint \(SqlError ECONNREFUSED\); wait-barrier writes nothing$/m],
    [new SqlError("28P01"), WAIT_BARRIER_EXIT.HALTED, /^sync-bridge: could not read the checkpoint \(SqlError 28P01\); wait-barrier writes nothing$/m],
    [Object.assign(new Error(`${PASSWORD}@${HOST}`), { name: "TypeError" }), WAIT_BARRIER_EXIT.HALTED, /could not read the checkpoint \(TypeError\)/],
  ];
  for (const [throws, code, line] of cases) {
    const h = harness({ throws });
    assert.equal(await h.run([...WAIT_ARGV]), code, String(line));
    assert.match(h.state.stderr, line);
    assert.equal(h.state.stdout, "");
    assert.equal(h.state.closes, 1);
    assertValueFree(h.state.stderr);
  }
  const connect = harness({ connectThrows: Object.assign(new Error(`${PASSWORD}@${HOST}`), { name: "TypeError" }) });
  assert.equal(await connect.run([...WAIT_ARGV]), WAIT_BARRIER_EXIT.HALTED);
  assert.match(connect.state.stderr, /^sync-bridge: could not prepare the target \(TypeError\); nothing was read$/m);
  assert.equal(connect.state.closes, 0);
  assertValueFree(connect.state.stderr);
});

test("on PGlite, wait-barrier returns lag 0 once the barrier's group is applied", async () => {
  const pg = new PGlite();
  try {
    const sql = pgliteSqlClient(pg);
    await applySyncSchema(sql);
    const store = createCheckpointStore(sql);
    await store.init({ startAt: START, t0: T0 });
    const applier = createApplier({ sql, registry: testRegistry() });
    await applier.apply(groupOf(AT, 1, [barrierUpsert()]));
    const state = { stdout: "", stderr: "" };
    const code = await runWaitBarrier([...WAIT_ARGV], {
      env: ENV,
      stdout: { write: (chunk: string) => (state.stdout += chunk) },
      stderr: { write: (chunk: string) => (state.stderr += chunk) },
      connect: async () => ({ sql, close: async () => undefined }),
    });
    assert.equal(code, WAIT_BARRIER_EXIT.OK);
    assert.match(state.stdout, /^sync-bridge: wait-barrier: lag 0$/m);
    assert.equal(state.stderr, "");
    assertValueFree(state.stdout);
  } finally {
    await pg.close();
  }
});

test("on PGlite, a HALTED store exits 4 at once and an uninitialised store exits 5", async () => {
  const halted = new PGlite();
  try {
    const sql = pgliteSqlClient(halted);
    await applySyncSchema(sql);
    const store = createCheckpointStore(sql);
    await store.init({ startAt: START, t0: T0 });
    const applier = createApplier({ sql, registry: testRegistry() });
    await applier.apply(groupOf(AT, 1, [barrierUpsert()]));
    await store.markHalted("transform-failed", "apply");
    const state = { stdout: "", stderr: "" };
    const code = await runWaitBarrier([...WAIT_ARGV], {
      env: ENV,
      stdout: { write: (chunk: string) => (state.stdout += chunk) },
      stderr: { write: (chunk: string) => (state.stderr += chunk) },
      connect: async () => ({ sql, close: async () => undefined }),
    });
    assert.equal(code, WAIT_BARRIER_EXIT.HALTED);
    assert.match(state.stderr, /^sync-bridge: wait-barrier: barrier-halted$/m);
    assert.equal(state.stdout, "");
    assertValueFree(state.stderr);
  } finally {
    await halted.close();
  }

  const empty = new PGlite();
  try {
    const sql = pgliteSqlClient(empty);
    const state = { stdout: "", stderr: "" };
    const code = await runWaitBarrier([...WAIT_ARGV], {
      env: ENV,
      stdout: { write: (chunk: string) => (state.stdout += chunk) },
      stderr: { write: (chunk: string) => (state.stderr += chunk) },
      connect: async () => ({ sql, close: async () => undefined }),
    });
    assert.equal(code, WAIT_BARRIER_EXIT.NOT_INITIALISED);
    assert.match(state.stderr, /SqlError 42P01/);
    assert.equal(state.stdout, "");
    assertValueFree(state.stderr);
  } finally {
    await empty.close();
  }
});

test("on PGlite, a missing barrier times out with exit 7 when the fake clock runs out", async () => {
  const pg = new PGlite();
  try {
    const sql = pgliteSqlClient(pg);
    await applySyncSchema(sql);
    const store = createCheckpointStore(sql);
    await store.init({ startAt: START, t0: T0 });
    let at = 1_000_000;
    const state = { stdout: "", stderr: "" };
    const code = await runWaitBarrier(
      [
        "wait-barrier",
        "--id",
        BARRIER_ID,
        "--operation-time",
        `Timestamp(${AT.t}, ${AT.i})`,
        "--timeout",
        "1",
        "--database",
        DB,
      ],
      {
        env: ENV,
        stdout: { write: (chunk: string) => (state.stdout += chunk) },
        stderr: { write: (chunk: string) => (state.stderr += chunk) },
        connect: async () => ({ sql, close: async () => undefined }),
        now: () => at,
        sleep: async (ms) => {
          at += ms;
        },
      },
    );
    assert.equal(code, WAIT_BARRIER_EXIT.TIMED_OUT);
    assert.match(state.stderr, /^sync-bridge: wait-barrier: barrier-timeout$/m);
    assert.equal(state.stdout, "");
    assertValueFree(state.stderr);
  } finally {
    await pg.close();
  }
});

const BIN = fileURLToPath(new URL("../bin/sync-bridge.ts", import.meta.url));
const CLOSED_ENV = {
  SYNC_BRIDGE_PG_URL: `postgres://bridge_rw:${PASSWORD}@127.0.0.1:1/gogocash?sslmode=verify-full`,
};

function bin(args: readonly string[], options: { readonly env?: Record<string, string> } = {}) {
  const child = spawnSync(process.execPath, [BIN, ...args], {
    env: options.env ?? {},
    encoding: "utf8",
    timeout: 90_000,
  });
  assert.equal(child.error, undefined);
  return { code: child.status, stdout: child.stdout, stderr: child.stderr };
}

test("bin: wait-barrier refuses missing flags (exit 2) and reports a store it cannot reach (exit 4), value-free", { timeout: 200_000 }, () => {
  const usage = bin(["wait-barrier"]);
  assert.equal(usage.code, 2, usage.stderr);
  assert.match(usage.stderr, /^sync-bridge: USAGE: wait-barrier needs --id <barrier_id>/m);
  assert.equal(usage.stdout, "");

  const closed = bin([...WAIT_ARGV], { env: CLOSED_ENV });
  assert.equal(closed.code, 4, closed.stderr);
  assert.match(closed.stderr, /^sync-bridge: could not read the checkpoint \(SqlError ECONNREFUSED\); wait-barrier writes nothing$/m);
  assert.equal(closed.stdout, "");
  for (const text of [closed.stderr, usage.stderr]) {
    assert.ok(!text.includes(PASSWORD) && !text.includes("127.0.0.1") && !text.includes(BARRIER_ID), "no credential, host or barrier id is echoed");
  }
});
