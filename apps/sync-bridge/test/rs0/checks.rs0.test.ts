// The source checks on a real server (#3020; plan §7): the startup assertion
// that every contracted collection exists, and the 5-minute image-option and
// window checks, through the real reads and through main() with the real
// ports (src/connect.ts) on a throwaway rs0 and an in-process PGlite. The
// 5-minute interval runs on a fake clock that moves a minute per batch; the
// reads hit the real server. Every value is synthetic.

import assert from "node:assert/strict";

import { PGlite } from "@electric-sql/pglite";
import { MongoClient, type Db } from "mongodb";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import type { TxnGroup } from "../../src/capture/grouper.ts";
import { namespacesWithoutImages, preOpenCheck, windowCheck } from "../../src/capture/preopen.ts";
import type { StreamBatch } from "../../src/capture/stream.ts";
import { connectPorts, type ConnectParts } from "../../src/connect.ts";
import { EXIT, main, type Alert, type Ports } from "../../src/main.ts";
import { createCheckpointStore } from "../../src/state/store.ts";
import { testRegistry } from "../support/applier-suite.ts";
import { pgliteSqlClient, pgliteWriterLock } from "../support/pglite.ts";
import { marker, rs0Test, type Rs0 } from "./harness.ts";

type BridgePorts = Ports<StreamBatch, TxnGroup>;

/** Never connected: the targets below hand the bridge PGlite instead. */
const PG_URL = "postgresql://bridge_rw@127.0.0.1:5432/gogocash?sslmode=verify-full";

/** The replica set's loopback host:port, as a URI authority. */
function authorityOf(rs: Rs0): string {
  const first = rs.client.options.hosts[0];
  assert.ok(first?.host !== undefined && first.host !== null && first.port !== undefined);
  return `${first.host.includes(":") ? `[${first.host}]` : first.host}:${first.port}`;
}

interface Harness {
  /** Runs main() once with `argv`; `override` adjusts the composed ports. */
  run(argv: readonly string[], override?: (ports: BridgePorts) => Partial<BridgePorts>): Promise<number>;
  readonly alerts: Alert[];
  output(): string;
  readonly pg: PGlite;
}

/** main() with the real ports on `db`, PGlite for Postgres, and the contracted list `contracted`. */
function harness(rs: Rs0, db: Db, startAt: OplogTs, parts: Partial<Pick<ConnectParts, "contracted" | "now">> = {}): Harness {
  const pg = new PGlite();
  const sql = pgliteSqlClient(pg);
  const alerts: Alert[] = [];
  let output = "";
  const meta = JSON.stringify({ schema: "archive-meta/v1", namespaces: [], oplog: { entries: 1, first_ts: startAt, last_ts: startAt } });
  const now = parts.now ?? (() => new Date());
  return {
    pg,
    alerts,
    output: () => output,
    run: (argv, override) =>
      main<StreamBatch, TxnGroup>(argv, {
        env: { SYNC_BRIDGE_MONGO_URI: `mongodb://${authorityOf(rs)}/${db.databaseName}?directConnection=true`, SYNC_BRIDGE_PG_URL: PG_URL },
        stdout: { write: (chunk: string) => (output += chunk) },
        stderr: { write: (chunk: string) => (output += chunk) },
        readFile: async () => meta,
        now,
        connect: async (config) => {
          const ports: BridgePorts = await connectPorts(config, {
            registry: () => testRegistry(),
            targets: (target) => ({
              mongo: new MongoClient(target.mongo.uri, { serverSelectionTimeoutMS: 10_000 }),
              // PGlite outlives each run; the test closes it.
              sql: { ...sql, end: async () => undefined },
              lock: pgliteWriterLock(pg),
            }),
            now,
            ...(parts.contracted === undefined ? {} : { contracted: parts.contracted }),
          });
          return { ...ports, ...override?.(ports) };
        },
        alerts: { send: async (alert) => void alerts.push(alert) },
      }),
  };
}

rs0Test("the pre-open check counts the contracted collections a real database lacks; a view of the name does not count, and a lost start outranks them", async (rs) => {
  const db = rs.database("checks_contracted");
  await rs.createCollection(db, "present");
  await db.createCollection("shadowed", { viewOn: "present", pipeline: [] });
  const resume = { kind: "resume", token: new Uint8Array([5, 0, 0, 0, 0]) } as const;
  const contracted = { database: db.databaseName, collections: ["present", "absent_a", "absent_b", "shadowed"] };

  assert.deepEqual(await preOpenCheck(rs.client, resume, new Date(), { contracted }), {
    ok: false,
    code: "CONTRACTED_COLLECTION_MISSING",
    reseed: false,
    missing: 3,
  });
  // A lost start outranks them: the re-seed verdict, never this halt.
  assert.deepEqual(await preOpenCheck(rs.client, { kind: "archive", startAt: { t: 1, i: 1 } }, new Date(), { contracted }), {
    ok: false,
    code: "START_BEFORE_OPLOG",
    reseed: true,
  });
  await db.collection("shadowed").drop();
  for (const name of ["absent_a", "absent_b", "shadowed"]) await rs.createCollection(db, name);
  assert.deepEqual(await preOpenCheck(rs.client, resume, new Date(), { contracted }), { ok: true });
});

rs0Test("run exits 4 with CONTRACTED_COLLECTION_MISSING through the real ports, and clear-halt clears it once they exist", async (rs) => {
  const db = rs.database("checks_contracted_run");
  await rs.createCollection(db, "_markers");
  await rs.createCollection(db, "widgets");
  // Throwaway set only: a numeric expiry, so clear-halt's archive-start check can pass.
  await rs.setImageExpiry(3600);
  const startAt = (await marker(db)).at;
  const contracted = ["widgets", "gadgets", "gizmos"];
  const h = harness(rs, db, startAt, { contracted: (database) => (database === db.databaseName ? contracted : []) });
  // Margin 0: a set minutes old holds no 24 h of oplog before the archive
  // start, and the windows are checked before the collections. The composed
  // check is asked too, on a resume start, which has no window to check.
  let composed: unknown = null;
  const marginZero = (ports: BridgePorts) => ({
    preOpen: async (start: Parameters<BridgePorts["preOpen"]>[0], options?: Parameters<BridgePorts["preOpen"]>[1]) => {
      composed ??= await ports.preOpen({ kind: "resume", token: new Uint8Array([5, 0, 0, 0, 0]) });
      return preOpenCheck(rs.client, start, new Date(), {
        marginSeconds: 0,
        resumeAt: options?.resumeAt ?? null,
        contracted: { database: db.databaseName, collections: contracted },
      });
    },
  });
  try {
    assert.equal(await h.run(["init", "--archive-meta", "/evidence/archive.meta.json"]), EXIT.OK, h.output());
    assert.equal(await h.run(["run"], marginZero), EXIT.HALTED, h.output());
    assert.deepEqual(composed, { ok: false, code: "CONTRACTED_COLLECTION_MISSING", reseed: false, missing: 2 });
    assert.match(h.output(), /pre-open check failed \(CONTRACTED_COLLECTION_MISSING\): 2 contracted collections are missing; marked HALTED and opened no stream/);
    for (const name of ["gadgets", "gizmos"]) assert.ok(!h.output().includes(name), `the output names no collection (${name})`);
    assert.deepEqual(h.alerts, [{ kind: "halt", code: "CONTRACTED_COLLECTION_MISSING", ns: null }]);
    const store = createCheckpointStore(pgliteSqlClient(h.pg));
    assert.equal((await store.load())?.state, "HALTED");
    assert.equal((await store.loadControl())?.haltKind, "pre-open");

    for (const name of ["gadgets", "gizmos"]) await rs.createCollection(db, name);
    const clear = ["clear-halt", "--reason", "CONTRACTED_COLLECTION_MISSING", "--operator", "kunanon", "--environment", "preview"];
    assert.equal(await h.run(clear, marginZero), EXIT.OK, h.output());
    assert.match(h.output(), /probe skipped/);
    assert.equal((await store.load())?.state, "STREAMING");
  } finally {
    await h.pg.close();
  }
});

rs0Test("the 5-minute reads on a real server: a collMod that turns images off, and the window at a resume point", async (rs) => {
  const db = rs.database("checks_reads");
  await rs.createCollection(db, "_markers");
  await rs.createCollection(db, "widgets");
  await db.createCollection("recent", { viewOn: "widgets", pipeline: [] });
  assert.deepEqual(await namespacesWithoutImages(rs.client, db.databaseName), []);
  await db.command({ collMod: "widgets", changeStreamPreAndPostImages: { enabled: false } });
  assert.deepEqual(await namespacesWithoutImages(rs.client, db.databaseName), [`${db.databaseName}.widgets`]);

  // Throwaway set only: a 10-day expiry. A set minutes old holds far less
  // than 24 h of oplog before any resume point: the margin is low.
  await rs.setImageExpiry(10 * 86_400);
  const at = (await marker(db)).at;
  const low = await windowCheck(rs.client, at, new Date());
  assert.ok(low.ok && low.marginLow === true, "a set minutes old is under the 24 h oplog margin");
  assert.ok(low.ok && low.margins.oplogSeconds < 86_400 && low.margins.imageSeconds !== "off" && low.margins.imageSeconds > 9 * 86_400);
  const loose = await windowCheck(rs.client, at, new Date(), { marginSeconds: 0 });
  assert.ok(loose.ok && loose.marginLow === undefined && loose.margins.marginSeconds === 0, "margin 0 is never low");
  assert.deepEqual(await windowCheck(rs.client, { t: 1, i: 1 }, new Date()), { ok: false, code: "RESUME_BEFORE_OPLOG", reseed: true });

  // With the check's server-side limit, as run sends them: mongod 8.0 takes maxTimeMS on each read.
  assert.deepEqual(await namespacesWithoutImages(rs.client, db.databaseName, { maxTimeMS: 30_000 }), [`${db.databaseName}.widgets`]);
  const limited = await windowCheck(rs.client, at, new Date(), { maxTimeMS: 30_000 });
  assert.ok(limited.ok && limited.marginLow === true, "the limited read gives the same verdict");
  // The same point as an archive start no group has committed past: the archive rules refuse at the margin.
  assert.deepEqual(await windowCheck(rs.client, at, new Date(), { archive: true, maxTimeMS: 30_000 }), {
    ok: false,
    code: "START_MARGIN_TOO_SMALL",
    reseed: true,
  });
  const archiveLoose = await windowCheck(rs.client, at, new Date(), { archive: true, marginSeconds: 0 });
  assert.ok(archiveLoose.ok && archiveLoose.margins.marginSeconds === 0 && archiveLoose.margins.oplogSeconds >= 0, "margin 0 admits the start");
});

rs0Test(
  "a run restart whose stored resume point has outlived its images is a re-seed at once, though a contracted collection is missing",
  async (rs) => {
    const db = rs.database("checks_restart");
    await rs.createCollection(db, "_markers");
    await rs.createCollection(db, "widgets");
    // Throwaway set only: a 1 h expiry, so a bridge clock 2 h ahead puts the stored resume point past it.
    await rs.setImageExpiry(3600);
    const startAt = (await marker(db)).at;
    await db.command({ insert: "widgets", documents: [{ _id: "w-1", n: 1 }] });
    let aheadMs = 0;
    // "gadgets" was never created.
    const h = harness(rs, db, startAt, { contracted: () => ["widgets", "gadgets"], now: () => new Date(Date.now() + aheadMs) });
    const store = createCheckpointStore(pgliteSqlClient(h.pg));
    try {
      assert.equal(await h.run(["init", "--archive-meta", "/evidence/archive.meta.json"]), EXIT.OK, h.output());
      // The first run, from the archive start with margin 0 and no collection assertion, stops once a group committed.
      const first = await h.run(["run"], (ports) => ({
        preOpen: (start, options) => preOpenCheck(rs.client, start, new Date(), { marginSeconds: 0, resumeAt: options?.resumeAt ?? null }),
        stream: (start) =>
          (async function* () {
            let batches = 0;
            for await (const batch of ports.stream(start)) {
              yield batch;
              batches += 1;
              if ((await store.loadControl())?.resumeAt != null || batches >= 30) return;
            }
          })(),
      }));
      assert.equal(first, EXIT.OK, h.output());
      const resumeAt = (await store.loadControl())?.resumeAt;
      assert.ok(resumeAt !== null && resumeAt !== undefined, "a group committed, so the restart resumes from a stored token");

      // The restart, through the composed pre-open check: the stored resume point is checked before the collections.
      aheadMs = 2 * 3600 * 1000;
      assert.equal(await h.run(["run"]), EXIT.RESEED_REQUIRED, h.output());
      assert.equal((await store.load())?.state, "RESEED_REQUIRED");
      assert.ok((await store.loadControl())?.routeCStaleSince != null, "Route C readers are marked stale");
      // lag-high is the lag gate's own page (#3231), driven by this test's
      // clock; the restart's pages are the rest.
      assert.deepEqual(
        h.alerts.filter((alert) => alert.kind !== "lag-high"),
        [
          { kind: "reseed-required", code: "RESUME_TOO_OLD_FOR_IMAGES", ns: null },
          { kind: "route-c-stale", code: "RESUME_TOO_OLD_FOR_IMAGES", ns: null },
        ],
      );
      assert.doesNotMatch(h.output(), /CONTRACTED_COLLECTION_MISSING/);
    } finally {
      await h.pg.close();
    }
  },
  { timeout: 180_000 },
);

rs0Test(
  "run pages margin-low and, within one interval of a collMod that turns images off, images-missing, and keeps applying",
  async (rs) => {
    const db = rs.database("checks_run");
    await rs.createCollection(db, "_markers");
    await rs.createCollection(db, "widgets");
    // Throwaway set only: a 10-day expiry, so only the oplog margin is low.
    await rs.setImageExpiry(10 * 86_400);
    const startAt = (await marker(db)).at;
    await db.command({ insert: "widgets", documents: [{ _id: "w-1", n: 1 }] });

    const base = Date.now();
    let minute = 0;
    const clock = () => new Date(base + minute * 60_000);
    let collModAt: number | null = null;
    let imagesPagedAt: number | null = null;
    const h = harness(rs, db, startAt, { contracted: () => ["widgets"], now: clock });
    try {
      assert.equal(await h.run(["init", "--archive-meta", "/evidence/archive.meta.json"]), EXIT.OK, h.output());
      const code = await h.run(["run"], (ports) => ({
        // Margin 0 at start: a set minutes old holds no 24 h of oplog before the archive start.
        preOpen: (start, options) => preOpenCheck(rs.client, start, new Date(), { marginSeconds: 0, resumeAt: options?.resumeAt ?? null }),
        // A minute per batch on the bridge's clock; the collMod lands at minute 6.
        stream: (start) =>
          (async function* () {
            for await (const batch of ports.stream(start)) {
              minute += 1;
              if (minute === 6) {
                await db.command({ collMod: "widgets", changeStreamPreAndPostImages: { enabled: false } });
                collModAt = minute;
              }
              imagesPagedAt ??= h.alerts.some((alert) => alert.kind === "images-missing") ? minute : null;
              yield batch;
              if (imagesPagedAt !== null || minute >= 30) return;
            }
          })(),
      }));
      assert.equal(code, EXIT.OK, h.output());
      const kinds = h.alerts.map((alert) => alert.kind);
      // margin-low pages again only when its code changes (the archive-start
      // margin, then the stored resume point's), or after an hour.
      const marginCodes = h.alerts.filter((alert) => alert.kind === "margin-low").map((alert) => alert.code);
      assert.ok(marginCodes.length >= 1, `alerts: ${kinds.join(" ")}`);
      assert.equal(new Set(marginCodes).size, marginCodes.length, `no margin-low code repeats within the hour: ${marginCodes.join(" ")}`);
      assert.deepEqual(
        h.alerts.filter((alert) => alert.kind === "images-missing"),
        [{ kind: "images-missing", code: "images-missing", ns: `${db.databaseName}.widgets` }],
      );
      // The run that sees the gap starts at minute 10, within 5 minutes of the
      // collMod at 6; its page can land a batch after it starts.
      assert.ok(collModAt !== null && imagesPagedAt !== null && imagesPagedAt - collModAt <= 6, `collMod at ${collModAt}, paged by ${imagesPagedAt}`);
      assert.match(h.output(), /alert margin-low \(RESUME_MARGIN_LOW\); the stored resume point has \d+\.\d h of oplog before it/);
      assert.doesNotMatch(h.output(), /halted|HALTED/);
      // The insert committed: the stream kept applying.
      const control = await createCheckpointStore(pgliteSqlClient(h.pg)).loadControl();
      assert.ok(control?.resumeAt !== null && control?.resumeAt !== undefined, "a group committed");
    } finally {
      await h.pg.close();
    }
  },
  { timeout: 180_000 },
);
