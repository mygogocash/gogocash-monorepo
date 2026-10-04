// The source checks (#3020; plan §7): the startup assertion that every
// contracted collection exists, through main() with the real pre-open check
// (src/capture/preopen.ts) over a fake MongoDB source. No server, no
// Postgres; every value is synthetic.

import assert from "node:assert/strict";
import { test } from "node:test";

import { Timestamp, type Document, type MongoClient } from "mongodb";

import type { OplogTs } from "../../../packages/data-model/src/archive/oplog.ts";
import type { TransformRegistry } from "../src/apply/transform-registry.ts";
import { contractedCollections, preOpenCheck } from "../src/capture/preopen.ts";
import { parseConfig, type BridgeConfig } from "../src/config.ts";
import { connectPorts } from "../src/connect.ts";
import type { SqlClient } from "../src/sql/client.ts";
import { EXIT, main, type Alert, type CheckpointState, type ControlState, type Deps, type Ports } from "../src/main.ts";
import type { HaltKind } from "../src/state/store.ts";

const APP = "gogocash";
const PASSWORD = "Sentinel-Pa55word";
const HOST = "sentinel-host.internal";
const ENV = {
  SYNC_BRIDGE_MONGO_URI: `mongodb://bridge_cdc:${PASSWORD}@${HOST}:27017/${APP}?replicaSet=rs0`,
  SYNC_BRIDGE_PG_URL: `postgresql://bridge_rw:${PASSWORD}@${HOST}:5432/${APP}?sslmode=verify-full`,
};
const DAY = 86_400;
const MINUTE_MS = 60_000;
const BEGIN = Date.UTC(2026, 9, 4, 0, 0, 0);
const BEGIN_S = BEGIN / 1000;
const TOKEN = new Uint8Array([0x82, 0x01, 0x02]);
const START_AT: OplogTs = { t: BEGIN_S - 2 * DAY, i: 1 };
const T0: OplogTs = { t: BEGIN_S - 2 * DAY + 60, i: 1 };
/** Contracted collection names nobody may print: the startup line carries a count only. */
const CONTRACTED = ["users", "offers", "wallets"];

/**
 * A fake MongoDB source the real pre-open and window reads run against:
 * hello, buildInfo, getClusterParameter, the first oplog entry and
 * listCollections, each read from the state at call time, so a test changes
 * the source between batches.
 */
class Source {
  /** Collection name to whether changeStreamPreAndPostImages is enabled. */
  readonly collections = new Map<string, boolean>();
  firstOplog: OplogTs = { t: BEGIN_S - 30 * DAY, i: 1 };
  expiry: number | "off" = 7 * DAY;
  /** Read commands and listCollections calls, in order. */
  readonly reads: string[] = [];

  constructor(collections: readonly string[]) {
    for (const name of collections) this.collections.set(name, true);
  }

  client(): MongoClient {
    return {
      db: (name: string) => ({
        listCollections: (filter: Document, options: Document) => ({
          toArray: async () => {
            this.reads.push(`listCollections${options.nameOnly === true ? " nameOnly" : ""}`);
            assert.deepEqual(filter, { type: "collection" });
            if (name !== APP) return [];
            return [...this.collections].map(([collection, images]) =>
              options.nameOnly === true
                ? { name: collection, type: "collection" }
                : { name: collection, type: "collection", options: images ? { changeStreamPreAndPostImages: { enabled: true } } : {} },
            );
          },
        }),
        command: async (command: Document) => {
          const verb = Object.keys(command)[0]!;
          this.reads.push(verb);
          switch (verb) {
            case "hello":
              return { setName: "rs0", ok: 1 };
            case "buildInfo":
              return { version: "8.0.28", ok: 1 };
            case "getClusterParameter":
              return { clusterParameters: [{ _id: "changeStreamOptions", preAndPostImages: { expireAfterSeconds: this.expiry } }], ok: 1 };
            case "find":
              return { cursor: { firstBatch: [{ ts: new Timestamp({ t: this.firstOplog.t, i: this.firstOplog.i }) }], id: 0 }, ok: 1 };
            default:
              throw new Error(`unexpected command ${verb}`);
          }
        },
      }),
    } as unknown as MongoClient;
  }
}

interface Batch {
  readonly names: readonly string[];
}
interface Group {
  readonly name: string;
  readonly maxClusterTime: OplogTs;
}

interface Options {
  readonly state: CheckpointState;
  readonly control?: Partial<ControlState>;
  readonly source: Source;
  /** The batches the stream yields; `beforeBatch` runs before each. */
  readonly batches?: readonly (readonly string[])[];
  readonly beforeBatch?: (index: number) => void;
}

/** main()'s ports over the fake source, an in-memory store and a fake clock. */
class Bridge {
  readonly alerts: Alert[] = [];
  readonly halts: Array<[string, HaltKind | undefined]> = [];
  readonly clears: string[] = [];
  readonly applied: string[] = [];
  streams = 0;
  stdout = "";
  stderr = "";
  clock = BEGIN;
  private resumeAt: OplogTs | null;
  private readonly options: Options;

  constructor(options: Options) {
    this.options = options;
    this.resumeAt = options.control?.resumeAt ?? null;
  }

  deps(): Deps<Batch, Group> {
    return {
      env: ENV,
      stdout: { write: (chunk: string) => (this.stdout += chunk) },
      stderr: { write: (chunk: string) => (this.stderr += chunk) },
      readFile: async () => {
        throw new Error("no archive meta");
      },
      now: () => new Date(this.clock),
      connect: async (config: BridgeConfig) => this.ports(config),
      alerts: { send: async (alert: Alert) => void this.alerts.push(alert) },
    };
  }

  private ports(config: BridgeConfig): Ports<Batch, Group> {
    const { options } = this;
    const client = options.source.client();
    const contracted = { database: config.mongo.database, collections: CONTRACTED };
    const bridge = this;
    return {
      store: {
        init: async () => undefined,
        load: async () => options.state,
        loadControl: async () => ({ startMode: "archive-oplog", haltKind: null, routeCStaleSince: null, ...options.control, resumeAt: this.resumeAt }),
        markReseedRequired: async () => undefined,
        markHalted: async (code, kind) => void this.halts.push([code, kind]),
        clearHalt: async ({ reason }) => void this.clears.push(reason),
      },
      preOpen: (start, preOpenOptions) =>
        preOpenCheck(client, start, new Date(this.clock), { resumeAt: preOpenOptions?.resumeAt ?? null, contracted }),
      stream: () => {
        this.streams += 1;
        return (async function* () {
          for (const [index, names] of (options.batches ?? []).entries()) {
            options.beforeBatch?.(index);
            // A macrotask turn per batch, as a real getMore takes: a check
            // started on the last batch settles before the next one arrives.
            await new Promise((resolve) => setImmediate(resolve));
            yield { names };
          }
        })();
      },
      grouper: () => ({
        push: (batch: Batch) => batch.names.map((name) => ({ name, maxClusterTime: { t: Math.floor(bridge.clock / 1000), i: 1 } })),
      }),
      applier: {
        apply: async (group: Group) => {
          this.applied.push(group.name);
          this.resumeAt = group.maxClusterTime;
          return { rows: 1 };
        },
        resumeFrom: () => undefined,
      },
      writerLock: { acquire: async () => 1n, held: true, confirm: async () => undefined },
      probe: async () => ({ ok: true, applied: true }),
      close: async () => undefined,
    };
  }

  output(): string {
    return this.stdout + this.stderr;
  }
}

function streaming(token: Uint8Array | null = TOKEN): CheckpointState {
  return { state: "STREAMING", reason: null, token, startAt: START_AT, t0: T0 };
}

function assertValueFree(bridge: Bridge): void {
  for (const value of [PASSWORD, HOST, "bridge_rw", "bridge_cdc"]) {
    assert.ok(!bridge.output().includes(value), `output must not carry ${value}`);
  }
}

// ------------------------------------------------------------------ at start: every contracted collection exists

test("a contracted collection missing at start exits 4 with CONTRACTED_COLLECTION_MISSING, a pre-open halt and a count only", async () => {
  for (const start of [streaming(), streaming(null)]) {
    const source = new Source(["users", "unrelated"]);
    const bridge = new Bridge({ state: start, source, batches: [["g1"]] });
    assert.equal(await main(["run"], bridge.deps()), EXIT.HALTED);
    assert.deepEqual(bridge.halts, [["CONTRACTED_COLLECTION_MISSING", "pre-open"]]);
    assert.equal(bridge.streams, 0, "no stream is opened");
    assert.deepEqual(bridge.applied, []);
    assert.deepEqual(bridge.alerts, [{ kind: "halt", code: "CONTRACTED_COLLECTION_MISSING", ns: null }]);
    assert.match(
      bridge.stderr,
      /pre-open check failed \(CONTRACTED_COLLECTION_MISSING\): 2 contracted collections are missing; marked HALTED and opened no stream/,
    );
    for (const name of ["offers", "wallets"]) assert.ok(!bridge.output().includes(name), `the line names no collection (${name})`);
    assertValueFree(bridge);
  }

  const one = new Bridge({ state: streaming(), source: new Source(["users", "offers"]) });
  assert.equal(await main(["run"], one.deps()), EXIT.HALTED);
  assert.match(one.stderr, /\(CONTRACTED_COLLECTION_MISSING\): 1 contracted collection is missing;/);
});

test("clear-halt keeps a missing-collection halt until the collections exist, then clears it without a probe", async () => {
  const CLEAR = ["clear-halt", "--reason", "CONTRACTED_COLLECTION_MISSING", "--operator", "kunanon", "--environment", "preview"];
  const halted: CheckpointState = { ...streaming(), state: "HALTED", reason: "CONTRACTED_COLLECTION_MISSING" };
  const control = { haltKind: "pre-open" as const, resumeAt: { t: BEGIN_S - 60, i: 1 } };
  const source = new Source(["users"]);

  const persists = new Bridge({ state: halted, control, source });
  assert.equal(await main(CLEAR, persists.deps()), EXIT.HALTED);
  assert.match(persists.stderr, /cause-persists \(CONTRACTED_COLLECTION_MISSING\): 2 contracted collections are missing in the pre-open check/);
  assert.deepEqual(persists.clears, []);

  source.collections.set("offers", true);
  source.collections.set("wallets", true);
  const fixed = new Bridge({ state: halted, control, source });
  assert.equal(await main(CLEAR, fixed.deps()), EXIT.OK, fixed.output());
  assert.deepEqual(fixed.clears, ["CONTRACTED_COLLECTION_MISSING"]);
  assert.match(fixed.stdout, /probe skipped/);
});

test("every contracted collection present opens the stream", async () => {
  const bridge = new Bridge({ state: streaming(), source: new Source([...CONTRACTED, "unrelated"]), batches: [["g1"]] });
  assert.equal(await main(["run"], bridge.deps()), EXIT.OK, bridge.output());
  assert.deepEqual(bridge.applied, ["g1"]);
  assert.deepEqual(bridge.halts, []);
});

// ------------------------------------------------------------------ the composed ports (src/connect.ts)

/** connectPorts over the fake source; no connection is opened. */
async function composed(source: Source, contracted?: (database: string) => readonly string[]) {
  const client = source.client() as MongoClient & { connect(): Promise<void>; close(): Promise<void> };
  Object.assign(client, { connect: async () => undefined, close: async () => undefined });
  const sql: SqlClient & { end(): Promise<void> } = {
    query: async () => ({ rows: [], rowCount: 0 }),
    transaction: async (fn) => fn(sql),
    end: async () => undefined,
  };
  const registry: TransformRegistry = { resolve: () => "raw-only", dispose: (_ns, doc) => doc };
  return connectPorts(parseConfig(["run"], ENV), {
    registry: () => registry,
    targets: () => ({
      mongo: client,
      sql,
      lock: { acquire: async () => 1n, held: false, confirm: async () => undefined, close: async () => undefined },
    }),
    now: () => new Date(BEGIN),
    ...(contracted === undefined ? {} : { contracted }),
  });
}

test("the composed pre-open check holds the start to the contracted collections: the code contracts by default", async () => {
  const resume = { kind: "resume", token: TOKEN } as const;
  const injected = await composed(new Source(["users"]), (database) => (database === APP ? CONTRACTED : []));
  assert.deepEqual(await injected.preOpen(resume), { ok: false, code: "CONTRACTED_COLLECTION_MISSING", reseed: false, missing: 2 });

  // bin/sync-bridge.ts passes no list: every code contract of the database is required.
  const required = contractedCollections(APP);
  assert.ok(required.length > 0);
  const empty = await composed(new Source([]));
  assert.deepEqual(await empty.preOpen(resume), { ok: false, code: "CONTRACTED_COLLECTION_MISSING", reseed: false, missing: required.length });
  const full = await composed(new Source(required));
  assert.deepEqual(await full.preOpen(resume), { ok: true });
});
