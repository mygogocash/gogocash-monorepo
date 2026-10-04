// The source checks (#3020; plan §7): the startup assertion that every
// contracted collection exists, and the 5-minute image-option and window
// checks (src/ops/checks.ts), alone and through main() with the real reads
// (src/capture/preopen.ts) over a fake MongoDB source and a fake clock. No
// server, no Postgres; every value is synthetic.

import assert from "node:assert/strict";
import { test } from "node:test";

import { Timestamp, type Document, type MongoClient } from "mongodb";

import type { OplogTs } from "../../../packages/data-model/src/archive/oplog.ts";
import type { TransformRegistry } from "../src/apply/transform-registry.ts";
import { contractedCollections, namespacesWithoutImages, preOpenCheck, windowCheck } from "../src/capture/preopen.ts";
import { parseConfig, type BridgeConfig } from "../src/config.ts";
import { connectPorts } from "../src/connect.ts";
import { SourceChecks, type CheckPage, type CheckReads, type WindowResult } from "../src/ops/checks.ts";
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
  /** Each read's server-side time limit (maxTimeMS), or null without one, in the order of `reads`. */
  readonly maxTimes: Array<number | null> = [];

  constructor(collections: readonly string[]) {
    for (const name of collections) this.collections.set(name, true);
  }

  client(): MongoClient {
    return {
      db: (name: string) => ({
        listCollections: (filter: Document, options: Document) => ({
          toArray: async () => {
            this.reads.push(`listCollections${options.nameOnly === true ? " nameOnly" : ""}`);
            this.maxTimes.push(typeof options.maxTimeMS === "number" ? options.maxTimeMS : null);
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
          this.maxTimes.push(typeof command.maxTimeMS === "number" ? command.maxTimeMS : null);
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
  /** Thrown by the stream after its last batch. */
  readonly streamThrows?: Error;
  /** The 5-minute checks' port: the real reads over the source by default; null leaves it off. */
  readonly checks?: Ports<Batch, Group>["checks"] | null;
}

/** main()'s ports over the fake source, an in-memory store and a fake clock. */
class Bridge {
  readonly alerts: Alert[] = [];
  readonly halts: Array<[string, HaltKind | undefined]> = [];
  readonly reseeds: string[] = [];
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
        markReseedRequired: async (code) => void this.reseeds.push(code),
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
          if (options.streamThrows !== undefined) throw options.streamThrows;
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
      ...(options.checks === null
        ? {}
        : {
            checks: options.checks ?? {
              imagesMissing: (readOptions) => namespacesWithoutImages(client, config.mongo.database, readOptions),
              window: (at, readOptions) => windowCheck(client, at, new Date(this.clock), readOptions),
            },
          }),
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

test("a run restart from a stored token checks the stored resume point before the collections: a lost one is a re-seed at once", async () => {
  const restart = (resumeAt: OplogTs, edit: (source: Source) => void) => {
    // Two of the three contracted collections are missing.
    const source = new Source(["users"]);
    edit(source);
    return new Bridge({ state: streaming(), control: { resumeAt }, source, batches: [["g1"]] });
  };
  const cases = [
    // The live oplog no longer holds the stored resume point.
    { code: "RESUME_BEFORE_OPLOG", bridge: restart({ t: BEGIN_S - 2 * DAY, i: 1 }, (source) => void (source.firstOplog = { t: BEGIN_S - DAY, i: 1 })) },
    // Its post-images have expired: clear-halt's rule, applied to the restart too.
    { code: "RESUME_TOO_OLD_FOR_IMAGES", bridge: restart({ t: BEGIN_S - 8 * DAY, i: 1 }, () => undefined) },
  ];
  for (const { code, bridge } of cases) {
    assert.equal(await main(["run"], bridge.deps()), EXIT.RESEED_REQUIRED, bridge.output());
    assert.deepEqual(bridge.reseeds, [code], "marked RESEED_REQUIRED, never hidden behind the missing collections' halt");
    assert.deepEqual(bridge.halts, []);
    assert.equal(bridge.streams, 0, "no stream is opened");
    assert.deepEqual(bridge.alerts, [
      { kind: "reseed-required", code, ns: null },
      { kind: "route-c-stale", code, ns: null },
    ]);
    assert.match(bridge.stderr, new RegExp(`pre-open check failed; opened no stream \\(${code}\\); marked RESEED_REQUIRED and Route C readers stale`));
  }

  // Inside both windows the missing collections still halt the restart.
  const inside = restart({ t: BEGIN_S - 60, i: 1 }, () => undefined);
  assert.equal(await main(["run"], inside.deps()), EXIT.HALTED, inside.output());
  assert.deepEqual(inside.halts, [["CONTRACTED_COLLECTION_MISSING", "pre-open"]]);
  assert.deepEqual(inside.reseeds, []);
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

// ------------------------------------------------------------------ the 5-minute checks, alone (src/ops/checks.ts)

const MIN = 60_000;
const HOUR = 60 * MIN;
const OK_WINDOW: WindowResult = { ok: true, margins: { oplogSeconds: 30 * DAY, imageSeconds: 7 * DAY, marginSeconds: DAY } };

/** Reads that answer from the given values; a function value is called at read time. */
function reads(images: readonly string[] | (() => Promise<readonly string[]>), window: WindowResult | null | (() => Promise<WindowResult | null>)): CheckReads {
  return {
    imagesMissing: typeof images === "function" ? images : async () => images,
    window: typeof window === "function" ? window : async () => window,
  };
}

interface Reported {
  readonly pages: CheckPage[];
  readonly failures: string[];
}

/** Starts a run at `at` (it must be due) and returns what it reported once both reads settled. */
async function runAt(checks: SourceChecks, at: number, read: CheckReads): Promise<Reported> {
  assert.equal(checks.start(at), true, `a run is due at ${at / MIN} min`);
  const reported: Reported = { pages: [], failures: [] };
  await checks.run(read, at, { page: (page) => void reported.pages.push(page), fail: (line) => void reported.failures.push(line) });
  return reported;
}

test("a check run is due one 5-minute interval after the last started, and never while one is in flight", async () => {
  const checks = new SourceChecks(0);
  assert.equal(checks.start(5 * MIN - 1), false);
  assert.equal(checks.start(5 * MIN), true);
  // In flight: not due again, however late.
  assert.equal(checks.start(60 * MIN), false);
  await checks.run(reads([], OK_WINDOW), 5 * MIN, { page: () => undefined, fail: () => undefined });
  assert.equal(checks.start(10 * MIN - 1), false);
  assert.equal(checks.start(10 * MIN), true);
  assert.throws(() => new SourceChecks(0, { intervalMs: 0 }), RangeError);
});

test("a namespace without images pages images-missing at once, again only hourly while it persists, and at once when another joins", async () => {
  const checks = new SourceChecks(0);
  assert.deepEqual(await runAt(checks, 5 * MIN, reads([], OK_WINDOW)), { pages: [], failures: [] });
  const first = await runAt(checks, 10 * MIN, reads(["gogocash.wallets"], OK_WINDOW));
  assert.deepEqual(first, {
    pages: [
      {
        kind: "images-missing",
        code: "images-missing",
        ns: "gogocash.wallets",
        note: "1 namespace without changeStreamPreAndPostImages: gogocash.wallets; turn the images on (ops-run images-on, plan §7)",
      },
    ],
    failures: [],
  });
  // The same gap, within the hour: no page.
  assert.deepEqual((await runAt(checks, 15 * MIN, reads(["gogocash.wallets"], OK_WINDOW))).pages, []);
  // Another namespace joins: at once, naming no single one.
  const grown = await runAt(checks, 20 * MIN, reads(["gogocash.offers", "gogocash.wallets"], OK_WINDOW));
  assert.deepEqual(
    grown.pages.map(({ ns, note }) => [ns, note]),
    [[null, "2 namespaces without changeStreamPreAndPostImages: gogocash.offers, gogocash.wallets; turn the images on (ops-run images-on, plan §7)"]],
  );
  // One shrinks away: still a gap, no new namespace, so no page until the hour is up.
  assert.deepEqual((await runAt(checks, 25 * MIN, reads(["gogocash.wallets"], OK_WINDOW))).pages, []);
  assert.deepEqual((await runAt(checks, 80 * MIN, reads(["gogocash.wallets"], OK_WINDOW))).pages.length, 1);
  // Fixed, then broken again: the next gap pages at once.
  assert.deepEqual((await runAt(checks, 85 * MIN, reads([], OK_WINDOW))).pages, []);
  assert.deepEqual((await runAt(checks, 90 * MIN, reads(["gogocash.wallets"], OK_WINDOW))).pages.length, 1);
});

test("an images-missing note lists at most 10 printable namespaces and counts the rest", async () => {
  const many = Array.from({ length: 12 }, (_, k) => `gogocash.c${String(k).padStart(2, "0")}`);
  const run = await runAt(new SourceChecks(0), 5 * MIN, reads([...many, "gogocash.bad name {}"], OK_WINDOW));
  assert.equal(
    run.pages[0]?.note,
    `13 namespaces without changeStreamPreAndPostImages: ${many.slice(0, 10).join(", ")} and 3 more; turn the images on (ops-run images-on, plan §7)`,
  );
});

test("a resume point under the 24 h margin pages margin-low with what is left; out of a window pages its re-seed code", async () => {
  const checks = new SourceChecks(0);
  const low: WindowResult = { ok: true, marginLow: true, margins: { oplogSeconds: 23 * 3600, imageSeconds: 7 * DAY - 60, marginSeconds: DAY } };
  assert.deepEqual((await runAt(checks, 5 * MIN, reads([], OK_WINDOW))).pages, []);
  assert.deepEqual((await runAt(checks, 10 * MIN, reads([], low))).pages, [
    {
      kind: "margin-low",
      code: "RESUME_MARGIN_LOW",
      ns: null,
      note:
        "the stored resume point has 23.0 h of oplog before it and its post-images expire in 167.9 h, under the 24.0 h margin: " +
        "a bridge stopped that long could not resume without a re-seed (plan §6.1, §7.3)",
    },
  ]);
  // Persisting: hourly. A worse verdict: at once.
  assert.deepEqual((await runAt(checks, 15 * MIN, reads([], low))).pages, []);
  const gone = await runAt(checks, 20 * MIN, reads([], { ok: false, code: "RESUME_BEFORE_OPLOG", reseed: true }));
  assert.deepEqual(gone.pages.map(({ code, note }) => [code, note]), [
    [
      "RESUME_BEFORE_OPLOG",
      "the live oplog no longer holds the stored resume point: the open stream keeps applying, but a restart or a clear-halt needs a re-seed (plan §7.3)",
    ],
  ]);
  // Recovered, then low again: at once.
  assert.deepEqual((await runAt(checks, 25 * MIN, reads([], OK_WINDOW))).pages, []);
  assert.deepEqual((await runAt(checks, 30 * MIN, reads([], low))).pages.length, 1);
  // Images off: the oplog alone is in charge, and the note says so.
  const off: WindowResult = { ok: true, marginLow: true, margins: { oplogSeconds: 3600, imageSeconds: "off", marginSeconds: DAY } };
  const offRun = await runAt(new SourceChecks(0), 5 * MIN, reads([], off));
  assert.match(offRun.pages[0]!.note, /has 1\.0 h of oplog before it and its post-images expire with the oplog \(expireAfterSeconds off\), under the 24\.0 h margin/);
  // No resume point yet: nothing to check.
  assert.deepEqual(await runAt(new SourceChecks(0), 5 * MIN, reads([], null)), { pages: [], failures: [] });
});

test("before the first commit the archive start's verdict pages its own code: any restart now re-seeds, or halts with expiry off", async () => {
  const checks = new SourceChecks(0);
  const restart = "the open stream keeps applying, but no group has committed yet, so any restart now";
  const cases: Array<[WindowResult, string]> = [
    [{ ok: false, code: "START_BEFORE_OPLOG", reseed: true }, `the live oplog no longer holds the archive start: ${restart} re-seeds (plan §6.1, §7.3)`],
    [
      { ok: false, code: "START_MARGIN_TOO_SMALL", reseed: true },
      `the live oplog holds less than the margin before the archive start: ${restart} re-seeds (plan §6.1, §7.3)`,
    ],
    [
      { ok: false, code: "START_TOO_OLD_FOR_IMAGES", reseed: true },
      `the archive start's post-images expire within the margin: ${restart} re-seeds (plan §6.1, §7.3)`,
    ],
    [
      { ok: false, code: "PREIMAGE_EXPIRY_OFF", reseed: false },
      `pre-image expiry is off: ${restart} halts (PREIMAGE_EXPIRY_OFF) until G5's expireAfterSeconds is set again (plan §6.1)`,
    ],
  ];
  for (const [index, [result, note]] of cases.entries()) {
    // A different code each run: each pages at once.
    assert.deepEqual(await runAt(checks, (index + 1) * 5 * MIN, reads([], result)), {
      pages: [{ kind: "margin-low", code: result.ok ? "" : result.code, ns: null, note }],
      failures: [],
    });
  }
  // Inside the archive rules: nothing to page.
  assert.deepEqual(await runAt(checks, 25 * MIN, reads([], OK_WINDOW)), { pages: [], failures: [] });
});

test("a read that fails or times out is one value-free line, never a page or a throw, and the next run is due on time", async () => {
  const SENTINEL = "SENTINEL-doc-value";
  const refused = Object.assign(new Error(`E11000 ${SENTINEL}`), { name: "MongoServerError", codeName: "Unauthorized" });
  const checks = new SourceChecks(0, { timeoutMs: 50 });
  const run = await runAt(
    checks,
    5 * MIN,
    reads(
      async () => {
        throw refused;
      },
      () => new Promise<never>(() => undefined),
    ),
  );
  assert.deepEqual(run, {
    pages: [],
    failures: [
      "the image-option check failed (MongoServerError Unauthorized); nothing was paged and the stream keeps applying",
      "the window check timed out after 50 ms; nothing was paged and the stream keeps applying",
    ],
  });
  assert.ok(!run.failures.join("\n").includes(SENTINEL));
  // A synchronous throw, a non-Error and an unreadable source configuration are failures too.
  const odd = await runAt(
    checks,
    10 * MIN,
    reads(
      () => {
        throw "a string";
      },
      { ok: false, code: "PREIMAGE_CONFIG_UNREADABLE", reseed: false },
    ),
  );
  assert.deepEqual(odd.failures, [
    "the image-option check failed (a non-Error value); nothing was paged and the stream keeps applying",
    "the window check could not read the source (PREIMAGE_CONFIG_UNREADABLE); nothing was paged and the stream keeps applying",
  ]);
  assert.equal(checks.start(15 * MIN), true);
});

test("each read reports as it settles, so a hanging one never holds back the other's page", async () => {
  const checks = new SourceChecks(0);
  const reported: Reported = { pages: [], failures: [] };
  assert.equal(checks.start(5 * MIN), true);
  const pending = checks.run(reads(["gogocash.wallets"], () => new Promise<never>(() => undefined)), 5 * MIN, {
    page: (page) => void reported.pages.push(page),
    fail: (line) => void reported.failures.push(line),
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(reported.pages.map(({ kind }) => kind), ["images-missing"]);
  assert.equal(checks.start(60 * MIN), false, "still in flight: the window read has not settled");
  checks.close();
  void pending;
});

test("after close() a run in flight reports nothing, and a sink that throws is contained", async () => {
  const checks = new SourceChecks(0);
  let release: (value: readonly string[]) => void = () => undefined;
  const reported: Reported = { pages: [], failures: [] };
  assert.equal(checks.start(5 * MIN), true);
  const pending = checks.run(reads(() => new Promise((resolve) => (release = resolve)), OK_WINDOW), 5 * MIN, {
    page: (page) => void reported.pages.push(page),
    fail: (line) => void reported.failures.push(line),
  });
  checks.close();
  release(["gogocash.wallets"]);
  await pending;
  assert.deepEqual(reported, { pages: [], failures: [] });
  assert.equal(checks.start(60 * MIN), false, "a closed checker starts nothing");

  const throwing = new SourceChecks(0);
  assert.equal(throwing.start(5 * MIN), true);
  await throwing.run(reads(["gogocash.wallets"], OK_WINDOW), 5 * MIN, {
    page: () => {
      throw new Error("stderr is gone");
    },
    fail: () => undefined,
  });
});

// ------------------------------------------------------------------ the 5-minute checks through main(), on a fake clock

/** A run whose clock moves one minute before each of `minutes` one-group batches; `at(minute)` changes the source then. */
function minuteRun(source: Source, minutes: number, at: (minute: number) => void, options: Partial<Options> = {}): Bridge {
  const bridge: Bridge = new Bridge({
    state: streaming(),
    control: { resumeAt: { t: BEGIN_S, i: 1 } },
    source,
    batches: Array.from({ length: minutes }, (_, k) => [`g${k + 1}`]),
    beforeBatch: (index) => {
      bridge.clock = BEGIN + (index + 1) * MINUTE_MS;
      at(index + 1);
    },
    ...options,
  });
  return bridge;
}

test("a collMod that turns images off pages images-missing within one 5-minute interval, and the stream never waits for it", async () => {
  const source = new Source([...CONTRACTED, "_markers"]);
  let pagedAt: number | null = null;
  const bridge = minuteRun(source, 16, (minute) => {
    if (minute === 6) source.collections.set("wallets", false);
  });
  const deps = bridge.deps();
  const send = deps.alerts!.send;
  const recording = { ...deps, alerts: { send: async (alert: Alert) => ((pagedAt ??= bridge.clock), send(alert)) } };

  assert.equal(await main(["run"], recording), EXIT.OK, bridge.output());
  assert.equal(bridge.applied.length, 16, "every group applied");
  assert.deepEqual(bridge.alerts, [{ kind: "images-missing", code: "images-missing", ns: "gogocash.wallets" }]);
  // Turned off at minute 6, checked at 5, 10 and 15: paged by the run at minute 10.
  assert.ok(pagedAt !== null && pagedAt - (BEGIN + 6 * MINUTE_MS) <= 5 * MINUTE_MS, "paged within one interval of the collMod");
  assert.match(
    bridge.stderr,
    /alert images-missing \(images-missing\) in gogocash\.wallets; 1 namespace without changeStreamPreAndPostImages: gogocash\.wallets/,
  );
  assert.deepEqual(bridge.halts, []);
  assertValueFree(bridge);
});

test("an oplog first entry moving inside the 24 h margin pages margin-low while running", async () => {
  const source = new Source(CONTRACTED);
  const bridge = minuteRun(source, 11, (minute) => {
    // Retention shrinks: the first entry is now 23 h before the clock.
    if (minute === 7) source.firstOplog = { t: Math.floor(bridge.clock / 1000) - 23 * 3600, i: 1 };
  });
  assert.equal(await main(["run"], bridge.deps()), EXIT.OK, bridge.output());
  assert.equal(bridge.applied.length, 11);
  assert.deepEqual(bridge.alerts, [{ kind: "margin-low", code: "RESUME_MARGIN_LOW", ns: null }]);
  // The stored resume point is the last committed group's clusterTime: minute 10's, committed before the check at 10
  // starts. The image figure depends on whether minute 11's tick lands before the read, so only its shape is pinned.
  assert.match(
    bridge.stderr,
    /alert margin-low \(RESUME_MARGIN_LOW\); the stored resume point has 23\.0 h of oplog before it and its post-images expire in 16[78]\.\d h, under the 24\.0 h margin/,
  );
  assert.deepEqual(bridge.halts, []);
});

test("an archive start not yet committed is checked by the archive rules a restart would apply; a store without a resume point checks nothing", async () => {
  const source = new Source(CONTRACTED);
  // The archive start's oplog margin: 2 days before the start would be fine; 23 h is inside the margin.
  source.firstOplog = { t: START_AT.t - 23 * 3600, i: 1 };
  const fresh = minuteRun(source, 6, () => undefined, { state: streaming(null), control: { resumeAt: null }, batches: [[], [], [], [], [], []] });
  // The pre-open check of the archive start itself would refuse that margin; this run's check is the 5-minute one.
  const deps = fresh.deps();
  assert.equal(
    await main(["run"], { ...deps, connect: async (config) => ({ ...(await deps.connect(config)), preOpen: async () => ({ ok: true }) }) }),
    EXIT.OK,
    fresh.output(),
  );
  // Not RESUME_MARGIN_LOW: a restart re-runs the archive start's own check, which refuses at the margin.
  assert.deepEqual(fresh.alerts, [{ kind: "margin-low", code: "START_MARGIN_TOO_SMALL", ns: null }]);
  assert.match(
    fresh.stderr,
    /alert margin-low \(START_MARGIN_TOO_SMALL\); the live oplog holds less than the margin before the archive start: the open stream keeps applying, but no group has committed yet, so any restart now re-seeds/,
  );
  assert.deepEqual(fresh.halts, []);
  assert.deepEqual(fresh.reseeds, []);

  const resumed = minuteRun(new Source(CONTRACTED), 6, () => undefined, { control: { resumeAt: null }, batches: [[], [], [], [], [], []] });
  assert.equal(await main(["run"], resumed.deps()), EXIT.OK, resumed.output());
  assert.deepEqual(resumed.alerts, []);
  assert.doesNotMatch(resumed.stderr, /window check/);
});

test("a check read that fails or hangs never halts, marks or blocks the stream, and prints one value-free line", async () => {
  const SENTINEL = "SENTINEL-doc-value";
  const bridge = minuteRun(new Source(CONTRACTED), 8, () => undefined, {
    checks: {
      imagesMissing: async () => {
        throw Object.assign(new Error(`E11000 ${SENTINEL}`), { name: "MongoServerError", codeName: "Unauthorized" });
      },
      window: () => new Promise<never>(() => undefined),
    },
  });
  const started = Date.now();
  assert.equal(await main(["run"], bridge.deps()), EXIT.OK, bridge.output());
  assert.ok(Date.now() - started < 20_000, "the hanging read never held the run");
  assert.equal(bridge.applied.length, 8);
  assert.deepEqual(bridge.halts, []);
  assert.deepEqual(bridge.alerts, []);
  assert.match(bridge.stderr, /the image-option check failed \(MongoServerError Unauthorized\); nothing was paged and the stream keeps applying/);
  assert.ok(!bridge.output().includes(SENTINEL));
});

test("a check still in flight when the run ends reports nothing after it", async () => {
  let release: (missing: readonly string[]) => void = () => undefined;
  let started = false;
  const bridge = minuteRun(new Source(CONTRACTED), 5, () => undefined, {
    checks: {
      imagesMissing: () =>
        new Promise((resolve) => {
          started = true;
          release = resolve;
        }),
      window: async () => ({ ok: true }),
    },
  });
  assert.equal(await main(["run"], bridge.deps()), EXIT.OK, bridge.output());
  // The check started after minute 5's batch, the last; its read settles once run has returned.
  assert.ok(started, "a check was in flight");
  release(["gogocash.wallets"]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(bridge.alerts, []);
  assert.doesNotMatch(bridge.stderr, /images-missing/);
});

test("a check still in flight when a pass halts pages nothing after the halt", async () => {
  let release: (missing: readonly string[]) => void = () => undefined;
  let started = false;
  const failure = Object.assign(new Error("connection reset"), { name: "MongoServerError", codeName: "HostUnreachable" });
  const bridge = minuteRun(new Source(CONTRACTED), 5, () => undefined, {
    streamThrows: failure,
    checks: {
      imagesMissing: () =>
        new Promise((resolve) => {
          started = true;
          release = resolve;
        }),
      window: async () => ({ ok: true }),
    },
  });
  const deps = bridge.deps();
  const send = deps.alerts!.send;
  // The read settles while the halt page is sent, before the pass returns.
  const halting: Deps<Batch, Group> = {
    ...deps,
    alerts: {
      send: async (alert: Alert) => {
        await send(alert);
        if (alert.kind !== "halt") return;
        release(["gogocash.wallets"]);
        await new Promise((resolve) => setImmediate(resolve));
      },
    },
  };
  assert.equal(await main(["run"], halting), EXIT.HALTED, bridge.output());
  assert.ok(started, "a check was in flight");
  assert.deepEqual(bridge.halts, [["HostUnreachable", "server"]]);
  assert.deepEqual(bridge.alerts, [{ kind: "halt", code: "HostUnreachable", ns: null }]);
  assert.doesNotMatch(bridge.stderr, /alert images-missing/);
});

test("the 5-minute reads carry the check's 30 s timeout to the server as maxTimeMS; the pre-open reads carry none", async () => {
  const source = new Source(CONTRACTED);
  const bridge = minuteRun(source, 11, () => undefined);
  assert.equal(await main(["run"], bridge.deps()), EXIT.OK, bridge.output());
  const limits = source.reads.map((read, k) => `${read} ${source.maxTimes[k] ?? "none"}`);
  assert.deepEqual(limits.slice(0, 5), ["hello none", "buildInfo none", "getClusterParameter none", "find none", "listCollections nameOnly none"]);
  // Two runs, at minutes 5 and 10: the image read, then the window's two reads.
  assert.equal(limits.length, 5 + 2 * 3, limits.join(", "));
  for (const limit of limits.slice(5)) assert.match(limit, /^(listCollections|getClusterParameter|find) 30000$/);
});

test("without a checks port no check runs", async () => {
  const source = new Source(CONTRACTED);
  const bridge = minuteRun(source, 11, (minute) => {
    if (minute === 2) source.collections.set("wallets", false);
  }, { checks: null });
  assert.equal(await main(["run"], bridge.deps()), EXIT.OK, bridge.output());
  assert.deepEqual(bridge.alerts, []);
  assert.ok(!source.reads.includes("listCollections"), "only the pre-open check listed collections");
});

test("the composed ports carry the 5-minute checks' reads over the application database", async () => {
  const source = new Source([...CONTRACTED, "_markers"]);
  source.collections.set("wallets", false);
  source.firstOplog = { t: BEGIN_S - 23 * 3600, i: 1 };
  const ports = await composed(source, () => CONTRACTED);
  assert.ok(ports.checks !== undefined, "connectPorts composes the checks");
  assert.deepEqual(await ports.checks.imagesMissing({ maxTimeMS: 30_000 }), [`${APP}.wallets`]);
  assert.deepEqual(await ports.checks.window({ t: BEGIN_S, i: 1 }, { archive: false, maxTimeMS: 30_000 }), {
    ok: true,
    marginLow: true,
    margins: { oplogSeconds: 23 * 3600, imageSeconds: 7 * DAY, marginSeconds: DAY },
  });
  // The same point as an archive start: the archive rules refuse at the margin.
  assert.deepEqual(await ports.checks.window({ t: BEGIN_S, i: 1 }, { archive: true, maxTimeMS: 30_000 }), {
    ok: false,
    code: "START_MARGIN_TOO_SMALL",
    reseed: true,
  });
  // Every read the composed checks sent carried the limit.
  const sent = source.reads.map((read, k) => `${read} ${source.maxTimes[k] ?? "none"}`);
  assert.deepEqual(sent, ["listCollections 30000", "getClusterParameter 30000", "find 30000", "getClusterParameter 30000", "find 30000"]);
});
