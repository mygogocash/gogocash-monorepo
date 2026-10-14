import assert from "node:assert/strict";
import { test } from "node:test";

import type { OplogTs } from "../../../packages/data-model/src/archive/oplog.ts";
import { DispositionInputError } from "../src/apply/disposition-input.ts";
import { CanaryWithholdError } from "../src/canary/withhold.ts";
import type { BridgeConfig } from "../src/config.ts";
import {
  EXIT,
  main,
  type Alert,
  type CheckpointState,
  type ControlState,
  type Deps,
  type Ports,
  type PreOpenResult,
  type ProbeResult,
  type StreamStart,
} from "../src/main.ts";
import { sqlErrorOf } from "../src/sql/client.ts";
import type { HaltKind, WriterFence } from "../src/state/store.ts";
import { createWriterLock, type LockWaitCause } from "../src/state/writer-lock.ts";
import { LockServer } from "./support/lock-server.ts";
import { MongoNetworkError, MongoNetworkTimeoutError, MongoServerSelectionError } from "mongodb";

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

/** What the fake stream yields: a batch's group names, with the lag fields a real StreamBatch carries. */
interface StreamedBatch {
  readonly names: Batch;
  readonly operationTime: OplogTs | null;
  readonly resumeClusterTime: OplogTs | null;
}

/** What the fake grouper closes: one group name, with the group's maxClusterTime. */
interface ClosedGroup {
  readonly name: Group;
  readonly maxClusterTime: OplogTs | null;
}

/** A Mongo timestamp at `ms` on the run's clock. */
function tsAt(ms: number): OplogTs {
  return { t: Math.floor(ms / 1000), i: 1 };
}

interface Options {
  state?: CheckpointState | null;
  control?: Partial<ControlState>;
  preOpen?: PreOpenResult;
  /** The probe's result, or a value it throws. */
  probe?: ProbeResult | { throws: unknown };
  clearHaltThrows?: unknown;
  /** grouper.open after each batch, by batch index; undefined leaves `open` off the grouper. */
  open?: readonly boolean[];
  /** What the applier returns for a group. */
  outcome?: (group: Group) => unknown;
  /** The alert sink and the heartbeat throw on every call. */
  sinksThrow?: boolean;
  batches?: readonly Batch[];
  /** Thrown by the applier when it reaches this group, the first `times` times (1 by default). */
  applyThrows?: { group: Group; error: unknown; times?: number };
  /** The batches of the second, third, ... stream (a run that took the writer lock again); none by default. */
  restreams?: readonly (readonly Batch[])[];
  /** What the second, third, ... load() returns; `state` by default. */
  reloads?: readonly (CheckpointState | null)[];
  /** Thrown by the first stream after its batches. */
  streamThrows?: unknown;
  loadThrows?: unknown;
  markHaltedThrows?: unknown;
  markReseedRequiredThrows?: unknown;
  closeThrows?: unknown;
  /**
   * The lag fields (#3020, plan §7.5), by batch index within its stream and
   * that stream's number (1 for the first), and by group. Each is fixed when
   * the batch is yielded (a group's when its batch is closed, as it arrives);
   * one left out reads the run's clock then, so by default the bridge is
   * always caught up and a group's apply lag is the time its apply took.
   */
  lag?: {
    operationTime?: (batch: number, stream: number) => OplogTs | null;
    resumeClusterTime?: (batch: number, stream: number) => OplogTs | null;
    clusterTime?: (group: Group) => OplogTs | null;
  };
  /**
   * Called before a stream yields each batch, by index within its stream: a
   * test moves its clock here, so the time passes between batches and not
   * inside an apply.
   */
  beforeBatch?: (batch: number) => void;
  /** The writer lock (#3020, #3012). */
  lock?: {
    /** Attempts that wait before the first acquire resolves. */
    waits?: number;
    /** Why each of those attempts waits, by attempt; "held" by default. */
    waitCauses?: readonly LockWaitCause[];
    /** The transport code each of those attempts carries, by attempt; null by default. */
    waitTransports?: readonly (string | null)[];
    /** Thrown by the first acquire. */
    acquireThrows?: unknown;
    /** In the first acquisition, `held` reads true this many times, then false until the next acquire: the lock was lost. */
    heldReads?: number;
    /** true: every confirm() rejects; a number: the first that many do. */
    confirmThrows?: boolean | number;
    /** The epoch each acquisition claims, in order; 1n, 2n, ... by default. */
    epochs?: readonly (bigint | null)[];
  };
  /**
   * The caught-up heartbeat (W1 S4a). Set, the store has markCaughtUp: it logs
   * `caught-up`, records its arguments, and answers `returns` (true by
   * default) or throws `throws`. Unset, the store has none, as every fake of
   * the port had before, and the run writes none.
   */
  caughtUp?: { readonly returns?: boolean; readonly throws?: unknown; readonly onMark?: () => void };
}

class Fake {
  readonly calls: string[] = [];
  readonly applied: Group[] = [];
  readonly inits: Array<{ startAt: OplogTs; t0: OplogTs; mode?: string }> = [];
  readonly reseeds: string[] = [];
  readonly halts: string[] = [];
  readonly haltKinds: Array<HaltKind | undefined> = [];
  readonly clears: Array<{ reason: string; operator: string }> = [];
  readonly probes: Array<[StreamStart, OplogTs]> = [];
  readonly alerts: Alert[] = [];
  /** Applies, heartbeat calls, marks, clears and alerts, in order. */
  readonly log: string[] = [];
  readonly preOpenOptions: unknown[] = [];
  readonly preOpens: StreamStart[] = [];
  readonly streams: StreamStart[] = [];
  readonly grouperT0s: OplogTs[] = [];
  readonly connects: BridgeConfig[] = [];
  readonly reads: string[] = [];
  /** The writer lock's calls, in order: acquire and confirm. */
  readonly lockCalls: string[] = [];
  /** How many store, stream and probe calls ran before the first acquire. */
  callsBeforeAcquire: number | null = null;
  /** Each resumeFrom(token, epoch). */
  readonly resumedFrom: Array<[Uint8Array | null, bigint]> = [];
  /** The fence each mark carried (markHalted, then markReseedRequired, in call order). */
  readonly markFences: Array<WriterFence | undefined> = [];
  /** Each markCaughtUp(through, fence), in order. */
  readonly caughtUps: Array<{ through: OplogTs; fence: WriterFence }> = [];
  /** Each clearCaughtUp(through, fence), in order. */
  readonly caughtUpClears: Array<{ through: OplogTs; fence: WriterFence }> = [];
  acquisitions = 0;
  heldReads = 0;
  confirms = 0;
  loads = 0;
  readonly applyThrown = new Map<Group, number>();
  closed = 0;
  stdout = "";
  stderr = "";
  private readonly options: Options;
  /** The clock of the deps last built, which the default lag fields read. */
  private clock: () => Date = () => new Date("2026-10-03T00:00:00.000Z");

  constructor(options: Options = {}) {
    this.options = options;
  }

  deps(overrides: Partial<Deps<StreamedBatch, ClosedGroup>> = {}): Deps<StreamedBatch, ClosedGroup> {
    const sinksThrow = this.options.sinksThrow === true;
    const deps: Deps<StreamedBatch, ClosedGroup> = {
      alerts: {
        send: async (alert: Alert) => {
          this.log.push(`alert:${alert.kind}`);
          this.alerts.push(alert);
          if (sinksThrow) throw new Error(SENTINEL);
        },
      },
      heartbeat: {
        beat: () => {
          this.log.push("beat");
          if (sinksThrow) throw new Error(SENTINEL);
        },
        stop: () => {
          this.log.push("stop");
        },
      },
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
    this.clock = deps.now;
    return deps;
  }

  /** The run's clock as a Mongo timestamp: what a caught-up lag field reads. */
  private caughtUp(): OplogTs {
    return tsAt(this.clock().getTime());
  }

  private streamed(names: Batch, index: number, stream: number): StreamedBatch {
    const lag = this.options.lag ?? {};
    return {
      names,
      operationTime: lag.operationTime === undefined ? this.caughtUp() : lag.operationTime(index, stream),
      resumeClusterTime: lag.resumeClusterTime === undefined ? this.caughtUp() : lag.resumeClusterTime(index, stream),
    };
  }

  private closedGroup(name: Group): ClosedGroup {
    const lag = this.options.lag ?? {};
    return { name, maxClusterTime: lag.clusterTime === undefined ? this.caughtUp() : lag.clusterTime(name) };
  }

  ports(): Ports<StreamedBatch, ClosedGroup> {
    const options = this.options;
    const state = options.state === undefined ? null : options.state;
    const lock = options.lock ?? {};
    const fake = this;
    return {
      writerLock: {
        acquire: async (onWait) => {
          this.lockCalls.push("acquire");
          this.acquisitions += 1;
          const first = this.acquisitions === 1;
          if (first) {
            this.callsBeforeAcquire = this.calls.length;
            for (let attempt = 1; attempt <= (lock.waits ?? 0); attempt += 1) {
              onWait(attempt, 250, lock.waitCauses?.[attempt - 1] ?? "held", lock.waitTransports?.[attempt - 1] ?? null);
            }
            if (lock.acquireThrows !== undefined) throw lock.acquireThrows;
          }
          const epochs = lock.epochs ?? [];
          return this.acquisitions <= epochs.length ? epochs[this.acquisitions - 1]! : BigInt(this.acquisitions);
        },
        get held() {
          fake.heldReads += 1;
          return lock.heldReads === undefined || fake.acquisitions > 1 || fake.heldReads <= lock.heldReads;
        },
        confirm: async () => {
          this.lockCalls.push("confirm");
          this.confirms += 1;
          const throws = lock.confirmThrows;
          if (throws === true || (typeof throws === "number" && this.confirms <= throws)) throw new Error(SENTINEL);
        },
      },
      store: {
        init: async (bounds) => {
          this.calls.push("init");
          this.inits.push(bounds);
        },
        load: async () => {
          this.calls.push("load");
          this.loads += 1;
          if (options.loadThrows !== undefined) throw options.loadThrows;
          const reloads = options.reloads ?? [];
          return this.loads > 1 && this.loads - 2 < reloads.length ? reloads[this.loads - 2]! : state;
        },
        loadControl: async () => {
          this.calls.push("loadControl");
          return state === null
            ? null
            : { startMode: "archive-oplog", haltKind: null, resumeAt: null, routeCStaleSince: null, ...options.control };
        },
        markReseedRequired: async (code, fence) => {
          this.calls.push("markReseedRequired");
          this.log.push("markReseedRequired");
          this.reseeds.push(code);
          this.markFences.push(fence);
          if (options.markReseedRequiredThrows !== undefined) throw options.markReseedRequiredThrows;
        },
        markHalted: async (code, kind, fence) => {
          this.calls.push("markHalted");
          this.log.push("markHalted");
          this.halts.push(code);
          this.haltKinds.push(kind);
          this.markFences.push(fence);
          if (options.markHaltedThrows !== undefined) throw options.markHaltedThrows;
        },
        clearHalt: async (clear) => {
          this.calls.push("clearHalt");
          this.log.push("clearHalt");
          this.clears.push(clear);
          if (options.clearHaltThrows !== undefined) throw options.clearHaltThrows;
        },
        ...(options.caughtUp === undefined
          ? {}
          : {
              markCaughtUp: async (through: OplogTs, fence: WriterFence) => {
                this.log.push("caught-up");
                this.caughtUps.push({ through, fence });
                options.caughtUp!.onMark?.();
                if (options.caughtUp!.throws !== undefined) throw options.caughtUp!.throws;
                return options.caughtUp!.returns ?? true;
              },
              clearCaughtUp: async (through: OplogTs, fence: WriterFence) => {
                this.log.push("caught-up-cleared");
                this.caughtUpClears.push({ through, fence });
                return true;
              },
            }),
      },
      preOpen: async (start, preOpenOptions) => {
        this.calls.push("preOpen");
        this.preOpens.push(start);
        if (preOpenOptions !== undefined) this.preOpenOptions.push(preOpenOptions);
        return options.preOpen ?? { ok: true };
      },
      probe: async (start, t0) => {
        this.calls.push("probe");
        this.probes.push([start, t0]);
        const probe = options.probe ?? { ok: true, applied: true };
        if ("throws" in probe) throw probe.throws;
        return probe;
      },
      stream: (start) => {
        this.calls.push("stream");
        this.streams.push(start);
        const opened = this.streams.length;
        const batches = opened === 1 ? (options.batches ?? []) : (options.restreams?.[opened - 2] ?? []);
        const streamThrows = opened === 1 ? options.streamThrows : undefined;
        return (async function* () {
          for (const [index, batch] of batches.entries()) {
            options.beforeBatch?.(index);
            yield fake.streamed(batch, index, opened);
          }
          if (streamThrows !== undefined) throw streamThrows;
        })();
      },
      grouper: (t0) => {
        this.calls.push("grouper");
        this.grouperT0s.push(t0);
        const openFlags = options.open;
        const close = (batch: StreamedBatch) => batch.names.map((name) => this.closedGroup(name));
        if (openFlags === undefined) return { push: close };
        let pushed = 0;
        return {
          push: (batch: StreamedBatch) => {
            pushed += 1;
            return close(batch);
          },
          get open() {
            return openFlags[pushed - 1] ?? false;
          },
        };
      },
      applier: {
        apply: async ({ name: group }) => {
          const throws = options.applyThrows;
          if (throws?.group === group) {
            const thrown = (this.applyThrown.get(group) ?? 0) + 1;
            this.applyThrown.set(group, thrown);
            if (thrown <= (throws.times ?? 1)) throw throws.error;
          }
          this.applied.push(group);
          this.log.push(`apply:${group}`);
          return options.outcome === undefined ? { rows: 1 } : options.outcome(group);
        },
        resumeFrom: (token, epoch) => {
          this.resumedFrom.push([token, epoch]);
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
    // A transaction pooler would split the writer lock from its session (#3020, #3012).
    [["run"], { ...ENV, SYNC_BRIDGE_PG_URL: `postgresql://bridge_rw:${PASSWORD}@${HOST}:6432/gogocash?sslmode=verify-full` }, "PG_URL_POOLER"],
    [["run"], { ...ENV, SYNC_BRIDGE_REGISTER_STATUS: "signed" }, "REGISTER_FILE_MISSING"],
    [["run"], { ...ENV, SYNC_BRIDGE_REGISTER_FILE: "sentinel-register-dir/register.json" }, "REGISTER_FILE_INVALID"],
    [["run"], { ...ENV, SYNC_BRIDGE_CANARY_PLAN_FILE: "sentinel-canary-dir/plan.json" }, "CANARY_PLAN_FILE_INVALID"],
  ] as const) {
    const fake = new Fake({ state: streaming(TOKEN) });
    assert.equal(await main(argv, fake.deps({ env })), EXIT.USAGE, `${JSON.stringify(argv)} -> ${code}`);
    assert.equal(fake.connects.length, 0);
    assert.match(fake.stderr, new RegExp(`\\b${code}\\b`));
    assertValueFree(fake);
  }
});

test("main() never runs a reverse command: exit 2 before connecting, even with the reverse variables set (#3016)", async () => {
  // bin/sync-bridge.ts sends the reverse commands to src/reverse/service.ts;
  // a forward composition handed one refuses it rather than running the bridge.
  const env = {
    ...ENV,
    SYNC_BRIDGE_REVERSE_MONGO_URI: `mongodb://bridge_reverse:${PASSWORD}@${HOST}:27017/gogocash`,
    SYNC_BRIDGE_REVERSE_PG_URL: `postgresql://bridge_reverse:${PASSWORD}@${HOST}:5432/gogocash?sslmode=verify-full`,
    SYNC_BRIDGE_ECHO_KEY_FILE: "/sentinel/echo.key",
  };
  for (const argv of [["reverse-run"], ["reverse-init"], ["reverse-run", env.SYNC_BRIDGE_REVERSE_PG_URL]]) {
    const fake = new Fake({ state: streaming(TOKEN) });
    assert.equal(await main(argv, fake.deps({ env })), EXIT.USAGE, argv[0]);
    assert.equal(fake.connects.length, 0);
    assert.match(fake.stderr, /\bUSAGE\b/);
    assert.equal(fake.stdout, "");
    assertValueFree(fake);
    assert.ok(!fake.output().includes("bridge_reverse") && !fake.output().includes("/sentinel/"), "nothing of the reverse values is echoed");
  }
});

test("a disposition register the files refuse exits 2 from connect, never echoing a path", async () => {
  const fake = new Fake({ state: streaming(TOKEN) });
  const error = new DispositionInputError("register-unreadable", "absent.json");
  const code = await main(
    ["run"],
    fake.deps({
      connect: async () => {
        throw error;
      },
    }),
  );
  assert.equal(code, EXIT.USAGE);
  assert.match(fake.stderr, /^sync-bridge: register-unreadable: absent.json\n$/);
  assert.equal(fake.connects.length, 0);
  assert.equal(fake.closed, 0);
  assertValueFree(fake);
});

test("a canary plan the hook refuses exits 2 from connect, never echoing a path or id", async () => {
  const fake = new Fake({ state: streaming(TOKEN) });
  const error = new CanaryWithholdError("canary-plan-unreadable", "absent.json");
  const code = await main(
    ["run"],
    fake.deps({
      connect: async () => {
        throw error;
      },
    }),
  );
  assert.equal(code, EXIT.USAGE);
  assert.match(fake.stderr, /^sync-bridge: canary-plan-unreadable: absent.json\n$/);
  assert.equal(fake.connects.length, 0);
  assert.equal(fake.closed, 0);
  assertValueFree(fake);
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
  assert.deepEqual(fake.inits, [{ startAt: START_AT, t0: T0, mode: "archive-oplog" }]);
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
    // Only a MongoServerError's codeName is stored; a network error is network-error whatever it carries.
    [Object.assign(new Error(SENTINEL), { name: "MongoNetworkError", codeName: "HostUnreachable" }), "network-error"],
    [SENTINEL, "unexpected-error"],
    [null, "unexpected-error"],
  ] as const) {
    const fake = new Fake({ state: streaming(TOKEN), batches: [["g1"]], streamThrows: error });
    assert.equal(await main(["run"], fake.deps()), EXIT.HALTED, code);
    assert.deepEqual(fake.halts, [code]);
    assert.deepEqual(fake.applied, ["g1"]);
    assertValueFree(fake);
    assert.ok(!fake.output().includes("HostUnreachable"), "a codeName outside a MongoServerError is never printed");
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

// ------------------------------------------------------------------ S4: empty-oplog fallback

const KEY = "mongo/sentinelkeylabel-2026-10-03T030000Z.archive.gz";
const KEY_START: OplogTs = { t: Date.UTC(2026, 9, 3, 3, 0, 0) / 1000 - 600, i: 0 };
const EMPTY_META = JSON.stringify({ schema: "archive-meta/v1", namespaces: [], oplog: { entries: 0, first_ts: null, last_ts: null } });

test("init with an empty-oplog archive and --archive-key records the fallback start and mode, never the key", async () => {
  const fake = new Fake({ state: null });
  const code = await main(["init", "--archive-meta", "/a.json", "--archive-key", KEY], fake.deps({ readFile: async () => EMPTY_META }));
  assert.equal(code, EXIT.OK);
  assert.deepEqual(fake.inits, [{ startAt: KEY_START, t0: KEY_START, mode: "empty-oplog-fallback" }]);
  assert.match(fake.stdout, /empty-oplog-fallback/);
  assert.match(fake.stdout, new RegExp(`Timestamp\\(${KEY_START.t}, 0\\)`));
  assert.match(fake.stdout, /_src_ts/);
  assert.ok(!fake.output().includes("sentinelkeylabel"), "the key is never printed");
  assertValueFree(fake);
});

test("init with oplog bounds records mode archive-oplog; a key there, or a bad key, is refused before connecting", async () => {
  const fake = new Fake({ state: null });
  assert.equal(await main(["init", "--archive-meta", "/a.json"], fake.deps()), EXIT.OK);
  assert.deepEqual(fake.inits, [{ startAt: START_AT, t0: T0, mode: "archive-oplog" }]);
  assert.match(fake.stdout, /archive-oplog/);

  for (const [meta, key, refusal] of [
    [META, KEY, "ARCHIVE_KEY_UNEXPECTED"],
    [EMPTY_META, "mongo/.incoming/sentinelkeylabel-2026-10-03T030000Z.archive.gz", "ARCHIVE_KEY_INVALID"],
  ] as const) {
    const refused = new Fake({ state: null });
    const exit = await main(["init", "--archive-meta", "/a.json", "--archive-key", key], refused.deps({ readFile: async () => meta }));
    assert.equal(exit, EXIT.USAGE, refusal);
    assert.match(refused.stderr, new RegExp(refusal));
    assert.equal(refused.connects.length, 0);
    assert.ok(!refused.output().includes("sentinelkeylabel"));
  }
});

// ------------------------------------------------------------------ S4: heartbeat and alerts in run

test("the heartbeat beats after each committed group and after an idle healthy batch, and stops when the stream ends", async () => {
  const fake = new Fake({ state: streaming(TOKEN), batches: [["g1", "g2"], [], [], ["g3"]], open: [false, false, true, false] });
  assert.equal(await main(["run"], fake.deps()), EXIT.OK);
  assert.deepEqual(fake.log, [
    "apply:g1",
    "beat",
    "apply:g2",
    "beat",
    // An empty batch with no open group: idle and healthy.
    "beat",
    // An empty batch while a group is still open: no beat.
    "apply:g3",
    "beat",
    "stop",
    "stop",
  ]);
  assert.deepEqual(fake.alerts, []);
});

test("without grouper.open an empty batch never beats, and run works with no heartbeat or alert sink", async () => {
  const fake = new Fake({ state: streaming(TOKEN), batches: [[], ["g1"], []] });
  assert.equal(await main(["run"], fake.deps()), EXIT.OK);
  assert.deepEqual(fake.log, ["apply:g1", "beat", "stop", "stop"]);

  const bare = new Fake({ state: streaming(TOKEN), batches: [["g1"]], applyThrows: { group: "g1", error: new Error(SENTINEL) } });
  assert.equal(await main(["run"], bare.deps({ heartbeat: undefined, alerts: undefined })), EXIT.HALTED);
  assert.match(bare.stderr, /alert halt \(unexpected-error\)/, "the alert is printed even without a sink");
});

test("a halt stops the heartbeat before the mark and never beats again; the halt alert carries code and ns", async () => {
  const error = Object.assign(new Error(SENTINEL), { name: "HaltError", code: "image-missing", ns: "db.c" });
  const fake = new Fake({ state: streaming(TOKEN), batches: [["g1", "g2", "g3"]], open: [false], applyThrows: { group: "g2", error } });
  assert.equal(await main(["run"], fake.deps()), EXIT.HALTED);
  assert.deepEqual(fake.log, ["apply:g1", "beat", "stop", "markHalted", "alert:halt", "stop"]);
  assert.deepEqual(fake.alerts, [{ kind: "halt", code: "image-missing", ns: "db.c" }]);
  assert.deepEqual(fake.haltKinds, ["apply"]);
  assert.match(fake.stderr, /alert halt \(image-missing\) in db\.c/);
  assertValueFree(fake);
});

test("the halt kind follows the error: HaltError apply, CaptureError capture, MongoServerError server, else unexpected", async () => {
  for (const [error, code, kind] of [
    [Object.assign(new Error(SENTINEL), { name: "HaltError", code: "transform-failed" }), "transform-failed", "apply"],
    [Object.assign(new Error(SENTINEL), { name: "CaptureError", code: "malformed-event" }), "malformed-event", "capture"],
    [Object.assign(new Error(SENTINEL), { name: "MongoServerError", code: 11000, codeName: "DuplicateKey" }), "DuplicateKey", "server"],
    [Object.assign(new Error(SENTINEL), { name: "MongoServerError", code: 1 }), "unexpected-error", "server"],
    [new TypeError(SENTINEL), "unexpected-error", "unexpected"],
    [SENTINEL, "unexpected-error", "unexpected"],
  ] as const) {
    const fake = new Fake({ state: streaming(TOKEN), batches: [["g1"]], streamThrows: error });
    assert.equal(await main(["run"], fake.deps()), EXIT.HALTED, code);
    assert.deepEqual(fake.halts, [code]);
    assert.deepEqual(fake.haltKinds, [kind], code);
    assert.deepEqual(fake.alerts, [{ kind: "halt", code, ns: null }]);
    assertValueFree(fake);
  }
});

test("a transient driver failure (network, network timeout, server selection) halts as kind server with network-error", async () => {
  // A server halt needs the clear-halt probe only to open the stream, which
  // is exactly what proves a network blip is over.
  for (const error of [
    new MongoNetworkError(SENTINEL),
    new MongoNetworkTimeoutError(SENTINEL),
    new MongoServerSelectionError(SENTINEL, {} as never),
  ]) {
    const fake = new Fake({ state: streaming(TOKEN), batches: [["g1"]], streamThrows: error });
    assert.equal(await main(["run"], fake.deps()), EXIT.HALTED, error.name);
    assert.deepEqual(fake.halts, ["network-error"], error.name);
    assert.deepEqual(fake.haltKinds, ["server"], error.name);
    assert.deepEqual(fake.alerts, [{ kind: "halt", code: "network-error", ns: null }]);
    assertValueFree(fake);
  }
});

test("a pre-open verdict marks with kind pre-open, stops the heartbeat first and alerts", async () => {
  const halted = new Fake({ state: streaming(null), preOpen: { ok: false, code: "PREIMAGE_EXPIRY_OFF", reseed: false } });
  assert.equal(await main(["run"], halted.deps()), EXIT.HALTED);
  assert.deepEqual(halted.haltKinds, ["pre-open"]);
  assert.deepEqual(halted.log, ["stop", "markHalted", "alert:halt", "stop"]);
  assert.deepEqual(halted.alerts, [{ kind: "halt", code: "PREIMAGE_EXPIRY_OFF", ns: null }]);

  const reseed = new Fake({ state: streaming(null), preOpen: { ok: false, code: "START_BEFORE_OPLOG", reseed: true } });
  assert.equal(await main(["run"], reseed.deps()), EXIT.RESEED_REQUIRED);
  assert.deepEqual(reseed.log, ["stop", "markReseedRequired", "alert:reseed-required", "alert:route-c-stale", "stop"]);
  assert.deepEqual(reseed.alerts, [
    { kind: "reseed-required", code: "START_BEFORE_OPLOG", ns: null },
    { kind: "route-c-stale", code: "START_BEFORE_OPLOG", ns: null },
  ]);
  assert.match(reseed.stderr, /alert route-c-stale/);
});

test("a lost resume point alerts reseed-required and route-c-stale after the mark, and never beats after it", async () => {
  const error = Object.assign(new Error(SENTINEL), { name: "MongoServerError", code: 286, codeName: "ChangeStreamHistoryLost" });
  const fake = new Fake({ state: streaming(TOKEN), batches: [["g1"]], open: [false], streamThrows: error });
  assert.equal(await main(["run"], fake.deps()), EXIT.RESEED_REQUIRED);
  assert.deepEqual(fake.log, ["apply:g1", "beat", "stop", "markReseedRequired", "alert:reseed-required", "alert:route-c-stale", "stop"]);
  assert.deepEqual(fake.alerts.map((alert) => [alert.kind, alert.code]), [
    ["reseed-required", "ChangeStreamHistoryLost"],
    ["route-c-stale", "ChangeStreamHistoryLost"],
  ]);
});

test("refusing a stored HALTED or RESEED_REQUIRED store at start sends no alert and never beats", async () => {
  for (const stored of ["HALTED", "RESEED_REQUIRED"] as const) {
    const fake = new Fake({ state: { ...streaming(TOKEN), state: stored, reason: "image-missing" } });
    await main(["run"], fake.deps());
    assert.deepEqual(fake.alerts, [], stored);
    assert.ok(!fake.log.includes("beat"));
    assert.ok(!fake.stderr.includes("alert"));
  }
});

test("outcome.rebuilt alerts image-rebuilt once per valid namespace and prints nothing else of it", async () => {
  const fake = new Fake({
    state: streaming(TOKEN),
    batches: [["g1", "g2"]],
    open: [false],
    outcome: (group) => (group === "g1" ? { rebuilt: ["db.c", `db.${SENTINEL} {"x":1}`, 5, "db.d"] } : { rebuilt: "db.c" }),
  });
  assert.equal(await main(["run"], fake.deps()), EXIT.OK);
  assert.deepEqual(fake.alerts, [
    { kind: "image-rebuilt", code: "image-rebuilt", ns: "db.c" },
    { kind: "image-rebuilt", code: "image-rebuilt", ns: "db.d" },
  ]);
  // The batch closed groups, so it is not an idle beat.
  assert.deepEqual(fake.log, ["apply:g1", "beat", "alert:image-rebuilt", "alert:image-rebuilt", "apply:g2", "beat", "stop", "stop"]);
  assertValueFree(fake);
});

test("image-rebuilt pages at most once per namespace per hour with a count, and the apply loop never waits for a page", async () => {
  let clock = Date.parse("2026-10-03T00:00:00.000Z");
  const fake = new Fake({
    state: streaming(TOKEN),
    batches: [["g1", "g2", "g3"], ["g4"]],
    open: [false, false],
    // g4's batch arrives, and g4 commits, an hour and a minute after the first page.
    beforeBatch: (batch) => {
      if (batch === 1) clock += 61 * 60_000;
    },
    outcome: (group) => ({ rebuilt: group === "g2" ? ["db.c", "db.d"] : ["db.c"] }),
  });
  const sent: Alert[] = [];
  let release = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const deps = fake.deps({
    now: () => new Date(clock),
    // A paging endpoint that never answers while the run lasts.
    alerts: {
      send: async (alert: Alert) => {
        sent.push(alert);
        await blocked;
      },
    },
  });
  const outcome = await Promise.race([
    main(["run"], deps),
    new Promise((resolve) => setTimeout(() => resolve("waited for the page"), 2_000)),
  ]);
  release();
  assert.equal(outcome, EXIT.OK);
  assert.deepEqual(fake.applied, ["g1", "g2", "g3", "g4"]);
  assert.deepEqual(
    sent.map((alert) => [alert.kind, alert.ns]),
    [
      ["image-rebuilt", "db.c"],
      ["image-rebuilt", "db.d"],
      ["image-rebuilt", "db.c"],
    ],
  );
  // The second page for db.c counts the three groups since the first.
  assert.match(fake.stderr, /alert image-rebuilt \(image-rebuilt\) in db\.c; 1 rebuilt group since the last page for it/);
  assert.match(fake.stderr, /alert image-rebuilt \(image-rebuilt\) in db\.c; 3 rebuilt groups since the last page for it/);
  assertValueFree(fake);
});

test("a throwing heartbeat or alert sink never halts the run and is reported by error name only", async () => {
  const fake = new Fake({ state: streaming(TOKEN), batches: [["g1"]], open: [false], outcome: () => ({ rebuilt: ["db.c"] }), sinksThrow: true });
  assert.equal(await main(["run"], fake.deps()), EXIT.OK);
  assert.deepEqual(fake.applied, ["g1"]);
  assert.deepEqual(fake.halts, []);
  assert.match(fake.stderr, /heartbeat failed \(Error\)/);
  assert.match(fake.stderr, /alert sink failed \(Error\)/);
  assertValueFree(fake);
});

// ------------------------------------------------------------------ #3020: the dead-man's lag gate and lag-high (plan §7.5)

/** The fake run's clock, and a Mongo timestamp `seconds` before it. */
const RUN_AT = Date.parse("2026-10-03T00:00:00.000Z");
const behind = (seconds: number) => tsAt(RUN_AT - seconds * 1000);

test("a bridge that commits groups 10 minutes behind operationTime never pings the dead-man (plan §7.5)", async () => {
  const fake = new Fake({
    state: streaming(TOKEN),
    batches: [["g1", "g2"], [], ["g3"]],
    open: [false, false, false],
    lag: { operationTime: () => behind(0), resumeClusterTime: () => behind(600), clusterTime: () => behind(600) },
  });
  assert.equal(await main(["run"], fake.deps()), EXIT.OK);
  // Committed, and idle with nothing pending, but 600 s behind: silent. The
  // first commit's 600 s apply lag pages lag-high once.
  assert.deepEqual(fake.log, ["apply:g1", "alert:lag-high", "apply:g2", "apply:g3", "stop", "stop"]);
  assertValueFree(fake);
});

test("the dead-man is pinged only once the stream is within 60 s of operationTime, and on an idle source while caught up", async () => {
  // Stream order: each batch's postBatchResumeToken is no later than the next batch's groups.
  const groupBehind: Record<string, number> = { g1: 600, g2: 61, g3: 60, g4: 1 };
  const batchBehind = [600, 61, 60, 0, 1, 0];
  const fake = new Fake({
    state: streaming(TOKEN),
    batches: [["g1"], ["g2"], ["g3"], [], ["g4"], []],
    open: [false, false, false, false, true, false],
    lag: {
      operationTime: () => behind(0),
      resumeClusterTime: (batch) => behind(batchBehind[batch]!),
      clusterTime: (group) => behind(groupBehind[group]!),
    },
  });
  assert.equal(await main(["run"], fake.deps()), EXIT.OK);
  assert.deepEqual(fake.log, [
    "apply:g1",
    "alert:lag-high",
    // 61 s behind: still silent.
    "apply:g2",
    // 60 s behind: within the limit.
    "apply:g3",
    "beat",
    // Idle, caught up.
    "beat",
    "apply:g4",
    "beat",
    // g4's batch left a group open, so it was not idle; the next batch is.
    "beat",
    "stop",
    "stop",
  ]);
});

test("an idle source pings the dead-man from the postBatchResumeToken alone while it is within 60 s of operationTime, with no commit in the pass", async () => {
  // No group commits, so only the idle batches can move the high-water mark.
  for (const [secs, beats] of [
    [0, true],
    [60, true],
    [61, false],
  ] as const) {
    const fake = new Fake({
      state: streaming(TOKEN),
      batches: [[], []],
      open: [false, false],
      lag: { operationTime: () => behind(0), resumeClusterTime: () => behind(secs) },
    });
    assert.equal(await main(["run"], fake.deps()), EXIT.OK, `${secs} s behind`);
    assert.deepEqual(fake.log, beats ? ["beat", "beat", "stop", "stop"] : ["stop", "stop"], `${secs} s behind`);
    assert.deepEqual(fake.applied, []);
  }
});

test("a re-taken lock learns the new stream's position from its own replies: the old stream's high-water mark and operationTime never ping", async () => {
  for (const [label, lag] of [
    // The new stream is idle 10 minutes behind its operationTime.
    ["behind", { operationTime: () => behind(0), resumeClusterTime: (_batch: number, stream: number) => behind(stream === 1 ? 0 : 600) }],
    // The new stream's replies carry no operationTime.
    ["no operationTime", { operationTime: (_batch: number, stream: number) => (stream === 1 ? behind(0) : null) }],
  ] as const) {
    // The first stream is idle and caught up, then the lock is lost at its second batch.
    const fake = new Fake({ state: streaming(TOKEN), batches: [[], []], open: [false, false], lock: { heldReads: 1 }, restreams: [[[], []]], lag });
    assert.equal(await main(["run"], fake.deps()), EXIT.OK, label);
    assert.deepEqual(fake.lockCalls, ["acquire", "acquire"], label);
    assert.equal(fake.streams.length, 2, label);
    assert.deepEqual(fake.log, ["beat", "stop", "stop"], label);
  }
});

test("an operationTime the replies stopped carrying is unknown 60 s after the last reply that did: the dead-man goes silent", async () => {
  let clock = RUN_AT;
  const fake = new Fake({
    state: streaming(TOKEN),
    batches: [[], [], []],
    open: [false, false, false],
    // Only the first reply carries an operationTime; each token keeps up with the clock.
    lag: { operationTime: (batch) => (batch === 0 ? tsAt(clock) : null) },
    beforeBatch: (batch) => {
      clock += [0, 60_000, 1_000][batch]!;
    },
  });
  assert.equal(await main(["run"], fake.deps({ now: () => new Date(clock) })), EXIT.OK);
  // 0 s and 60 s after the first batch: pinged; 61 s after it: silent.
  assert.deepEqual(fake.log, ["beat", "beat", "stop", "stop"]);
});

test("a closed group that waited more than 60 s since its batch arrived keeps the dead-man silent until a fresh batch", async () => {
  for (const [waited, beats] of [
    [61_000, false],
    [60_000, true],
  ] as const) {
    let clock = RUN_AT;
    const fake = new Fake({
      state: streaming(TOKEN),
      batches: [["g1", "g2"], []],
      open: [false, false],
      outcome: (group) => {
        if (group === "g1") clock += waited;
        return { rows: 1 };
      },
    });
    assert.equal(await main(["run"], fake.deps({ now: () => new Date(clock) })), EXIT.OK);
    // Both groups' clusterTimes are fixed as their batch arrives, so each
    // commits `waited` after its clusterTime and g1 pages lag-high either
    // way: only the wait decides the beat.
    const committed = beats
      ? ["apply:g1", "beat", "alert:lag-high", "apply:g2", "beat"]
      : ["apply:g1", "alert:lag-high", "apply:g2"];
    assert.deepEqual(fake.log, [...committed, "beat", "stop", "stop"], `waited ${waited} ms`);
  }
});

test("without an operationTime, or idle without the postBatchResumeToken's clusterTime, the dead-man is never pinged", async () => {
  for (const [label, lag] of [
    ["no operationTime", { operationTime: () => null }],
    ["no clusterTime anywhere", { clusterTime: () => null, resumeClusterTime: () => null }],
  ] as const) {
    const fake = new Fake({ state: streaming(TOKEN), batches: [[], ["g1"], []], open: [false, false, false], lag });
    assert.equal(await main(["run"], fake.deps()), EXIT.OK, label);
    assert.deepEqual(fake.log, ["apply:g1", "stop", "stop"], label);
  }
  // A caught-up group still pings when the idle batches carry no resume clusterTime.
  const fake = new Fake({ state: streaming(TOKEN), batches: [[], ["g1"], []], open: [false, false, false], lag: { resumeClusterTime: () => null } });
  assert.equal(await main(["run"], fake.deps()), EXIT.OK);
  assert.deepEqual(fake.log, ["apply:g1", "beat", "beat", "stop", "stop"]);
});

test("lag-high pages at most once per 5 minutes while the p99 apply lag exceeds 15 s, with counts only, and never waits for the page", async () => {
  let clock = RUN_AT;
  const fake = new Fake({
    state: streaming(TOKEN),
    batches: [["g1"], ["g2"], ["g3"], ["g4"]],
    open: [false, false, false, false],
    // Every group commits 20 s after its clusterTime.
    lag: { clusterTime: () => tsAt(clock - 20_000) },
    beforeBatch: (batch) => {
      clock += [0, 60_000, 250_000, 1_000][batch]!;
    },
  });
  const sent: Alert[] = [];
  let release = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const deps = fake.deps({
    now: () => new Date(clock),
    // A paging endpoint that never answers while the run lasts.
    alerts: {
      send: async (alert: Alert) => {
        sent.push(alert);
        await blocked;
      },
    },
  });
  const outcome = await Promise.race([
    main(["run"], deps),
    new Promise((resolve) => setTimeout(() => resolve("waited for the page"), 2_000)),
  ]);
  release();
  assert.equal(outcome, EXIT.OK);
  assert.deepEqual(fake.applied, ["g1", "g2", "g3", "g4"]);
  // g1 pages; g2 (1 min later) does not; g3 (5 min 10 s after g1, which has
  // left the window) pages again; g4 does not.
  assert.deepEqual(sent, [
    { kind: "lag-high", code: "apply-lag-p99-high", ns: null },
    { kind: "lag-high", code: "apply-lag-p99-high", ns: null },
  ]);
  const lines = fake.stderr.split("\n").filter((line) => line.includes("alert lag-high"));
  assert.deepEqual(lines, [
    "sync-bridge: alert lag-high (apply-lag-p99-high); the apply-lag p99 over the last 5 min is above 15 s (at most 30 s): 1 of 1 group took longer from clusterTime to commit",
    "sync-bridge: alert lag-high (apply-lag-p99-high); the apply-lag p99 over the last 5 min is above 15 s (at most 30 s): 2 of 2 groups took longer from clusterTime to commit",
  ]);
  // Lagging but caught up to operationTime within 60 s: the dead-man is still pinged.
  assert.ok(fake.log.includes("beat"));
  assertValueFree(fake);
});

test("a p99 apply lag of exactly 15 s never pages lag-high, and the lag line is printed once per 5 minutes with counts only", async () => {
  let clock = RUN_AT;
  const fake = new Fake({
    state: streaming(TOKEN),
    batches: [["g1"], ["g2"], ["g3"]],
    open: [false, false, false],
    // Each batch reports an operationTime 2 s before it arrives, and its group a clusterTime 15 s before.
    lag: { clusterTime: () => tsAt(clock - 15_000), operationTime: () => tsAt(clock - 2_000) },
    beforeBatch: (batch) => {
      if (batch === 2) clock += 310_000;
    },
  });
  assert.equal(await main(["run"], fake.deps({ now: () => new Date(clock) })), EXIT.OK);
  assert.deepEqual(fake.alerts, []);
  const lines = fake.stdout.split("\n").filter((line) => line.startsWith("sync-bridge: lag:"));
  // Printed after g3's batch, 5 min 10 s in, when g1 and g2 have left the
  // window; g3's clusterTime is 13 s before its batch's operationTime.
  assert.deepEqual(lines, [
    "sync-bridge: lag: 1 group committed in the last 5 min, apply lag p50 at most 15 s and p99 at most 15 s; the stream is 13 s behind operationTime",
  ]);
  assertValueFree(fake);
});

// ------------------------------------------------------------------ S4: clear-halt

const CLEAR = ["clear-halt", "--reason", "transform-failed", "--operator", "kunanon", "--environment", "preview"];
const RESUME_AT: OplogTs = { t: 1_700_000_200, i: 3 };

function halted(reason: string | null = "transform-failed", token: Uint8Array | null = TOKEN): CheckpointState {
  return { ...streaming(token), state: "HALTED", reason };
}

const ledgerCheck = (await import(new URL("../../../scripts/check-migration-ledger.mjs", import.meta.url).href)) as {
  validateEntry(text: string): string[];
};

/** The ledger draft clear-halt printed, from its front matter on. */
function draftOf(fake: Fake): string {
  const at = fake.stdout.indexOf("---\nstep_id:");
  assert.ok(at >= 0, "clear-halt prints a ledger draft");
  return fake.stdout.slice(at);
}

test("clear-halt: before init exits 5; RESEED_REQUIRED exits 3; neither writes or probes", async () => {
  const none = new Fake({ state: null });
  assert.equal(await main(CLEAR, none.deps()), EXIT.NOT_INITIALISED);
  assert.deepEqual(none.calls, ["load"]);

  const reseed = new Fake({ state: { ...halted(), state: "RESEED_REQUIRED", reason: "transform-failed" } });
  assert.equal(await main(CLEAR, reseed.deps()), EXIT.RESEED_REQUIRED);
  assert.deepEqual(reseed.calls, ["load"]);
  assert.match(reseed.stderr, /RESEED_REQUIRED/);
  assert.match(reseed.stderr, /re-seed/);
  assert.deepEqual(reseed.alerts, []);
});

test("clear-halt: STREAMING exits 2 not-halted, and a different stored reason exits 2 reason-mismatch", async () => {
  const running = new Fake({ state: streaming(TOKEN) });
  assert.equal(await main(CLEAR, running.deps()), EXIT.USAGE);
  assert.match(running.stderr, /not-halted/);
  assert.deepEqual(running.calls, ["load"]);

  for (const reason of ["image-missing", null, `${SENTINEL} {"_id": 1}`]) {
    const other = new Fake({ state: halted(reason) });
    assert.equal(await main(CLEAR, other.deps()), EXIT.USAGE);
    assert.match(other.stderr, /reason-mismatch/);
    assert.deepEqual(other.calls, ["load"]);
    assertValueFree(other);
  }
});

test("clear-halt: a passing check and an applied probe clear the halt, alert halt-cleared and print a valid ledger draft", async () => {
  const fake = new Fake({ state: halted(), control: { haltKind: "apply", resumeAt: RESUME_AT } });
  assert.equal(await main(CLEAR, fake.deps()), EXIT.OK);
  assert.deepEqual(fake.calls, ["load", "loadControl", "preOpen", "probe", "clearHalt"]);
  assert.deepEqual(fake.preOpens, [{ kind: "resume", token: TOKEN }]);
  assert.deepEqual(fake.preOpenOptions, [{ resumeAt: RESUME_AT }]);
  assert.deepEqual(fake.probes, [[{ kind: "resume", token: TOKEN }, T0]]);
  assert.deepEqual(fake.clears, [{ reason: "transform-failed", operator: "kunanon" }]);
  assert.deepEqual(fake.alerts, [{ kind: "halt-cleared", code: "transform-failed", ns: null }]);
  assert.deepEqual(fake.reseeds, []);
  assert.deepEqual(fake.halts, []);
  const draft = draftOf(fake);
  assert.deepEqual(ledgerCheck.validateEntry(draft), []);
  assert.match(draft, /^step_id: d4-clear-halt$/m);
  assert.match(draft, /^environment: preview$/m);
  assert.match(draft, /^operator: kunanon$/m);
  assert.match(draft, /^applied_at: 2026-10-03T00:00:00Z$/m);
  assert.match(draft, /applied one group and rolled it back/);
  assert.equal(fake.closed, 1);
  assertValueFree(fake);
});

test("clear-halt: without a stored token the check and the probe use the archive start", async () => {
  const fake = new Fake({ state: halted("transform-failed", null), control: { haltKind: "capture" } });
  assert.equal(await main(CLEAR, fake.deps()), EXIT.OK);
  assert.deepEqual(fake.preOpens, [{ kind: "archive", startAt: START_AT }]);
  assert.deepEqual(fake.preOpenOptions, [{ resumeAt: null }]);
  assert.deepEqual(fake.probes, [[{ kind: "archive", startAt: START_AT }, T0]]);
});

test("clear-halt: a pre-open halt skips the probe once the check passes", async () => {
  const argv = ["clear-halt", "--reason", "PREIMAGE_EXPIRY_OFF", "--operator", "kunanon", "--environment", "production"];
  const options = { state: halted("PREIMAGE_EXPIRY_OFF"), control: { haltKind: "pre-open" as const } };
  const plan = new Fake(options);
  assert.equal(await main(argv, plan.deps()), EXIT.USAGE);
  const fake = new Fake(options);
  assert.equal(await main([...argv, "--confirm-plan-digest", digestOf(plan)], fake.deps()), EXIT.OK);
  assert.ok(!fake.calls.includes("probe"));
  assert.deepEqual(fake.clears, [{ reason: "PREIMAGE_EXPIRY_OFF", operator: "kunanon" }]);
  assert.match(draftOf(fake), /did not run/);
  assert.match(draftOf(fake), /^environment: production$/m);
});

const CLEAR_PRODUCTION = ["clear-halt", "--reason", "transform-failed", "--operator", "kunanon", "--environment", "production"];

/** The plan_digest a clear-halt run printed. */
function digestOf(fake: Fake): string {
  const match = /^sync-bridge: plan_digest: ([0-9a-f]{16})$/m.exec(fake.stdout);
  assert.ok(match, "clear-halt prints its plan digest");
  return match[1]!;
}

test("clear-halt on production: without --confirm-plan-digest it checks and probes, prints the plan digest and clears nothing", async () => {
  const fake = new Fake({ state: halted(), control: { haltKind: "apply", resumeAt: RESUME_AT } });
  assert.equal(await main(CLEAR_PRODUCTION, fake.deps()), EXIT.USAGE);
  assert.deepEqual(fake.calls, ["load", "loadControl", "preOpen", "probe"]);
  assert.match(fake.stderr, /confirmation-required/);
  assert.match(fake.stderr, /founder/);
  digestOf(fake);
  assert.deepEqual(fake.clears, []);
  assert.deepEqual(fake.halts, []);
  assert.deepEqual(fake.reseeds, []);
  assert.deepEqual(fake.alerts, []);
  assert.ok(!fake.stdout.includes("step_id"), "no ledger draft before the clear");
  assertValueFree(fake);
});

test("clear-halt on production: the printed digest clears; one from another state, environment or target does not", async () => {
  const options = { state: halted(), control: { haltKind: "apply" as const, resumeAt: RESUME_AT } };
  const plan = new Fake(options);
  await main(CLEAR_PRODUCTION, plan.deps());
  const digest = digestOf(plan);

  const confirmed = new Fake(options);
  assert.equal(await main([...CLEAR_PRODUCTION, "--confirm-plan-digest", digest], confirmed.deps()), EXIT.OK);
  assert.deepEqual(confirmed.clears, [{ reason: "transform-failed", operator: "kunanon" }]);
  assert.match(draftOf(confirmed), new RegExp(`^plan_digest: ${digest}$`, "m"));
  assert.deepEqual(ledgerCheck.validateEntry(draftOf(confirmed)), []);

  // The digest binds what the founder approved: a moved resume point, another
  // probe outcome, the preview plan or another target all refuse.
  const preview = new Fake(options);
  await main(CLEAR, preview.deps());
  const previewDigest = /^sync-bridge: plan_digest: ([0-9a-f]{16})$/m.exec(preview.stdout)?.[1];
  assert.ok(previewDigest !== undefined && previewDigest !== digest);
  const otherTarget = {
    ...ENV,
    SYNC_BRIDGE_PG_URL: ENV.SYNC_BRIDGE_PG_URL.replace("/gogocash?", "/gogocash_other?"),
  };
  for (const [label, fake, argv, env] of [
    ["resume point", new Fake({ ...options, control: { ...options.control, resumeAt: { t: RESUME_AT.t + 1, i: 1 } } }), [...CLEAR_PRODUCTION, "--confirm-plan-digest", digest], ENV],
    ["probe", new Fake({ ...options, probe: { ok: true, applied: false }, control: { haltKind: "server" as const, resumeAt: RESUME_AT } }), [...CLEAR_PRODUCTION, "--confirm-plan-digest", digest], ENV],
    ["environment", new Fake(options), [...CLEAR_PRODUCTION, "--confirm-plan-digest", previewDigest], ENV],
    ["target", new Fake(options), [...CLEAR_PRODUCTION, "--confirm-plan-digest", digest], otherTarget],
  ] as const) {
    assert.equal(await main(argv, fake.deps({ env })), EXIT.USAGE, label);
    assert.match(fake.stderr, /plan-digest-mismatch/, label);
    assert.deepEqual(fake.clears, [], label);
    assert.deepEqual(fake.alerts, [], label);
    assertValueFree(fake);
  }
});

test("clear-halt: a probe with no closed group is enough only for a server or unrecorded halt", async () => {
  for (const [haltKind, exit] of [
    ["server", EXIT.OK],
    [null, EXIT.OK],
    ["apply", EXIT.HALTED],
    ["capture", EXIT.HALTED],
    ["unexpected", EXIT.HALTED],
  ] as const) {
    const fake = new Fake({ state: halted(), control: { haltKind }, probe: { ok: true, applied: false } });
    assert.equal(await main(CLEAR, fake.deps()), exit, String(haltKind));
    if (exit === EXIT.OK) {
      assert.deepEqual(fake.clears.length, 1);
      assert.match(draftOf(fake), /closed no group/);
    } else {
      assert.match(fake.stderr, /probe-no-group/);
      assert.deepEqual(fake.clears, []);
      assert.deepEqual(fake.halts, [], "nothing is written");
      assert.deepEqual(fake.alerts, []);
    }
  }
});

test("clear-halt: a pre-open failure that is not a re-seed exits 4 cause-persists and writes nothing", async () => {
  const fake = new Fake({ state: halted(), control: { haltKind: "apply" }, preOpen: { ok: false, code: "PREIMAGE_CONFIG_UNREADABLE", reseed: false } });
  assert.equal(await main(CLEAR, fake.deps()), EXIT.HALTED);
  assert.match(fake.stderr, /cause-persists \(PREIMAGE_CONFIG_UNREADABLE\)/);
  assert.deepEqual(fake.calls, ["load", "loadControl", "preOpen"]);
  assert.deepEqual(fake.alerts, []);
});

test("clear-halt: a re-seed verdict from the check or the probe marks RESEED_REQUIRED, alerts and exits 3", async () => {
  for (const options of [
    { preOpen: { ok: false, code: "RESUME_BEFORE_OPLOG", reseed: true } as const },
    { preOpen: { ok: false, code: "RESUME_TOO_OLD_FOR_IMAGES", reseed: true } as const },
    { probe: { ok: false, code: "ChangeStreamHistoryLost", reseed: true } as const },
    { probe: { throws: Object.assign(new Error(SENTINEL), { name: "MongoServerError", code: 260, codeName: "InvalidResumeToken" }) } },
  ]) {
    const fake = new Fake({ state: halted(), control: { haltKind: "apply", resumeAt: RESUME_AT }, ...options });
    assert.equal(await main(CLEAR, fake.deps()), EXIT.RESEED_REQUIRED, JSON.stringify(Object.keys(options)));
    assert.equal(fake.reseeds.length, 1);
    assert.deepEqual(fake.alerts.map((alert) => alert.kind), ["reseed-required", "route-c-stale"]);
    assert.deepEqual(fake.clears, []);
    assertValueFree(fake);
  }
});

test("clear-halt: a failing probe exits 4 cause-persists with its code and writes nothing", async () => {
  for (const [probe, code] of [
    [{ ok: false, code: "transform-failed", reseed: false }, "transform-failed"],
    [{ ok: false, code: `${SENTINEL} {"a": 1}`, reseed: false }, "unexpected-error"],
    [{ throws: new Error(SENTINEL) }, "unexpected-error"],
  ] as const) {
    const fake = new Fake({ state: halted(), control: { haltKind: "apply" }, probe });
    assert.equal(await main(CLEAR, fake.deps()), EXIT.HALTED, code);
    assert.match(fake.stderr, new RegExp(`cause-persists \\(${code}\\)`));
    assert.deepEqual(fake.clears, []);
    assert.deepEqual(fake.halts, []);
    assert.deepEqual(fake.reseeds, []);
    assert.deepEqual(fake.alerts, []);
    assertValueFree(fake);
  }
});

test("clear-halt: a resume point under the margin alerts margin-low and still clears", async () => {
  const fake = new Fake({ state: halted(), control: { haltKind: "server" }, preOpen: { ok: true, marginLow: true } });
  assert.equal(await main(CLEAR, fake.deps()), EXIT.OK);
  assert.deepEqual(fake.alerts.map((alert) => alert.kind), ["margin-low", "halt-cleared"]);
  assert.match(draftOf(fake), /under the 24 h margin/);
});

test("clear-halt: a halt that changed under the clear exits 2 and alerts nothing", async () => {
  const changed = Object.assign(new Error("halt-changed"), { name: "StoreError", code: "halt-changed" });
  const fake = new Fake({ state: halted(), control: { haltKind: "apply" }, clearHaltThrows: changed });
  assert.equal(await main(CLEAR, fake.deps()), EXIT.USAGE);
  assert.match(fake.stderr, /halt-changed/);
  assert.deepEqual(fake.alerts, []);
  assert.ok(!fake.stdout.includes("step_id"));
});

test("clear-halt: planned values the ledger would reject are refused before connecting", async () => {
  for (const argv of [
    ["clear-halt", "--reason", "0123456789abcdef01234567", "--operator", "kunanon", "--environment", "preview"],
    ["clear-halt", "--reason", "transform-failed", "--operator", "bridge.railway.internal", "--environment", "preview"],
  ]) {
    const fake = new Fake({ state: halted() });
    assert.equal(await main(argv, fake.deps()), EXIT.USAGE);
    assert.equal(fake.connects.length, 0);
    assert.match(fake.stderr, /ledger/);
    assert.ok(!fake.stderr.includes("0123456789abcdef01234567") && !fake.stderr.includes("railway.internal"), "never echoed");
  }
});

test("clear-halt never marks HALTED: an unexpected store error exits 4 and writes nothing", async () => {
  const fake = new Fake({ state: halted(), control: { haltKind: "apply" }, clearHaltThrows: new Error(SENTINEL) });
  assert.equal(await main(CLEAR, fake.deps()), EXIT.HALTED);
  assert.deepEqual(fake.halts, []);
  assert.deepEqual(fake.reseeds, []);
  assert.deepEqual(fake.alerts, []);
  assert.equal(fake.closed, 1);
  assertValueFree(fake);
});

// ------------------------------------------------------------------ single writer (#3020, #3012)

const TOKEN2 = new Uint8Array([0x82, 0x01, 0x03]);
const haltError = (name: string, code: string) => Object.assign(new Error(SENTINEL), { name, code, ns: null });
const fencedError = (code = "checkpoint-fenced") => haltError("HaltError", code);
const sqlError = (sqlState: string | null) => Object.assign(new Error(SENTINEL), { name: "SqlError", sqlState });
const epochFencedMark = () => Object.assign(new Error(SENTINEL), { name: "StoreError", code: "writer-epoch-fenced" });

test("run takes the writer lock before it reads anything, then arms the fences at the stored token and the claimed epoch", async () => {
  for (const token of [TOKEN, null]) {
    const fake = new Fake({ state: streaming(token), batches: [["g1"]], lock: { epochs: [7n] } });
    assert.equal(await main(["run"], fake.deps()), EXIT.OK);
    assert.equal(fake.lockCalls[0], "acquire");
    assert.equal(fake.callsBeforeAcquire, 0, "nothing is read before the lock is held");
    assert.deepEqual(fake.resumedFrom, [[token, 7n]]);
    assert.deepEqual(fake.applied, ["g1"]);
  }
  // A store run refuses at start is read under the lock too, and nothing is armed.
  const halted = new Fake({ state: { ...streaming(TOKEN), state: "HALTED", reason: "x" } });
  assert.equal(await main(["run"], halted.deps()), EXIT.HALTED);
  assert.deepEqual(halted.lockCalls, ["acquire"]);
  assert.deepEqual(halted.resumedFrom, []);
});

test("init and clear-halt take no writer lock", async () => {
  const init = new Fake({ state: null });
  assert.equal(await main(["init", "--archive-meta", "/a.json"], init.deps()), EXIT.OK);
  assert.deepEqual(init.lockCalls, []);
  const clear = new Fake({ state: { ...streaming(TOKEN), state: "HALTED", reason: "image-missing" } });
  await main(["clear-halt", "--reason", "image-missing", "--operator", "ops", "--environment", "preview"], clear.deps());
  assert.deepEqual(clear.lockCalls, []);
});

test("while another session holds the lock, run waits, says so now and then, and reads nothing", async () => {
  const fake = new Fake({ state: streaming(TOKEN), batches: [["g1"]], lock: { waits: 41 } });
  assert.equal(await main(["run"], fake.deps()), EXIT.OK);
  for (const attempt of [1, 20, 40]) {
    assert.match(fake.stderr, new RegExp(`waiting for the writer lock \\(attempt ${attempt}\\): another bridge session holds it`));
  }
  assert.doesNotMatch(fake.stderr, /\(attempt 2\)/);
  assert.match(fake.stderr, /took the writer lock after 41 attempts \(writer epoch 1\)/);
  assert.equal(fake.callsBeforeAcquire, 0);
  assertValueFree(fake);
});

test("a lock session that cannot be opened is waited out like a held lock, and a change of cause is reported at once", async () => {
  const fake = new Fake({
    state: streaming(TOKEN),
    batches: [["g1"]],
    lock: { waits: 4, waitCauses: ["session-failed", "session-failed", "held", "held"] },
  });
  assert.equal(await main(["run"], fake.deps()), EXIT.OK);
  assert.match(fake.stderr, /waiting for the writer lock \(attempt 1\): its session could not be opened or was lost/);
  assert.match(fake.stderr, /waiting for the writer lock \(attempt 3\): another bridge session holds it/);
  assert.doesNotMatch(fake.stderr, /\(attempt [24]\)/);
  assert.deepEqual(fake.applied, ["g1"]);
  assertValueFree(fake);
});

test("only what no wait can fix stops run before it reads anything: a pooler exits 6, a refused session exits 4, a missing schema exits 5", async () => {
  const failed = new Fake({ state: streaming(TOKEN), lock: { acquireThrows: sqlError("28P01") } });
  assert.equal(await main(["run"], failed.deps()), EXIT.HALTED);
  assert.deepEqual(failed.calls, []);
  assert.match(failed.stderr, /could not take the writer lock \(SqlError 28P01\)/);
  assert.equal(failed.closed, 1);
  assertValueFree(failed);

  const pooled = new Fake({
    state: streaming(TOKEN),
    lock: { acquireThrows: Object.assign(new Error(SENTINEL), { name: "WriterLockError", code: "writer-lock-unconfirmed" }) },
  });
  assert.equal(await main(["run"], pooled.deps()), EXIT.NOT_WRITER);
  assert.deepEqual(pooled.calls, []);
  assert.match(pooled.stderr, /writer-lock-unconfirmed/);
  assert.match(pooled.stderr, /owner marker/);
  assert.match(pooled.stderr, /pooler/);
  assert.equal(pooled.closed, 1);
  assertValueFree(pooled);

  for (const state of ["42P01", "42703"]) {
    const missing = new Fake({ state: streaming(TOKEN), lock: { acquireThrows: sqlError(state) } });
    assert.equal(await main(["run"], missing.deps()), EXIT.NOT_INITIALISED, state);
    assert.deepEqual(missing.calls, []);
    assert.match(missing.stderr, /sync-bridge init --archive-meta <path>/);
    assertValueFree(missing);
  }
});

/**
 * A transport failure as the pg driver reports it, through the adapter's
 * sqlErrorOf: a code, with a message and fields that name the host.
 */
const transportFailure = (code: string) =>
  sqlErrorOf(Object.assign(new Error(`${SENTINEL} ${code} ${HOST}:5432`), { code, syscall: "connect", hostname: HOST, host: HOST }));

/** The real lock's rules over an in-memory lock table, whose first `failures` opens throw. */
function realLock(failures: readonly unknown[]) {
  const server = new LockServer();
  let opens = 0;
  const lock = createWriterLock(
    async () => {
      opens += 1;
      if (opens <= failures.length) throw failures[opens - 1];
      return server.open();
    },
    { initialBackoffMs: 1, maxBackoffMs: 2, heartbeatMs: 60_000, confirmTimeoutMs: 1_000 },
  );
  return { lock, opens: () => opens };
}

test("a lock session refused by TLS certificate verification, or by a host name that does not resolve, exits 4 at once with a value-free reason instead of waiting (#3020)", async () => {
  for (const [code, why] of [
    ["DEPTH_ZERO_SELF_SIGNED_CERT", /the server's TLS certificate failed verification/],
    ["ERR_TLS_CERT_ALTNAME_INVALID", /the server's TLS certificate failed verification/],
    ["ENOTFOUND", /the host name in SYNC_BRIDGE_PG_URL does not resolve/],
  ] as const) {
    // Three failures, then a free lock: a run that waited them out would
    // take the lock and apply g1.
    const { lock, opens } = realLock([transportFailure(code), transportFailure(code), transportFailure(code)]);
    const fake = new Fake({ state: streaming(TOKEN), batches: [["g1"]] });
    const exit = await main(["run"], fake.deps({ connect: async () => ({ ...fake.ports(), writerLock: lock }) }));
    await lock.close();
    assert.equal(exit, EXIT.HALTED, code);
    assert.equal(opens(), 1, `${code}: one attempt`);
    assert.doesNotMatch(fake.stderr, /waiting for the writer lock/, code);
    assert.match(fake.stderr, new RegExp(`could not take the writer lock \\(SqlError ${code}\\)`), code);
    assert.match(fake.stderr, why, code);
    assert.match(fake.stderr, /no wait fixes it; no checkpoint was read or written/, code);
    assert.deepEqual(fake.calls, [], `${code}: nothing read`);
    assert.deepEqual(fake.applied, []);
    assertValueFree(fake);
  }
});

test("a refused, timed-out or reset lock session still waits, and the waiting line names the transport code: on attempt 1 and every 20th (#3020)", async () => {
  // Through the real lock: two failures, then the lock.
  const { lock, opens } = realLock([transportFailure("ECONNREFUSED"), transportFailure("ETIMEDOUT")]);
  const fake = new Fake({ state: streaming(TOKEN), batches: [["g1"]] });
  assert.equal(await main(["run"], fake.deps({ connect: async () => ({ ...fake.ports(), writerLock: lock }) })), EXIT.OK);
  await lock.close();
  assert.equal(opens(), 3);
  assert.match(
    fake.stderr,
    /waiting for the writer lock \(attempt 1, cause ECONNREFUSED\): its session could not be opened or was lost/,
  );
  assert.doesNotMatch(fake.stderr, /\(attempt 2/);
  assert.match(fake.stderr, /took the writer lock after 2 attempts/);
  assert.deepEqual(fake.applied, ["g1"]);
  assertValueFree(fake);

  // The cadence: attempt 1, then every 20th, each with its code.
  const long = new Fake({
    state: streaming(TOKEN),
    batches: [["g1"]],
    lock: {
      waits: 41,
      waitCauses: Array.from({ length: 41 }, () => "session-failed" as const),
      waitTransports: Array.from({ length: 41 }, (_, i) => (i < 19 ? "ECONNRESET" : "ECONNREFUSED")),
    },
  });
  assert.equal(await main(["run"], long.deps()), EXIT.OK);
  assert.match(long.stderr, /waiting for the writer lock \(attempt 1, cause ECONNRESET\)/);
  assert.match(long.stderr, /waiting for the writer lock \(attempt 20, cause ECONNREFUSED\)/);
  assert.match(long.stderr, /waiting for the writer lock \(attempt 40, cause ECONNREFUSED\)/);
  assert.doesNotMatch(long.stderr, /\(attempt (2|19|21),/);
  assertValueFree(long);
});

test("a lock lost mid-stream stops before the next apply and is taken again in process: the stream reopens at the stored checkpoint with a new epoch", async () => {
  // held is read at each batch, before each apply and after it.
  const fake = new Fake({
    state: streaming(TOKEN),
    batches: [["g1"], ["g2"]],
    lock: { heldReads: 3 },
    reloads: [streaming(TOKEN2)],
    restreams: [[["g2"], ["g3"]]],
  });
  assert.equal(await main(["run"], fake.deps()), EXIT.OK);
  assert.deepEqual(fake.applied, ["g1", "g2", "g3"]);
  assert.deepEqual(fake.lockCalls, ["acquire", "acquire"]);
  assert.deepEqual(fake.streams, [
    { kind: "resume", token: TOKEN },
    { kind: "resume", token: TOKEN2 },
  ]);
  assert.deepEqual(fake.resumedFrom, [
    [TOKEN, 1n],
    [TOKEN2, 2n],
  ]);
  assert.deepEqual(fake.calls.filter((call) => call === "load" || call === "preOpen" || call === "grouper"), [
    "load",
    "preOpen",
    "grouper",
    "load",
    "preOpen",
    "grouper",
  ]);
  // The dead-man is never stopped for a lost lock: it is beaten again once the lock is back.
  assert.deepEqual(fake.log, ["apply:g1", "beat", "apply:g2", "beat", "apply:g3", "beat", "stop", "stop"]);
  assert.deepEqual(fake.halts, []);
  assert.deepEqual(fake.reseeds, []);
  assert.deepEqual(fake.alerts, []);
  // The second batch arrived but was never handled, so it is not counted.
  assert.match(fake.stderr, /stopped applying \(writer-lock-lost\) after 1 batches; 1 groups applied/);
  assert.match(fake.stderr, /the store was not marked; taking the writer lock again/);
  assert.match(fake.stderr, /took the writer lock again \(writer epoch 2\)/);
  assert.match(fake.stdout, /the stream ended after 3 batches; 3 groups applied/);
  assert.equal(fake.closed, 1);
  assertValueFree(fake);

  // Lost while the group was committing: it stands, but no beat follows it.
  const during = new Fake({ state: streaming(TOKEN), batches: [["g1", "g2"]], lock: { heldReads: 2 } });
  assert.equal(await main(["run"], during.deps()), EXIT.OK);
  assert.deepEqual(during.applied, ["g1"]);
  assert.deepEqual(during.log, ["apply:g1", "stop", "stop"]);
  assert.deepEqual(during.lockCalls, ["acquire", "acquire"]);
  assert.deepEqual(during.halts, []);
});

test("a group refused by either fence marks nothing and takes the lock again, then resumes from the stored checkpoint", async () => {
  for (const code of ["checkpoint-fenced", "writer-epoch-fenced"]) {
    const fake = new Fake({
      state: streaming(TOKEN),
      batches: [["g1", "g2", "g3"]],
      applyThrows: { group: "g2", error: fencedError(code) },
      reloads: [streaming(TOKEN2)],
      restreams: [[["g2", "g3"]]],
    });
    assert.equal(await main(["run"], fake.deps()), EXIT.OK, code);
    assert.deepEqual(fake.applied, ["g1", "g2", "g3"]);
    assert.deepEqual(fake.halts, []);
    assert.deepEqual(fake.alerts, []);
    assert.deepEqual(fake.lockCalls, ["acquire", "acquire"], "a fence needs no confirmation: it already proves another writer");
    assert.deepEqual(fake.resumedFrom, [
      [TOKEN, 1n],
      [TOKEN2, 2n],
    ]);
    assert.match(fake.stderr, new RegExp(`stopped applying \\(${code}\\)`));
    assertValueFree(fake);
  }
});

test("before any mark, run confirms the lock; a process that lost it marks nothing, takes the lock again and marks only if the failure recurs", async () => {
  const error = Object.assign(new Error(SENTINEL), { name: "HaltError", code: "image-missing", ns: "db.c" });
  const kept = new Fake({ state: streaming(TOKEN), batches: [["g1"]], applyThrows: { group: "g1", error } });
  assert.equal(await main(["run"], kept.deps()), EXIT.HALTED);
  assert.deepEqual(kept.lockCalls, ["acquire", "confirm"]);
  assert.deepEqual(kept.halts, ["image-missing"]);
  assert.deepEqual(kept.markFences, [{ epoch: 1n }], "the mark carries the claimed epoch");

  // Lost, and the failure was the loss: the next pass applies g1.
  const gone = new Fake({
    state: streaming(TOKEN),
    batches: [["g1"]],
    applyThrows: { group: "g1", error },
    restreams: [[["g1"]]],
    lock: { confirmThrows: 1 },
  });
  assert.equal(await main(["run"], gone.deps()), EXIT.OK);
  assert.deepEqual(gone.halts, []);
  assert.deepEqual(gone.alerts, []);
  assert.deepEqual(gone.applied, ["g1"]);
  assert.deepEqual(gone.log, ["apply:g1", "beat", "stop", "stop"], "the dead-man was not stopped for the lost lock");
  assert.match(gone.stderr, /\(image-missing\), but this process no longer holds the writer lock/);
  assertValueFree(gone);

  // Lost, and the failure is real: the holder (this process, after the re-take) marks it.
  const recurs = new Fake({
    state: streaming(TOKEN),
    batches: [["g1"]],
    applyThrows: { group: "g1", error, times: 2 },
    restreams: [[["g1"]]],
    lock: { confirmThrows: 1 },
  });
  assert.equal(await main(["run"], recurs.deps()), EXIT.HALTED);
  assert.deepEqual(recurs.halts, ["image-missing"]);
  assert.deepEqual(recurs.markFences, [{ epoch: 2n }]);
  assert.deepEqual(recurs.lockCalls, ["acquire", "confirm", "acquire", "confirm"]);

  for (const preOpen of [
    { ok: false, code: "not-replica-set", reseed: false },
    { ok: false, code: "START_BEFORE_OPLOG", reseed: true },
  ] as const) {
    const fake = new Fake({ state: streaming(TOKEN), preOpen, lock: { confirmThrows: 1 } });
    assert.equal(await main(["run"], fake.deps()), preOpen.reseed ? EXIT.RESEED_REQUIRED : EXIT.HALTED, preOpen.code);
    assert.deepEqual(fake.lockCalls, ["acquire", "confirm", "acquire", "confirm"]);
    assert.deepEqual(preOpen.reseed ? fake.reseeds : fake.halts, [preOpen.code]);
    assert.deepEqual(fake.markFences, [{ epoch: 2n }]);
    assert.ok(!fake.calls.includes("stream"));
  }
});

test("a mark the writer epoch refuses pages nothing and exits 6: another process holds the lock, and this one's dead-man is already stopped", async () => {
  const error = Object.assign(new Error(SENTINEL), { name: "HaltError", code: "image-missing", ns: "db.c" });
  const halted = new Fake({ state: streaming(TOKEN), batches: [["g1"]], applyThrows: { group: "g1", error }, markHaltedThrows: epochFencedMark() });
  assert.equal(await main(["run"], halted.deps()), EXIT.NOT_WRITER);
  assert.deepEqual(halted.alerts, []);
  assert.match(halted.stderr, /writer-epoch-fenced/);
  assert.doesNotMatch(halted.stderr, /marking the store HALTED failed/);
  assertValueFree(halted);

  const reseed = new Fake({
    state: streaming(TOKEN),
    preOpen: { ok: false, code: "START_BEFORE_OPLOG", reseed: true },
    markReseedRequiredThrows: epochFencedMark(),
  });
  assert.equal(await main(["run"], reseed.deps()), EXIT.NOT_WRITER);
  assert.deepEqual(reseed.alerts, [], "neither reseed-required nor route-c-stale is paged");
  assertValueFree(reseed);

  const preOpen = new Fake({
    state: streaming(TOKEN),
    preOpen: { ok: false, code: "not-replica-set", reseed: false },
    markHaltedThrows: epochFencedMark(),
  });
  assert.equal(await main(["run"], preOpen.deps()), EXIT.NOT_WRITER);
  assert.deepEqual(preOpen.alerts, []);
});

test("an epoch claimed with no checkpoint row: an uninitialised store exits 5; a row created meanwhile takes the lock again", async () => {
  const empty = new Fake({ state: null, lock: { epochs: [null] } });
  assert.equal(await main(["run"], empty.deps()), EXIT.NOT_INITIALISED);
  assert.deepEqual(empty.resumedFrom, []);

  const raced = new Fake({ state: streaming(TOKEN), batches: [["g1"]], lock: { epochs: [null, 2n] } });
  assert.equal(await main(["run"], raced.deps()), EXIT.OK);
  assert.deepEqual(raced.lockCalls, ["acquire", "acquire"]);
  assert.deepEqual(raced.resumedFrom, [[TOKEN, 2n]]);
  assert.deepEqual(raced.applied, ["g1"]);
});

test("clear-halt's re-seed mark carries no writer fence", async () => {
  const fake = new Fake({
    state: { ...streaming(TOKEN), state: "HALTED", reason: "image-missing" },
    preOpen: { ok: false, code: "START_BEFORE_OPLOG", reseed: true },
  });
  assert.equal(
    await main(["clear-halt", "--reason", "image-missing", "--operator", "ops", "--environment", "preview"], fake.deps()),
    EXIT.RESEED_REQUIRED,
  );
  assert.deepEqual(fake.markFences, [undefined]);
});

// ------------------------------------------------------------------ W1 S4a: the caught-up heartbeat

test("an idle caught-up stream writes the caught-up heartbeat at most once per second of bridge clock, at the high-water mark and under the claimed epoch", async () => {
  let clock = RUN_AT;
  const fake = new Fake({
    state: streaming(TOKEN),
    // Nine idle batches 250 ms apart: 0 s, 0.25 s, ..., 2 s.
    batches: Array.from({ length: 9 }, () => []),
    open: Array.from({ length: 9 }, () => false),
    beforeBatch: (batch) => {
      if (batch > 0) clock += 250;
    },
    caughtUp: {},
  });
  assert.equal(await main(["run"], fake.deps({ now: () => new Date(clock) })), EXIT.OK);
  assert.deepEqual(fake.caughtUps, [
    { through: tsAt(RUN_AT), fence: { epoch: 1n } },
    { through: tsAt(RUN_AT + 1_000), fence: { epoch: 1n } },
    { through: tsAt(RUN_AT + 2_000), fence: { epoch: 1n } },
  ]);
  // The dead-man still beats on every idle batch; a heartbeat follows the beat of the batch it attests.
  assert.deepEqual(fake.log, [
    "beat",
    "caught-up",
    "beat",
    "beat",
    "beat",
    "beat",
    "caught-up",
    "beat",
    "beat",
    "beat",
    "beat",
    "caught-up",
    "stop",
    "stop",
  ]);
  assert.doesNotMatch(fake.stderr, /caught-up heartbeat/);
  assertValueFree(fake);
});

test("after a batch's groups commit, one heartbeat attests the last group's clusterTime, even while the grouper holds a group this batch opened", async () => {
  for (const open of [false, true]) {
    const fake = new Fake({
      state: streaming(TOKEN),
      batches: [["g1", "g2"]],
      open: [open],
      lag: { operationTime: () => behind(0), clusterTime: (group) => behind(group === "g1" ? 10 : 1) },
      caughtUp: {},
    });
    assert.equal(await main(["run"], fake.deps()), EXIT.OK);
    assert.deepEqual(fake.log, ["apply:g1", "beat", "apply:g2", "beat", "caught-up", "stop", "stop"], `open ${open}`);
    assert.deepEqual(fake.caughtUps, [{ through: behind(1), fence: { epoch: 1n } }], `open ${open}`);
  }
});

// Security review M1 (W1 S4a): on an idle primary the last write's group
// stays open (the grouper closes a group only when a later token passes it)
// while operationTime stalls at that write, so the lag stays under 1 s and
// the evidence stays fresh. The heartbeat must not keep attesting across it,
// or a revocation that is the last write would be served until the next
// oplog entry arrives.
test("a group the grouper keeps open longer than the evidence limit stops the heartbeat until it commits", async () => {
  let clock = RUN_AT;
  const fake = new Fake({
    state: streaming(TOKEN),
    // g1 commits and a new group opens at 0 s; it stays open through four
    // idle batches 600 ms apart while operationTime stalls; g2 closes it at 3 s.
    batches: [["g1"], [], [], [], [], ["g2"]],
    open: [true, true, true, true, true, false],
    lag: { operationTime: () => behind(0), clusterTime: () => behind(1) },
    beforeBatch: (batch) => {
      if (batch > 0) clock += 600;
    },
    caughtUp: {},
  });
  assert.equal(await main(["run"], fake.deps({ now: () => new Date(clock) })), EXIT.OK);
  // 0 s: the group opened in this batch, so the commit is attested. 1.2 s and
  // 2.4 s: open for longer than 1 s, so nothing. 3 s: g2 committed it.
  assert.equal(fake.caughtUps.length, 2, fake.log.join(","));
  assert.deepEqual(fake.log.slice(-5), ["apply:g2", "beat", "caught-up", "stop", "stop"], "heartbeats resume once the group commits");
  assertValueFree(fake);
});

test("groups that keep closing still attest every second while each new group is held open only briefly", async () => {
  let clock = RUN_AT;
  const fake = new Fake({
    state: streaming(TOKEN),
    batches: [["g1"], ["g2"], ["g3"], ["g4"], ["g5"]],
    open: [true, true, true, true, true],
    lag: { operationTime: () => behind(0), clusterTime: () => behind(1) },
    beforeBatch: (batch) => {
      if (batch > 0) clock += 600;
    },
    caughtUp: {},
  });
  assert.equal(await main(["run"], fake.deps({ now: () => new Date(clock) })), EXIT.OK);
  // Tries at 0 s, 1.2 s and 2.4 s: once per second of bridge clock, as when idle.
  assert.equal(fake.caughtUps.length, 3, fake.log.join(","));
});

// Security review L1 (W1 S4a): the evidence is judged before the write, but
// the database stamps the statement when it arrives, after any wait for a
// pool connection. A heartbeat whose write finished after its evidence went
// stale is cleared, so a stamp never rests on evidence older than the limit.
test("a heartbeat whose write finishes after its evidence is older than 1 s is cleared at once, value-free", async () => {
  for (const [takes, cleared] of [
    [1_001, true],
    [999, false],
  ] as const) {
    let clock = RUN_AT;
    const fake = new Fake({
      state: streaming(TOKEN),
      batches: [[]],
      open: [false],
      caughtUp: {
        onMark: () => {
          clock += takes;
        },
      },
    });
    assert.equal(await main(["run"], fake.deps({ now: () => new Date(clock) })), EXIT.OK);
    assert.equal(fake.caughtUps.length, 1, `takes ${takes} ms`);
    assert.deepEqual(fake.caughtUpClears, cleared ? [{ through: tsAt(RUN_AT), fence: { epoch: 1n } }] : [], `takes ${takes} ms`);
    assert.deepEqual(fake.log, cleared ? ["beat", "caught-up", "caught-up-cleared", "stop", "stop"] : ["beat", "caught-up", "stop", "stop"]);
    assertValueFree(fake);
  }
});

test("nothing is attested while the high-water mark is 2 cluster seconds behind operationTime; 1 s behind is attested", async () => {
  for (const [seconds, attests] of [
    [2, false],
    [1, true],
  ] as const) {
    const fake = new Fake({
      state: streaming(TOKEN),
      batches: [[]],
      open: [false],
      lag: { operationTime: () => behind(0), resumeClusterTime: () => behind(seconds) },
      caughtUp: {},
    });
    assert.equal(await main(["run"], fake.deps()), EXIT.OK);
    // The dead-man's 60 s still hold either way.
    assert.deepEqual(fake.log, attests ? ["beat", "caught-up", "stop", "stop"] : ["beat", "stop", "stop"], `${seconds} s behind`);
    assert.deepEqual(fake.caughtUps, attests ? [{ through: behind(seconds), fence: { epoch: 1n } }] : [], `${seconds} s behind`);
  }
});

test("nothing is attested on evidence more than 1 s old: groups that took longer to commit, or an operationTime the replies stopped carrying", async () => {
  for (const [took, attests] of [
    [1_001, false],
    [1_000, true],
  ] as const) {
    let clock = RUN_AT;
    const fake = new Fake({
      state: streaming(TOKEN),
      batches: [["g1"]],
      open: [false],
      outcome: () => {
        clock += took;
        return { rows: 1 };
      },
      caughtUp: {},
    });
    assert.equal(await main(["run"], fake.deps({ now: () => new Date(clock) })), EXIT.OK);
    assert.deepEqual(fake.log, attests ? ["apply:g1", "beat", "caught-up", "stop", "stop"] : ["apply:g1", "beat", "stop", "stop"], `took ${took} ms`);
  }

  for (const [gap, attests] of [
    [1_001, false],
    [1_000, true],
  ] as const) {
    let clock = RUN_AT;
    const fake = new Fake({
      state: streaming(TOKEN),
      batches: [[], []],
      open: [false, false],
      // Only the first reply carries an operationTime; each token keeps up with the clock.
      lag: { operationTime: (batch) => (batch === 0 ? tsAt(clock) : null) },
      beforeBatch: (batch) => {
        if (batch === 1) clock += gap;
      },
      caughtUp: {},
    });
    assert.equal(await main(["run"], fake.deps({ now: () => new Date(clock) })), EXIT.OK);
    const expected = attests ? [tsAt(RUN_AT), tsAt(RUN_AT + gap)] : [tsAt(RUN_AT)];
    assert.deepEqual(fake.caughtUps.map((call) => call.through), expected, `${gap} ms after the last operationTime`);
    assert.deepEqual(fake.log, attests ? ["beat", "caught-up", "beat", "caught-up", "stop", "stop"] : ["beat", "caught-up", "beat", "stop", "stop"]);
  }
});

test("a refused heartbeat is silent and a failing one is one value-free line per try; neither halts nor stops the run, and each still waits its second", async () => {
  for (const [label, caughtUp, line] of [
    ["refused", { returns: false }, null],
    ["Error", { throws: new Error(SENTINEL) }, "sync-bridge: the caught-up heartbeat failed (Error)"],
    ["SqlError", { throws: Object.assign(new Error(SENTINEL), { name: "SqlError", sqlState: "08006" }) }, "sync-bridge: the caught-up heartbeat failed (SqlError)"],
    ["not an Error", { throws: SENTINEL }, "sync-bridge: the caught-up heartbeat failed (a non-Error value)"],
  ] as const) {
    let clock = RUN_AT;
    const fake = new Fake({
      state: streaming(TOKEN),
      // Five batches 500 ms apart: tried at 0 s, 1 s and 2 s only.
      batches: [[], [], ["g1"], [], []],
      open: [false, false, false, false, false],
      beforeBatch: (batch) => {
        clock = RUN_AT + batch * 500;
      },
      caughtUp,
    });
    assert.equal(await main(["run"], fake.deps({ now: () => new Date(clock) })), EXIT.OK, label);
    assert.deepEqual(fake.applied, ["g1"], label);
    assert.deepEqual(
      fake.caughtUps.map((call) => call.through),
      [tsAt(RUN_AT), tsAt(RUN_AT + 1_000), tsAt(RUN_AT + 2_000)],
      `${label}: a refused or failed try waits a second like any other`,
    );
    assert.deepEqual(fake.halts, [], label);
    assert.deepEqual(fake.alerts, [], label);
    const lines = fake.stderr.split("\n").filter((text) => text.includes("caught-up heartbeat"));
    assert.deepEqual(lines, line === null ? [] : [line, line, line], label);
    assertValueFree(fake);
  }
});

test("a halt writes no heartbeat after it, and init and clear-halt never write one", async () => {
  const error = Object.assign(new Error(SENTINEL), { name: "HaltError", code: "image-missing", ns: "db.c" });
  let clock = RUN_AT;
  const fake = new Fake({
    state: streaming(TOKEN),
    batches: [[], ["g1"], []],
    open: [false, false, false],
    beforeBatch: (batch) => {
      clock = RUN_AT + batch * 1_000;
    },
    applyThrows: { group: "g1", error },
    caughtUp: {},
  });
  assert.equal(await main(["run"], fake.deps({ now: () => new Date(clock) })), EXIT.HALTED);
  assert.deepEqual(fake.log, ["beat", "caught-up", "stop", "markHalted", "alert:halt", "stop"]);
  assert.equal(fake.caughtUps.length, 1);

  const init = new Fake({ state: null, caughtUp: {} });
  assert.equal(await main(["init", "--archive-meta", "/a.json"], init.deps()), EXIT.OK);
  assert.deepEqual(init.caughtUps, []);

  const clear = new Fake({ state: halted(), caughtUp: {} });
  assert.equal(await main(CLEAR, clear.deps()), EXIT.OK);
  assert.deepEqual(clear.clears, [{ reason: "transform-failed", operator: "kunanon" }]);
  assert.deepEqual(clear.caughtUps, []);
});

test("a lock lost just before the heartbeat writes nothing: the pass stops, and the re-taken lock's heartbeat carries the new epoch", async () => {
  // held is read at the batch, then before the heartbeat, which finds the lock gone.
  const fake = new Fake({
    state: streaming(TOKEN),
    batches: [[]],
    open: [false],
    lock: { heldReads: 1 },
    restreams: [[[]]],
    caughtUp: {},
  });
  assert.equal(await main(["run"], fake.deps()), EXIT.OK);
  assert.deepEqual(fake.lockCalls, ["acquire", "acquire"]);
  assert.deepEqual(fake.caughtUps, [{ through: tsAt(RUN_AT), fence: { epoch: 2n } }]);
  assert.deepEqual(fake.log, ["beat", "beat", "caught-up", "stop", "stop"]);
  assert.match(fake.stderr, /stopped applying \(writer-lock-lost\) after 1 batches; 0 groups applied/);
  assert.deepEqual(fake.halts, []);
  assertValueFree(fake);
});
