import assert from "node:assert/strict";
import { test } from "node:test";

import type { OplogTs } from "../../../packages/data-model/src/archive/oplog.ts";
import type { BridgeConfig } from "../src/config.ts";
import { EXIT, main, type CheckpointState, type Deps, type Ports, type PreOpenResult, type StreamStart } from "../src/main.ts";

// Every value a fake hands back that must never reach stdout or stderr.
const SENTINEL = "SENTINEL";
const PASSWORD = "Sentinel-Pa55word";
const HOST = "sentinel-host.internal";
const ENV = {
  SYNC_BRIDGE_MONGO_URI: `mongodb://bridge_cdc:${PASSWORD}@${HOST}:27017/gogocash?replicaSet=rs0`,
  SYNC_BRIDGE_PG_URL: `postgresql://bridge_rw:${PASSWORD}@${HOST}:5432/gogocash?sslmode=verify-full`,
};
const START_AT: OplogTs = { t: 1_700_000_000, i: 3 };
const T0: OplogTs = { t: 1_700_000_100, i: 7 };
const TOKEN = new Uint8Array([0x82, 0x01, 0x02]);
const META = JSON.stringify({
  schema: "archive-meta/v1",
  namespaces: [],
  oplog: { entries: 9, first_ts: START_AT, last_ts: T0 },
});

/** Each batch is a list of group names; the fake grouper closes one group per name. */
type Batch = readonly string[];
type Group = string;

interface Options {
  state?: CheckpointState | null;
  preOpen?: PreOpenResult;
  batches?: readonly Batch[];
  /** Thrown by the applier when it reaches this group. */
  applyThrows?: { group: Group; error: unknown };
  /** Thrown by the stream after its batches. */
  streamThrows?: unknown;
  loadThrows?: unknown;
  markHaltedThrows?: unknown;
  markReseedRequiredThrows?: unknown;
  closeThrows?: unknown;
}

class Fake {
  readonly calls: string[] = [];
  readonly applied: Group[] = [];
  readonly inits: Array<{ startAt: OplogTs; t0: OplogTs }> = [];
  readonly reseeds: string[] = [];
  readonly halts: string[] = [];
  readonly preOpens: StreamStart[] = [];
  readonly streams: StreamStart[] = [];
  readonly grouperT0s: OplogTs[] = [];
  readonly connects: BridgeConfig[] = [];
  readonly reads: string[] = [];
  closed = 0;
  stdout = "";
  stderr = "";
  private readonly options: Options;

  constructor(options: Options = {}) {
    this.options = options;
  }

  deps(overrides: Partial<Deps<Batch, Group>> = {}): Deps<Batch, Group> {
    return {
      env: ENV,
      stdout: { write: (chunk: string) => (this.stdout += chunk) },
      stderr: { write: (chunk: string) => (this.stderr += chunk) },
      readFile: async (path: string) => {
        this.reads.push(path);
        return META;
      },
      now: () => new Date("2026-10-03T00:00:00.000Z"),
      connect: async (config: BridgeConfig) => {
        this.connects.push(config);
        return this.ports();
      },
      ...overrides,
    };
  }

  ports(): Ports<Batch, Group> {
    const options = this.options;
    const state = options.state === undefined ? null : options.state;
    return {
      store: {
        init: async (bounds) => {
          this.calls.push("init");
          this.inits.push(bounds);
        },
        load: async () => {
          this.calls.push("load");
          if (options.loadThrows !== undefined) throw options.loadThrows;
          return state;
        },
        markReseedRequired: async (code) => {
          this.calls.push("markReseedRequired");
          this.reseeds.push(code);
          if (options.markReseedRequiredThrows !== undefined) throw options.markReseedRequiredThrows;
        },
        markHalted: async (code) => {
          this.calls.push("markHalted");
          this.halts.push(code);
          if (options.markHaltedThrows !== undefined) throw options.markHaltedThrows;
        },
      },
      preOpen: async (start) => {
        this.calls.push("preOpen");
        this.preOpens.push(start);
        return options.preOpen ?? { ok: true };
      },
      stream: (start) => {
        this.calls.push("stream");
        this.streams.push(start);
        const batches = options.batches ?? [];
        const streamThrows = options.streamThrows;
        return (async function* () {
          for (const batch of batches) yield batch;
          if (streamThrows !== undefined) throw streamThrows;
        })();
      },
      grouper: (t0) => {
        this.calls.push("grouper");
        this.grouperT0s.push(t0);
        return { push: (batch: Batch) => batch };
      },
      applier: {
        apply: async (group) => {
          if (options.applyThrows?.group === group) throw options.applyThrows.error;
          this.applied.push(group);
          return { rows: 1 };
        },
      },
      close: async () => {
        this.closed += 1;
        if (options.closeThrows !== undefined) throw options.closeThrows;
      },
    };
  }

  output(): string {
    return this.stdout + this.stderr;
  }
}

function streaming(token: Uint8Array | null): CheckpointState {
  return { state: "STREAMING", reason: null, token, startAt: START_AT, t0: T0 };
}

function assertValueFree(fake: Fake): void {
  for (const value of [SENTINEL, PASSWORD, HOST, "bridge_rw", "bridge_cdc"]) {
    assert.ok(!fake.output().includes(value), `output must not carry ${value}`);
  }
}

test("usage and config refusals exit 2 before connecting", async () => {
  for (const [argv, env, code] of [
    [[], ENV, "USAGE"],
    [["serve"], ENV, "USAGE"],
    [["run"], { SYNC_BRIDGE_PG_URL: ENV.SYNC_BRIDGE_PG_URL }, "MONGO_URI_MISSING"],
    [["run"], { ...ENV, SYNC_BRIDGE_MONGO_URI: `mongodb://u:${PASSWORD}@${HOST}/admin` }, "MONGO_URI_SERVER_DATABASE"],
    [["run"], { ...ENV, SYNC_BRIDGE_PG_URL: `postgresql://u:${PASSWORD}@${HOST}/gogocash?sslmode=require` }, "PG_URL_SSLMODE"],
    // A space in the password made node-postgres read ssl%6Dode literally and connect without TLS.
    [["run"], { ...ENV, SYNC_BRIDGE_PG_URL: `postgresql://bridge_rw:p q${PASSWORD}@${HOST}:5432/gogocash?ssl%6Dode=verify-full` }, "PG_URL_INVALID"],
    [["run"], { ...ENV, SYNC_BRIDGE_PG_URL: `${ENV.SYNC_BRIDGE_PG_URL}&sslrootcert=system` }, "PG_URL_INVALID"],
    [["run"], { ...ENV, NODE_TLS_REJECT_UNAUTHORIZED: "0" }, "PG_TLS_VERIFY_DISABLED"],
  ] as const) {
    const fake = new Fake({ state: streaming(TOKEN) });
    assert.equal(await main(argv, fake.deps({ env })), EXIT.USAGE, `${JSON.stringify(argv)} -> ${code}`);
    assert.equal(fake.connects.length, 0);
    assert.match(fake.stderr, new RegExp(`\\b${code}\\b`));
    assertValueFree(fake);
  }
});

test("run --start now is refused with exit 2 and never connects", async () => {
  const fake = new Fake({ state: streaming(null) });
  assert.equal(await main(["run", "--start", "now"], fake.deps()), EXIT.USAGE);
  assert.match(fake.stderr, /START_NOW_REFUSED/);
  assert.equal(fake.connects.length, 0);
});

test("init records the archive-meta start and T0 on an empty store", async () => {
  const fake = new Fake({ state: null });
  assert.equal(await main(["init", "--archive-meta", "/evidence/a.meta.json"], fake.deps()), EXIT.OK);
  assert.deepEqual(fake.reads, ["/evidence/a.meta.json"]);
  assert.equal(fake.connects.length, 1);
  assert.equal(fake.connects[0]!.command, "init");
  assert.deepEqual(fake.inits, [{ startAt: START_AT, t0: T0 }]);
  assert.deepEqual(fake.calls, ["load", "init"]);
  assert.equal(fake.closed, 1);
  assertValueFree(fake);
});

test("init refuses an already-initialised store with exit 2", async () => {
  for (const state of [streaming(TOKEN), { ...streaming(null), state: "HALTED" as const, reason: "x" }]) {
    const fake = new Fake({ state });
    assert.equal(await main(["init", "--archive-meta", "/a.json"], fake.deps()), EXIT.USAGE);
    assert.match(fake.stderr, /already-initialised/);
    assert.deepEqual(fake.inits, []);
    assert.equal(fake.closed, 1);
  }
});

test("init refuses an empty-oplog or unreadable archive-meta before connecting", async () => {
  const empty = JSON.stringify({ schema: "archive-meta/v1", oplog: { entries: 0, first_ts: null, last_ts: null } });
  const fake = new Fake({ state: null });
  assert.equal(await main(["init", "--archive-meta", "/a.json"], fake.deps({ readFile: async () => empty })), EXIT.USAGE);
  assert.match(fake.stderr, /ARCHIVE_OPLOG_EMPTY/);
  assert.equal(fake.connects.length, 0);

  const missing = new Fake({ state: null });
  const enoent = Object.assign(new Error(`ENOENT: no such file, open '/${SENTINEL}/a.json'`), { code: "ENOENT" });
  assert.equal(
    await main(["init", "--archive-meta", `/${SENTINEL}/a.json`], missing.deps({ readFile: async () => Promise.reject(enoent) })),
    EXIT.USAGE,
  );
  assert.match(missing.stderr, /ENOENT/);
  assert.equal(missing.connects.length, 0);
  assertValueFree(missing);
});

test("run on an uninitialised store exits 5 without opening a stream", async () => {
  const fake = new Fake({ state: null });
  assert.equal(await main(["run"], fake.deps()), EXIT.NOT_INITIALISED);
  assert.deepEqual(fake.calls, ["load"]);
  assert.equal(fake.closed, 1);
});

test("a stored RESEED_REQUIRED or HALTED state exits 3 or 4 without preOpen or stream", async () => {
  for (const [state, exit] of [
    ["RESEED_REQUIRED", EXIT.RESEED_REQUIRED],
    ["HALTED", EXIT.HALTED],
  ] as const) {
    const fake = new Fake({ state: { ...streaming(TOKEN), state, reason: "history-lost" } });
    assert.equal(await main(["run"], fake.deps()), exit, state);
    assert.deepEqual(fake.calls, ["load"], "no preOpen, no stream and no new mark");
    assert.match(fake.stderr, new RegExp(state));
    assert.match(fake.stderr, /history-lost/);
    assert.equal(fake.closed, 1);
  }
});

test("a stored reason that is not a code is not printed", async () => {
  const fake = new Fake({ state: { ...streaming(TOKEN), state: "HALTED", reason: `${SENTINEL} {"_id": 1}` } });
  assert.equal(await main(["run"], fake.deps()), EXIT.HALTED);
  assertValueFree(fake);
});

test("a preOpen reseed verdict marks RESEED_REQUIRED and exits 3; the stream is never opened", async () => {
  const fake = new Fake({ state: streaming(TOKEN), preOpen: { ok: false, code: "oplog-window-short", reseed: true } });
  assert.equal(await main(["run"], fake.deps()), EXIT.RESEED_REQUIRED);
  assert.deepEqual(fake.reseeds, ["oplog-window-short"]);
  assert.deepEqual(fake.halts, []);
  assert.deepEqual(fake.streams, []);
  assert.ok(!fake.calls.includes("stream"));
  assert.match(fake.stderr, /oplog-window-short/);
  assert.equal(fake.closed, 1);
});

test("a preOpen halt verdict marks HALTED and exits 4; the stream is never opened", async () => {
  const fake = new Fake({ state: streaming(null), preOpen: { ok: false, code: "not-replica-set", reseed: false } });
  assert.equal(await main(["run"], fake.deps()), EXIT.HALTED);
  assert.deepEqual(fake.halts, ["not-replica-set"]);
  assert.deepEqual(fake.reseeds, []);
  assert.ok(!fake.calls.includes("stream"));
  assert.equal(fake.closed, 1);
});

test("a stored token resumes; without one the stream starts at the archive start", async () => {
  const resumed = new Fake({ state: streaming(TOKEN) });
  assert.equal(await main(["run"], resumed.deps()), EXIT.OK);
  assert.deepEqual(resumed.preOpens, [{ kind: "resume", token: TOKEN }]);
  assert.deepEqual(resumed.streams, [{ kind: "resume", token: TOKEN }]);

  const fresh = new Fake({ state: streaming(null) });
  assert.equal(await main(["run"], fresh.deps()), EXIT.OK);
  assert.deepEqual(fresh.preOpens, [{ kind: "archive", startAt: START_AT }]);
  assert.deepEqual(fresh.streams, [{ kind: "archive", startAt: START_AT }]);
});

test("the grouper gets the stored T0, and every closed group is applied in stream order", async () => {
  const fake = new Fake({ state: streaming(null), batches: [["g1", "g2"], [], ["g3"]] });
  assert.equal(await main(["run"], fake.deps()), EXIT.OK);
  assert.deepEqual(fake.grouperT0s, [T0]);
  assert.deepEqual(fake.applied, ["g1", "g2", "g3"]);
  assert.deepEqual(fake.calls, ["load", "preOpen", "grouper", "stream"]);
  assert.match(fake.stdout, /\b3 batches\b/);
  assert.match(fake.stdout, /\b3 groups\b/);
  assert.equal(fake.closed, 1);
});

test("a HaltError marks HALTED with its code and exits 4, printing the code and ns but never the message", async () => {
  const error = Object.assign(new Error(SENTINEL), { name: "HaltError", code: "image-missing", ns: "db.c" });
  const fake = new Fake({ state: streaming(TOKEN), batches: [["g1", "g2", "g3"]], applyThrows: { group: "g2", error } });
  assert.equal(await main(["run"], fake.deps()), EXIT.HALTED);
  assert.deepEqual(fake.halts, ["image-missing"]);
  assert.deepEqual(fake.applied, ["g1"], "nothing after the failed group is applied");
  assert.match(fake.stderr, /image-missing/);
  assert.match(fake.stderr, /db\.c/);
  assert.match(fake.stderr, /\b1 groups\b/);
  assertValueFree(fake);
  assert.equal(fake.closed, 1);
});

test("the halt code comes from CaptureError, MongoServerError, or is unexpected-error", async () => {
  const mongo = Object.assign(new Error(`E11000 duplicate key { _id: "${SENTINEL}" }`), {
    name: "MongoServerError",
    code: 11000,
    codeName: "DuplicateKey",
  });
  for (const [error, code] of [
    [Object.assign(new Error(SENTINEL), { name: "CaptureError", code: "split-fragment-missing" }), "split-fragment-missing"],
    [mongo, "DuplicateKey"],
    [new Error(SENTINEL), "unexpected-error"],
    [new TypeError(SENTINEL), "unexpected-error"],
    [Object.assign(new Error(SENTINEL), { name: "HaltError", code: 42 }), "unexpected-error"],
    [Object.assign(new Error(SENTINEL), { name: "HaltError", code: `${SENTINEL} {"a": 1}` }), "unexpected-error"],
    [Object.assign(new Error(SENTINEL), { name: "MongoNetworkError", codeName: "HostUnreachable" }), "unexpected-error"],
    [SENTINEL, "unexpected-error"],
    [null, "unexpected-error"],
  ] as const) {
    const fake = new Fake({ state: streaming(TOKEN), batches: [["g1"]], streamThrows: error });
    assert.equal(await main(["run"], fake.deps()), EXIT.HALTED, code);
    assert.deepEqual(fake.halts, [code]);
    assert.deepEqual(fake.applied, ["g1"]);
    assertValueFree(fake);
    assert.equal(fake.closed, 1);
  }
});

test("a lost or unusable resume point marks RESEED_REQUIRED and exits 3 (plan §7.3)", async () => {
  for (const [code, codeName] of [
    [286, "ChangeStreamHistoryLost"],
    [260, "InvalidResumeToken"],
    [280, "ChangeStreamFatalError"],
  ] as const) {
    const error = Object.assign(new Error(`resume failed { _id: "${SENTINEL}" }`), { name: "MongoServerError", code, codeName });
    const fake = new Fake({ state: streaming(TOKEN), batches: [["g1"]], streamThrows: error });
    assert.equal(await main(["run"], fake.deps()), EXIT.RESEED_REQUIRED, codeName);
    assert.deepEqual(fake.reseeds, [codeName]);
    assert.deepEqual(fake.halts, [], "a re-seed trigger is never only a halt");
    assert.deepEqual(fake.applied, ["g1"]);
    assert.match(fake.stderr, new RegExp(`\\(${codeName}\\); marked RESEED_REQUIRED`));
    assert.match(fake.stderr, /\b1 groups\b/);
    assertValueFree(fake);
    assert.equal(fake.closed, 1);
  }

  // Only the server's codeName is a trigger: a bridge error carrying the same
  // string halts as before.
  const bridge = Object.assign(new Error(SENTINEL), { name: "CaptureError", code: "ChangeStreamHistoryLost" });
  const halted = new Fake({ state: streaming(TOKEN), streamThrows: bridge });
  assert.equal(await main(["run"], halted.deps()), EXIT.HALTED);
  assert.deepEqual(halted.halts, ["ChangeStreamHistoryLost"]);
  assert.deepEqual(halted.reseeds, []);

  // A failing mark still exits 3, after closing, and says the mark failed.
  const failing = new Fake({
    state: streaming(TOKEN),
    streamThrows: Object.assign(new Error(SENTINEL), { name: "MongoServerError", code: 286, codeName: "ChangeStreamHistoryLost" }),
    markReseedRequiredThrows: new Error(SENTINEL),
  });
  assert.equal(await main(["run"], failing.deps()), EXIT.RESEED_REQUIRED);
  assert.deepEqual(failing.reseeds, ["ChangeStreamHistoryLost"]);
  assert.deepEqual(failing.halts, []);
  assert.match(failing.stderr, /marking the store RESEED_REQUIRED failed \(Error\)/);
  assert.equal(failing.closed, 1);
  assertValueFree(failing);
});

test("an ns that is not a namespace is not printed", async () => {
  const error = Object.assign(new Error("x"), { name: "HaltError", code: "transform-failed", ns: `db.${SENTINEL} {"x":1}` });
  const fake = new Fake({ state: streaming(TOKEN), batches: [["g1"]], applyThrows: { group: "g1", error } });
  assert.equal(await main(["run"], fake.deps()), EXIT.HALTED);
  assert.deepEqual(fake.halts, ["transform-failed"]);
  assertValueFree(fake);
});

test("a store failure halts with exit 4, and a failing markHalted or close still exits 4 after closing", async () => {
  const load = new Fake({ state: streaming(TOKEN), loadThrows: new Error(SENTINEL) });
  assert.equal(await main(["run"], load.deps()), EXIT.HALTED);
  assert.deepEqual(load.halts, ["unexpected-error"]);
  assert.equal(load.closed, 1);
  assertValueFree(load);

  const both = new Fake({
    state: streaming(TOKEN),
    batches: [["g1"]],
    streamThrows: Object.assign(new Error(SENTINEL), { name: "HaltError", code: "drop-event" }),
    markHaltedThrows: new Error(SENTINEL),
    closeThrows: new Error(SENTINEL),
  });
  assert.equal(await main(["run"], both.deps()), EXIT.HALTED);
  assert.deepEqual(both.halts, ["drop-event"]);
  assert.equal(both.closed, 1);
  assertValueFree(both);
});

test("close() is called on every path once connected", async () => {
  const paths: Array<[readonly string[], Options]> = [
    [["init", "--archive-meta", "/a.json"], { state: null }],
    [["init", "--archive-meta", "/a.json"], { state: streaming(TOKEN) }],
    [["run"], { state: null }],
    [["run"], { state: { ...streaming(TOKEN), state: "HALTED", reason: null } }],
    [["run"], { state: streaming(TOKEN), preOpen: { ok: false, code: "x", reseed: true } }],
    [["run"], { state: streaming(TOKEN), batches: [["g1"]] }],
    [["run"], { state: streaming(TOKEN), batches: [["g1"]], streamThrows: new Error("x") }],
  ];
  for (const [argv, options] of paths) {
    const fake = new Fake(options);
    await main(argv, fake.deps());
    assert.equal(fake.closed, 1, JSON.stringify({ argv, options }));
  }
});

test("a failed connect exits 4 without echoing the error", async () => {
  const fake = new Fake({ state: streaming(TOKEN) });
  const code = await main(
    ["run"],
    fake.deps({
      connect: async () => {
        throw Object.assign(new Error(`connect ECONNREFUSED ${HOST}`), { name: "MongoServerSelectionError" });
      },
    }),
  );
  assert.equal(code, EXIT.HALTED);
  assert.match(fake.stderr, /MongoServerSelectionError/);
  assertValueFree(fake);
});
