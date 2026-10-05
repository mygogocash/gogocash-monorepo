/**
 * The G6 bridge_cdc role against everything the bridge reads (#3020, #3015),
 * on an auth-enabled throwaway replica set.
 *
 * scripts/migration/lib/g6-roles.mjs generates bridge_cdc. This file applies
 * the whole plan to a mongod with access control on, creates a user holding
 * bridge_cdc, and runs the bridge's own read paths as that user: the pre-open
 * check with the contracted-collection assertion (src/capture/preopen.ts),
 * the change stream with the exact §7 options and
 * $changeStreamSplitLargeEvent (src/capture/stream.ts), the snapshot read
 * that proves a rebuilt post-image (src/capture/image-read.ts), the 5-minute
 * checks' window and image-option reads (src/capture/preopen.ts,
 * src/ops/checks.ts) and the listCollections scan of export-evidence
 * (src/evidence/collect.ts). The
 * driver's command monitor records every command those paths send, so the
 * table it prints follows the code rather than a copy of it. The table is
 * value-free: step, command, database class, and PASS or the server's code.
 *
 * The plan as generated misses actions the bridge needs. The proposed delta
 * for #3015 is documented in the README ("bridge_cdc privileges") and read
 * from there, not applied to g6-roles.mjs: the plan alone must fail exactly
 * the commands the delta's actions name, with code 13, and the plan plus the
 * delta must pass every command, while the role still writes nothing. So a
 * grant added to g6-roles.mjs, or a new bridge command the role lacks, fails
 * here until the README delta matches.
 *
 * Needs SYNC_BRIDGE_TEST_MONGOD (started here with --auth) or
 * SYNC_BRIDGE_TEST_AUTH_MONGO_URI; skipped without either, and failed with
 * SYNC_BRIDGE_REQUIRE_MONGO=1. Synthetic data only.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test, type TestContext } from "node:test";

import { Binary, BSON, MongoServerError, type Db, type Document, type MongoClient } from "mongodb";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { buildRolePlan, roleCommands, writerMapFromContracts } from "../../../../scripts/migration/lib/g6-roles.mjs";
import { decodeEvent, type DecodedEvent } from "../../src/capture/decode.ts";
import { createSnapshotImageReader } from "../../src/capture/image-read.ts";
import { namespacesWithoutImages, preOpenCheck, windowCheck, type PreOpenResult, type WindowResult } from "../../src/capture/preopen.ts";
import { openChangeStream } from "../../src/capture/stream.ts";
import { countNamespacesWithoutImages } from "../../src/evidence/collect.ts";
import { AUTH_URI, MONGOD, openAuthRs0, operationTimeOf, type AuthRs0 } from "./replica-set.ts";

const REQUIRED = process.env.SYNC_BRIDGE_REQUIRE_MONGO === "1";
/**
 * buildRolePlan, typed: g6-roles.mjs is plain JS, and tsc infers its options
 * from the `= {}` default, which names no database.
 */
const rolePlan = buildRolePlan as (
  writerMap: unknown,
  options: { readonly database: string },
) => { readonly roles: readonly { readonly role: string; readonly privileges: readonly Document[] }[] };
const ROLE = "bridge_cdc";
const MiB = 1024 * 1024;
/** Unauthorized. */
const UNAUTHORIZED = 13;

interface Fixture {
  readonly rs: AuthRs0;
  readonly database: string;
  /** bridge_cdc's privileges as the generated plan holds them. */
  readonly planPrivileges: readonly Document[];
  /** The stream's archive start: before every synthetic write it must carry. */
  readonly begin: OplogTs;
}

interface ImagedDoc {
  _id: string;
  n?: number;
  blob?: Binary;
}

/**
 * Starts the server, applies the whole G6 plan with the generator's own
 * commands (what its mongosh script sends), and writes one of each event the
 * bridge reads, after `begin`.
 */
async function setUp(): Promise<Fixture> {
  const rs = await openAuthRs0();
  try {
    const database = rs.databaseName("cdc");
    const plan = rolePlan(writerMapFromContracts(), { database });
    for (const command of roleCommands(plan)) await rs.admin.db("admin").command(command);
    const cdc = plan.roles.find((role) => role.role === ROLE);
    assert.ok(cdc, "the G6 plan defines bridge_cdc");

    // Throwaway set only: a numeric image expiry, so the pre-open check of
    // an archive start can pass.
    await rs.admin
      .db("admin")
      .command({ setClusterParameter: { changeStreamOptions: { preAndPostImages: { expireAfterSeconds: 3600 } } } });
    const db = rs.admin.db(database);
    await db.createCollection("imaged", { changeStreamPreAndPostImages: { enabled: true } });
    await db.createCollection("plain");
    const begin = operationTimeOf(await db.command({ insert: "_markers", documents: [{ _id: "begin" }] }));

    // An expanded event (showExpandedEvents).
    await db.createCollection("created_later");
    const imaged = db.collection<ImagedDoc>("imaged");
    const plain = db.collection<ImagedDoc>("plain");
    // A post-image computed from the stored pre-image.
    await imaged.insertOne({ _id: "img", n: 1 });
    await imaged.updateOne({ _id: "img" }, { $set: { n: 2 } });
    // No post-image: the bridge rebuilds it and proves it with the snapshot read.
    await plain.insertOne({ _id: "plain", n: 1 });
    await plain.updateOne({ _id: "plain" }, { $set: { n: 2 } });
    // updatedFields plus the post-image exceed 16 MiB: the split stage cuts it.
    await imaged.insertOne({ _id: "big", blob: new Binary(Buffer.alloc(9 * MiB, 0x61)) });
    await imaged.updateOne({ _id: "big" }, { $set: { blob: new Binary(Buffer.alloc(9 * MiB, 0x62)) } });
    await db.command({ insert: "_markers", documents: [{ _id: "end" }] });

    return { rs, database, planPrivileges: cdc.privileges, begin };
  } catch (error) {
    await rs.close();
    throw error;
  }
}

let shared: Promise<Fixture> | null = null;
const fixture = (): Promise<Fixture> => (shared ??= setUp());

// Registered at load, so it runs once after the whole file.
if (MONGOD || AUTH_URI) {
  after(async () => {
    if (shared !== null) await shared.then((f) => f.rs.close(), () => undefined);
  });
}

/** Registers an auth-enabled rs0 test, skipped without a target unless one is required. */
function authTest(name: string, body: (f: Fixture, t: TestContext) => Promise<void>): void {
  if (MONGOD || AUTH_URI) {
    test(name, { timeout: 180_000 }, async (t) => body(await fixture(), t));
  } else if (REQUIRED) {
    test(name, () => {
      assert.fail("SYNC_BRIDGE_REQUIRE_MONGO=1 but neither SYNC_BRIDGE_TEST_MONGOD nor SYNC_BRIDGE_TEST_AUTH_MONGO_URI is set.");
    });
  } else {
    test(name, { skip: "neither SYNC_BRIDGE_TEST_MONGOD nor SYNC_BRIDGE_TEST_AUTH_MONGO_URI is set" }, () => {});
  }
}

type Step = "pre-open" | "stream" | "image-read" | "checks" | "export-evidence";
type DatabaseClass = "admin" | "local" | "app" | "other";

/** One command a bridge step sent, and its outcome: null for PASS, else the server's code. */
interface Row {
  readonly step: Step;
  readonly command: string;
  readonly database: DatabaseClass;
  readonly code: number | null;
}

const codeOf = (error: unknown): number =>
  error instanceof MongoServerError && typeof error.code === "number" ? error.code : -1;

const keyOf = (row: Pick<Row, "command" | "database">): string => `${row.command} ${row.database}`;

/**
 * Records, per step, the name, database class and outcome of every command
 * `client` sends. Nothing else of the event is kept: a command body or a
 * reply can carry values.
 */
function recorder(client: MongoClient, database: string) {
  const rows: Row[] = [];
  const started = new Map<number, Omit<Row, "code">>();
  let step: Step | null = null;
  const classOf = (name: string): DatabaseClass =>
    name === database ? "app" : name === "admin" || name === "local" ? name : "other";
  const finish = (requestId: number, code: number | null) => {
    const row = started.get(requestId);
    if (row === undefined) return;
    started.delete(requestId);
    rows.push({ ...row, code });
  };
  client.on("commandStarted", (event) => {
    if (step !== null) started.set(event.requestId, { step, command: event.commandName, database: classOf(event.databaseName) });
  });
  client.on("commandSucceeded", (event) => finish(event.requestId, null));
  client.on("commandFailed", (event) => finish(event.requestId, codeOf(event.failure)));
  return {
    rows,
    async run<T>(name: Step, fn: () => Promise<T>): Promise<T> {
      step = name;
      try {
        return await fn();
      } finally {
        step = null;
      }
    },
  };
}

type Attempt<T> = { readonly value: T } | { readonly code: number };

async function attempt<T>(fn: () => Promise<T>): Promise<Attempt<T>> {
  try {
    return { value: await fn() };
  } catch (error) {
    return { code: codeOf(error) };
  }
}

const isEndMarker = (event: DecodedEvent, database: string): boolean =>
  event.ns === `${database}._markers` &&
  event.documentKey !== null &&
  Buffer.from(event.documentKey).equals(BSON.serialize({ _id: "end" }));

/** Reads `db`'s stream from `begin` through the end marker, as the bridge opens it. */
async function readStream(db: Db, begin: OplogTs): Promise<DecodedEvent[]> {
  const events: DecodedEvent[] = [];
  const deadline = Date.now() + 60_000;
  for await (const batch of openChangeStream(db, { kind: "archive", startAt: begin }, { batchSize: 4, maxAwaitTimeMS: 200 })) {
    events.push(...batch.events.map((raw) => decodeEvent(raw)));
    if (events.some((event) => isEndMarker(event, db.databaseName))) return events;
    assert.ok(Date.now() < deadline, "the end marker did not arrive in time");
  }
  assert.fail("the stream ended before the end marker");
}

interface Reads {
  readonly rows: readonly Row[];
  readonly preOpen: PreOpenResult;
  readonly events: Attempt<DecodedEvent[]>;
  /** The snapshot read of the rebuilt document equals the source's bytes. */
  readonly imageMatches: Attempt<boolean>;
  /** The 5-minute window check at the archive start, with the check's server-side limit. */
  readonly window: WindowResult;
  /** The 5-minute image-option check, with the check's server-side limit. */
  readonly imagesMissing: Attempt<string[]>;
  readonly withoutImages: Attempt<number>;
}

/** The 5-minute checks' read timeout, sent as maxTimeMS (src/ops/checks.ts). */
const CHECK_MAX_TIME_MS = 30_000;

/** Runs the bridge's read paths as `client`, recording every command they send. */
async function bridgeReads(f: Fixture, client: MongoClient): Promise<Reads> {
  const record = recorder(client, f.database);
  const db = client.db(f.database);
  // The startup assertion lists the database's collections once the windows pass.
  const contracted = { database: f.database, collections: ["imaged", "plain"] };
  const preOpen = await record.run("pre-open", () =>
    preOpenCheck(client, { kind: "archive", startAt: f.begin }, new Date(), { marginSeconds: 0, contracted }),
  );
  const events = await record.run("stream", () => attempt(() => readStream(db, f.begin)));
  const imageMatches = await record.run("image-read", () =>
    attempt(async () => {
      assert.ok("value" in events, "the image read needs the stream's update event");
      const update = events.value.find((event) => event.operationType === "update" && event.ns === `${f.database}.plain`);
      assert.ok(update?.ns && update.documentKey && update.clusterTime, "the stream carried the update without a post-image");
      const read = await createSnapshotImageReader(db).read(update.ns, update.documentKey, update.clusterTime);
      const [stored] = (await f.rs.admin
        .db(f.database)
        .collection("plain")
        .find({ _id: "plain" as never }, { raw: true })
        .toArray()) as unknown as Buffer[];
      return read !== null && stored !== undefined && Buffer.from(read).equals(stored);
    }),
  );
  const window = await record.run("checks", () => windowCheck(client, f.begin, new Date(), { maxTimeMS: CHECK_MAX_TIME_MS }));
  const imagesMissing = await record.run("checks", () =>
    attempt(() => namespacesWithoutImages(client, f.database, { maxTimeMS: CHECK_MAX_TIME_MS })),
  );
  const withoutImages = await record.run("export-evidence", () => attempt(() => countNamespacesWithoutImages(db)));
  return { rows: record.rows, preOpen, events, imageMatches, window, imagesMissing, withoutImages };
}

/** The value-free table: one line per distinct (step, command, database, outcome). */
function table(t: TestContext, label: string, rows: readonly Row[]): void {
  const lines = new Map<string, number>();
  for (const row of rows) {
    const line = `${label} | ${row.step} | ${row.command} | ${row.database} | ${row.code === null ? "PASS" : `FAIL ${row.code}`}`;
    lines.set(line, (lines.get(line) ?? 0) + 1);
  }
  for (const [line, count] of lines) t.diagnostic(count > 1 ? `${line} (x${count})` : line);
}

/** Access control is on: the role writes nothing, changes no setting and reads no other database. */
async function assertFenced(client: MongoClient, database: string): Promise<void> {
  const refused = (error: unknown) => codeOf(error) === UNAUTHORIZED;
  await assert.rejects(client.db(database).command({ insert: "_markers", documents: [{ _id: "write" }] }), refused);
  await assert.rejects(
    client.db("admin").command({ setClusterParameter: { changeStreamOptions: { preAndPostImages: { expireAfterSeconds: 60 } } } }),
    refused,
  );
  await assert.rejects(client.db("sb_cdc_other").command({ find: "c", filter: {} }), refused);
}

/** A privilege as updateRole takes it. */
interface Privilege {
  readonly resource: { readonly cluster: true } | { readonly db: string; readonly collection: string };
  readonly actions: readonly string[];
}

const APP_DATABASE = "<app database>";

/**
 * The proposed bridge_cdc delta: the first json block of the README's
 * "bridge_cdc privileges" section, `{ role, add }`. A database resource names
 * APP_DATABASE, replaced by `database`.
 */
function readmeDelta(database: string): Privilege[] {
  const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
  const heading = "\n### bridge_cdc privileges\n";
  const at = readme.indexOf(heading);
  assert.notEqual(at, -1, "the README has a bridge_cdc privileges section");
  const rest = readme.slice(at + heading.length);
  const next = rest.search(/^##+ /m);
  const section = next === -1 ? rest : rest.slice(0, next);
  const block = /```json\n([\s\S]*?)\n```/.exec(section)?.[1];
  assert.ok(block !== undefined, "the bridge_cdc privileges section holds a json block");
  const delta = JSON.parse(block) as { role?: unknown; add?: unknown };
  assert.deepEqual(Object.keys(delta).sort(), ["add", "role"]);
  assert.equal(delta.role, ROLE);
  assert.ok(Array.isArray(delta.add), "add is an array of privileges");
  return delta.add.map((privilege: Privilege, index: number) => {
    const where = `README delta privilege ${index + 1}`;
    assert.deepEqual(Object.keys(privilege).sort(), ["actions", "resource"], where);
    assert.ok(
      Array.isArray(privilege.actions) &&
        privilege.actions.length > 0 &&
        privilege.actions.every((action) => typeof action === "string" && /^[a-zA-Z]+$/.test(action)),
      `${where}: actions are action names`,
    );
    if ("cluster" in privilege.resource) {
      assert.deepEqual(privilege.resource, { cluster: true }, where);
      return privilege;
    }
    assert.deepEqual(privilege.resource, { db: APP_DATABASE, collection: "" }, `${where}: a database resource is the app database`);
    return { resource: { db: database, collection: "" }, actions: privilege.actions };
  });
}

/**
 * The commands the delta unlocks, as "<command> <database class>". Each
 * action the delta adds is the command of the same name (getClusterParameter,
 * listCollections), sent to admin for a cluster action and to the app
 * database for a database action.
 */
const unlockedBy = (delta: readonly Privilege[]): string[] =>
  delta.flatMap((privilege) => privilege.actions.map((action) => `${action} ${"cluster" in privilege.resource ? "admin" : "app"}`)).sort();

/** The stream carried each kind of event the bridge reads, as the bridge opened it. */
function assertStreamCarried(events: Attempt<DecodedEvent[]>, database: string): void {
  assert.ok("value" in events, `the stream failed with code ${"code" in events ? events.code : "?"}`);
  const update = (coll: string) =>
    events.value.find((event) => event.operationType === "update" && event.ns === `${database}.${coll}` && event.split === null);
  assert.ok(update("imaged")?.fullDocument, "an update with images carries its post-image");
  assert.ok(update("plain") && update("plain")!.fullDocument === null, "an update without images carries none");
  assert.ok(
    events.value.some((event) => event.operationType === "create" && event.ns === `${database}.created_later`),
    "the expanded create event arrived",
  );
  assert.ok(events.value.filter((event) => event.split !== null).length >= 2, "the event over 16 MiB arrived split");
}

test("the README documents the bridge_cdc delta in the shape this file applies", () => {
  const delta = readmeDelta("sb_cdc_shape");
  assert.ok(delta.length > 0, "an empty delta means g6-roles.mjs grants it all: remove the block and the plan+delta test");
  assert.deepEqual(unlockedBy(delta), ["getClusterParameter admin", "listCollections app"]);
});

authTest("the generated bridge_cdc role fails exactly the commands the README delta adds", async (f, t) => {
  const client = await f.rs.connectAsRole(ROLE, { monitorCommands: true });
  const reads = await bridgeReads(f, client);
  table(t, "g6 plan", reads.rows);
  const failed = reads.rows.filter((row) => row.code !== null);
  const expected = unlockedBy(readmeDelta(f.database));
  const missing = failed.filter((row) => !expected.includes(keyOf(row)));
  const covered = expected.filter((key) => !failed.some((row) => keyOf(row) === key));
  assert.deepEqual(
    [...new Set(failed.map(keyOf))].sort(),
    expected,
    [
      missing.length > 0 && `bridge_cdc lacks, and the README delta does not name: ${missing.map((row) => `${row.step} ${keyOf(row)} (code ${row.code})`).join(", ")}`,
      covered.length > 0 && `the G6 plan now covers ${covered.join(", ")}: remove it from the README delta`,
    ]
      .filter(Boolean)
      .join("; "),
  );
  for (const row of failed) assert.equal(row.code, UNAUTHORIZED, `${row.step} ${keyOf(row)} is refused as Unauthorized`);

  // What each gap costs the bridge.
  if (expected.includes("getClusterParameter admin")) {
    assert.deepEqual(reads.preOpen, { ok: false, code: "PREIMAGE_CONFIG_UNREADABLE", reseed: false }, "the bridge cannot start");
  }
  if (expected.includes("getClusterParameter admin")) {
    assert.deepEqual(reads.window, { ok: false, code: "PREIMAGE_CONFIG_UNREADABLE", reseed: false }, "the window check cannot read the expiry");
  }
  if (expected.includes("listCollections app")) {
    assert.deepEqual(reads.withoutImages, { code: UNAUTHORIZED }, "export-evidence cannot count namespaces without images");
    assert.deepEqual(reads.imagesMissing, { code: UNAUTHORIZED }, "the image-option check cannot list the collections");
  }
  assertStreamCarried(reads.events, f.database);
  assert.deepEqual(reads.imageMatches, { value: true });
  await assertFenced(client, f.database);
});

authTest("the generated bridge_cdc role plus the README delta covers every bridge read", async (f, t) => {
  await f.rs.admin
    .db("admin")
    .command({ updateRole: ROLE, privileges: [...f.planPrivileges, ...readmeDelta(f.database)], roles: [] });
  const client = await f.rs.connectAsRole(ROLE, { monitorCommands: true });
  const reads = await bridgeReads(f, client);
  table(t, "g6 plan + delta", reads.rows);
  const failed = reads.rows.filter((row) => row.code !== null);
  assert.deepEqual(failed.map((row) => `${row.step} ${keyOf(row)} (code ${row.code})`), [], "every command passes");

  // Each path ran to its end, so the table holds every command it sends.
  const seen = new Set(reads.rows.map((row) => `${row.step} ${keyOf(row)}`));
  for (const command of [
    "pre-open hello admin",
    "pre-open buildInfo admin",
    "pre-open getClusterParameter admin",
    "pre-open find local",
    "pre-open listCollections app",
    "stream aggregate app",
    "stream getMore app",
    "stream killCursors app",
    "image-read find app",
    "checks getClusterParameter admin",
    "checks find local",
    "checks listCollections app",
    "export-evidence listCollections app",
  ]) {
    assert.ok(seen.has(command), `the bridge sent ${command}`);
  }
  assert.deepEqual(reads.preOpen, { ok: true });
  assertStreamCarried(reads.events, f.database);
  assert.deepEqual(reads.imageMatches, { value: true });
  // A set minutes old is under the 24 h margin, but inside both windows.
  assert.ok(reads.window.ok, `the window check passed: ${JSON.stringify(reads.window)}`);
  assert.deepEqual(reads.imagesMissing, { value: await namespacesWithoutImages(f.rs.admin, f.database) });
  assert.deepEqual(reads.withoutImages, { value: await countNamespacesWithoutImages(f.rs.admin.db(f.database)) });
  // The delta reads only: setClusterParameter, writes and other databases stay refused.
  await assertFenced(client, f.database);
});
