import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { PGlite, type Transaction } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { Binary, BSON, Decimal128, Double, Int32, Long, ObjectId } from "bson";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// The bridge's own write path (data-model toPg, then the sync-bridge binder),
// as apps/customer-api's specs load fixtures, and the bridge's own checkpoint
// store and forward-pause and ownership schemas.
import { createBinder } from "../../../apps/sync-bridge/src/apply/bind.ts";
import { applyForwardPauseSchema, pauseForward } from "../../../apps/sync-bridge/src/apply/ownership.ts";
import { applyReverseSchema } from "../../../apps/sync-bridge/src/reverse/schema.ts";
import type { SqlClient, SqlParam, SqlQueryable } from "../../../apps/sync-bridge/src/sql/client.ts";
import { applySyncSchema, createCheckpointStore } from "../../../apps/sync-bridge/src/state/store.ts";
import { modelFor, toPg } from "../../data-model/src/index.ts";
import { ADMIN_SESSION_SNAPSHOT_QUERY, type AdminSessionSnapshotJson } from "../src/ddl/admin-session.ts";
import { parseDomains, resolveDomain } from "../src/ddl/domains.ts";
import { applyD1Draft } from "../src/route-b/apply-draft.ts";
import { validateContract } from "../src/validate-contract.ts";

// identity.admin_session_snapshot (ddl/draft/admin-session.sql; W1 S2,
// snapshot v2 since W1 S4a): what the admin-api Worker reads once per
// request. Every row is a Mongo document written the bridge's way; every
// value is synthetic.

const ROOT = resolve(import.meta.dirname, "..");
const ROLES = readFileSync(join(ROOT, "roles/roles.sql"), "utf8");
const domains = parseDomains(JSON.parse(readFileSync(join(ROOT, "ddl/domains.json"), "utf8")));

function target(collection: string) {
  const result = validateContract(JSON.parse(readFileSync(join(ROOT, `contracts/code/${collection}.json`), "utf8")));
  if (!result.ok) throw new Error(`${collection} contract invalid`);
  return { model: modelFor(result.contract), schema: resolveDomain(result.contract, domains) };
}

/** The bridge's SqlClient contract over PGlite (apps/sync-bridge/test/support/pglite.ts, without the writer lock). */
function bridgeClient(db: PGlite): SqlClient {
  const run = async (on: PGlite | Transaction, text: string, params?: readonly SqlParam[]) => {
    const result = await on.query<Record<string, unknown>>(text, params === undefined ? [] : [...params]);
    return { rows: result.rows, rowCount: Math.max(result.affectedRows ?? 0, result.rows.length) };
  };
  return {
    query: ((text: string, params?: readonly SqlParam[]) => run(db, text, params)) as SqlQueryable["query"],
    transaction: (fn) =>
      db.transaction((tx) => fn({ query: ((text: string, params?: readonly SqlParam[]) => run(tx, text, params)) as SqlQueryable["query"] })),
  };
}

let db: PGlite;
let sql: SqlClient;
let srcTs = 1n;

async function load(collection: string, ...documents: (Record<string, unknown> | Uint8Array)[]) {
  const into = target(collection);
  const binder = createBinder();
  for (const document of documents) {
    srcTs += 1n;
    const raw = document instanceof Uint8Array ? document : BSON.serialize(document);
    await binder.writeRows(sql, `gogocash.${collection}`, into, toPg(into.model, raw), srcTs);
  }
}

async function snapshot(adminId: string): Promise<AdminSessionSnapshotJson> {
  const { rows } = await db.query<{ snapshot: AdminSessionSnapshotJson }>(ADMIN_SESSION_SNAPSHOT_QUERY, [adminId]);
  return rows[0]!.snapshot;
}

/** One committed group whose cluster time is `secondsAgo` behind the JS clock. */
async function committedGroup(secondsAgo: number) {
  const ct = (BigInt(Math.floor(Date.now() / 1000) - secondsAgo) << 32n) | 1n;
  await db.query(
    `INSERT INTO sync.checkpoint_history (seq, group_max_cluster_time, resume_token, lsn_before)
     VALUES (nextval(pg_get_serial_sequence('sync.checkpoint_history', 'seq')), $1::bigint, '\\x00'::bytea, '0/0'::pg_lsn)`,
    [ct.toString()],
  );
}

/**
 * The bridge's caught-up heartbeat, stamped as the running bridge stamps it
 * (statement_timestamp(), apps/sync-bridge control-schema.sql) and moved
 * `secondsAgo` into the past. Truncated to the millisecond, so the snapshot's
 * arithmetic on it is exact.
 */
async function heartbeat(secondsAgo: number) {
  await db.query(
    `UPDATE sync.checkpoint
        SET caught_up_at = date_trunc('milliseconds', statement_timestamp()) - $1::integer * interval '1 second',
            caught_up_through = ((floor(extract(epoch FROM statement_timestamp()))::bigint - $1::integer) << 32) | 1
      WHERE id = 1`,
    [secondsAgo],
  );
}

/** caught_up_at in ms since the epoch. */
async function heartbeatMs(): Promise<number> {
  const { rows } = await db.query<{ ms: number }>(`SELECT floor(extract(epoch FROM caught_up_at) * 1000)::bigint AS ms FROM sync.checkpoint WHERE id = 1`);
  return Number(rows[0]!.ms);
}

async function initialisedBridge() {
  await createCheckpointStore(sql).init({ startAt: { t: 1_790_000_000, i: 1 }, t0: { t: 1_790_000_000, i: 1 } });
}

async function ownershipRow(ns: string, owner: "pg" | "mongo") {
  await db.query(
    `INSERT INTO sync.ownership (ns, field_group, owner, since_token, since_lsn) VALUES ($1, 'session', $2, $3, $4)`,
    [ns, owner, owner === "mongo" ? Uint8Array.from([1]) : null, owner === "mongo" ? "0/0" : null],
  );
}

// A raw BSON document from whole elements, so a name can repeat.
function element(name: string, value: unknown): Uint8Array {
  const doc = BSON.serialize({ [name]: value });
  return doc.subarray(4, doc.length - 1);
}
function rawDocument(...elements: Uint8Array[]): Uint8Array {
  const body = Buffer.concat(elements.map((part) => Buffer.from(part)));
  const length = Buffer.alloc(4);
  length.writeInt32LE(body.length + 5);
  return new Uint8Array(Buffer.concat([length, body, Buffer.from([0])]));
}

const A1 = "64f0c0ffee0000000000a001";
const AT = new Date("2026-09-21T13:33:20.000Z");
/** Mongoose's field order (_id, schema fields, timestamps, __v), which differs from the slot order: an order-only envelope. */
const MONGOOSE_ADMIN = {
  _id: new ObjectId(A1),
  email: "a1@example.test",
  password: "PW-MARKER-1",
  role: "viewer",
  username: "a1",
  session_version: new Int32(3),
  scope: { kind: "country", countryCodes: ["TH"] },
  createdAt: AT,
  updatedAt: AT,
  __v: new Int32(0),
};

beforeEach(async () => {
  db = new PGlite({ extensions: { pg_trgm } });
  await applyD1Draft(db);
  sql = bridgeClient(db);
  await applySyncSchema(sql);
});

afterEach(async () => {
  await db.close();
});

describe("identity.admin_session_snapshot: the admin row", () => {
  it("returns AuthAdminGuard's projection of a Mongoose-written admin, the scope text in stored order, and no password", async () => {
    await load("useradmins", MONGOOSE_ADMIN);
    const { rows } = await db.query<{ enveloped: boolean }>(`SELECT _extra_bson IS NOT NULL AS enveloped FROM identity.useradmins`);
    expect(rows[0]!.enveloped).toBe(true);
    const result = await snapshot(A1);
    expect(result.v).toBe(2);
    expect(Object.keys(result)).toEqual(["v", "admin", "bridge", "db_now_ms", "regions", "custom_roles"]);
    expect(result.admin).toEqual({
      id: A1,
      email: "a1@example.test",
      username: "a1",
      role: "viewer",
      session_version: "3",
      session_version_type: 16,
      session_version_neg_zero: null,
      scope_state: "value",
      scope_ejson: { kind: "country", countryCodes: ["TH"] },
      null_present: [],
      extra: null,
      extra_bytes: false,
    });
    expect(Object.keys(result.admin!.scope_ejson as object)).toEqual(["kind", "countryCodes"]);
    expect(JSON.stringify(result)).not.toContain("PW-MARKER");
  });

  it("keeps an explicit null apart from a missing field, for the five projected fields only", async () => {
    await load("useradmins", { _id: new ObjectId(A1), email: null, password: null, username: "u1" });
    const { admin } = await snapshot(A1);
    expect(admin).toMatchObject({ email: null, role: null, username: "u1", null_present: ["email"], scope_state: "missing" });
  });

  it("projects only the five fields from _extra_ejson, in stored order, and never another extra", async () => {
    await load("useradmins", {
      _id: new ObjectId(A1),
      password: { hash: "PW-MARKER-2" },
      role: new Int32(5),
      session_version: "3",
      totp: "TOTP-MARKER",
    });
    const result = await snapshot(A1);
    expect(result.admin!.extra).toEqual({ role: { $numberInt: "5" }, session_version: "3" });
    expect(Object.keys(result.admin!.extra!)).toEqual(["role", "session_version"]);
    // The bridge keeps the string's type tag while the value sits in the extras.
    expect(result.admin).toMatchObject({ role: null, session_version: null, session_version_type: 2, extra_bytes: false });
    expect(JSON.stringify(result)).not.toMatch(/MARKER/);
  });

  it("reports extras held as BSON bytes as a flag and returns none of their bytes", async () => {
    await load(
      "useradmins",
      rawDocument(element("_id", new ObjectId(A1)), element("password", "PW-MARKER-3"), element("password", "PW-MARKER-4"), element("role", "viewer")),
    );
    const result = await snapshot(A1);
    expect(result.admin).toMatchObject({ role: "viewer", extra: null, extra_bytes: true });
    expect(JSON.stringify(result)).not.toContain("PW-MARKER");
  });

  it("tags session_version with its BSON type, and keeps the exact text of Int32, Double -0, Int64 past 2^53 and Decimal128", async () => {
    const ids = ["64f0c0ffee0000000000a011", "64f0c0ffee0000000000a012", "64f0c0ffee0000000000a013", "64f0c0ffee0000000000a014"];
    await load(
      "useradmins",
      { _id: new ObjectId(ids[0]), session_version: new Int32(3) },
      { _id: new ObjectId(ids[1]), session_version: new Double(-0) },
      { _id: new ObjectId(ids[2]), session_version: Long.fromString("9007199254740993") },
      { _id: new ObjectId(ids[3]), session_version: Decimal128.fromString("1.50") },
    );
    const seen = [];
    for (const id of ids) {
      const { admin } = await snapshot(id);
      seen.push([admin!.session_version, admin!.session_version_type, admin!.session_version_neg_zero]);
    }
    expect(seen).toEqual([
      ["3", 16, null],
      ["0", 1, true],
      ["9007199254740993", 18, null],
      ["1.50", 19, null],
    ]);
  });

  it("answers admin null for an id with no row, and refuses an id that is not 24 lowercase hex digits", async () => {
    await load("useradmins", MONGOOSE_ADMIN);
    expect((await snapshot("64f0c0ffee0000000000a0ff")).admin).toBeNull();
    for (const bad of [A1.toUpperCase(), A1.slice(1), `${A1} `, "zzzzzzzzzzzzzzzzzzzzzzzz"]) {
      await expect(db.query(ADMIN_SESSION_SNAPSHOT_QUERY, [bad])).rejects.toMatchObject({ code: "22023" });
    }
    await expect(db.query(`SELECT "identity"."admin_session_snapshot"(NULL::text)`)).rejects.toMatchObject({ code: "22023" });
  });
});

describe("identity.admin_session_snapshot: the bridge's freshness (snapshot v2)", () => {
  it("reads state null before init, then STREAMING with no heartbeat age until the bridge writes its first heartbeat", async () => {
    expect((await snapshot(A1)).bridge).toEqual({ state: null, heartbeat_age_ms: null, withheld: [] });
    await initialisedBridge();
    const { bridge } = await snapshot(A1);
    expect(bridge).toEqual({ state: "STREAMING", heartbeat_age_ms: null, withheld: [] });
    expect(Object.keys(bridge)).toEqual(["state", "heartbeat_age_ms", "withheld"]);
  });

  it("ages the caught-up heartbeat on the database clock: db_now_ms less the age is the stamp, to the millisecond", async () => {
    await initialisedBridge();
    await heartbeat(2);
    const fresh = await snapshot(A1);
    expect(fresh.bridge.state).toBe("STREAMING");
    expect(fresh.bridge.heartbeat_age_ms).toBeGreaterThanOrEqual(2_000);
    expect(fresh.db_now_ms - fresh.bridge.heartbeat_age_ms!).toBe(await heartbeatMs());
    // A stamp ahead of the database clock (a clock stepped back, or a replica's) reads as a negative age.
    await heartbeat(-3_600);
    const ahead = await snapshot(A1);
    expect(ahead.bridge.heartbeat_age_ms).toBeLessThanOrEqual(-3_590_000);
    expect(ahead.db_now_ms - ahead.bridge.heartbeat_age_ms!).toBe(await heartbeatMs());
  });

  it("never reads sync.checkpoint_history: a group just committed is no heartbeat, an old group does not age a fresh one, and the table may be gone", async () => {
    await initialisedBridge();
    await committedGroup(0);
    expect((await snapshot(A1)).bridge.heartbeat_age_ms).toBeNull();
    // A quiet database: the last group a minute old, the heartbeat just now.
    await committedGroup(60);
    await heartbeat(0);
    const quiet = (await snapshot(A1)).bridge.heartbeat_age_ms;
    expect(quiet).toBeGreaterThanOrEqual(0);
    expect(quiet).toBeLessThan(5_000);
    await db.exec("DROP TABLE sync.checkpoint_history");
    expect((await snapshot(A1)).bridge).toMatchObject({ state: "STREAMING", withheld: [] });
  });

  it("reports the checkpoint's state as it stands: HALTED after a halt", async () => {
    await initialisedBridge();
    await heartbeat(0);
    await createCheckpointStore(sql).markHalted("test-halt");
    expect((await snapshot(A1)).bridge.state).toBe("HALTED");
  });

  it("fails as an SQL error, which the Worker answers with 503, when the checkpoint lacks the heartbeat column", async () => {
    await initialisedBridge();
    await db.exec("ALTER TABLE sync.checkpoint DROP COLUMN caught_up_at");
    await expect(db.query(ADMIN_SESSION_SNAPSHOT_QUERY, [A1])).rejects.toMatchObject({ code: "42703" });
  });

  it("returns db_now_ms from the database clock, inside the JS clock's bracket around the call, from a statement whose text names now()", async () => {
    expect(ADMIN_SESSION_SNAPSHOT_QUERY).toMatch(/\bnow\(\)/);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const before = Date.now();
      const { rows } = await db.query<{ snapshot: AdminSessionSnapshotJson; uncached: unknown }>(ADMIN_SESSION_SNAPSHOT_QUERY, [A1]);
      const after = Date.now();
      expect(Number.isInteger(rows[0]!.snapshot.db_now_ms)).toBe(true);
      expect(rows[0]!.snapshot.db_now_ms).toBeGreaterThanOrEqual(before);
      expect(rows[0]!.snapshot.db_now_ms).toBeLessThanOrEqual(after);
      expect(rows[0]!.uncached).toBeInstanceOf(Date);
    }
  });
});

describe("identity.admin_session_snapshot: the auth collections the mirror may not follow (gap 7)", () => {
  const withheld = async () => (await snapshot(A1)).bridge.withheld;

  it("looks each table up only when it exists: neither, sync.ownership alone, both, then sync.forward_pause alone", async () => {
    await initialisedBridge();
    expect(await withheld()).toEqual([]);
    await applyReverseSchema(sql);
    await ownershipRow("gogocash.admin_roles", "pg");
    expect(await withheld()).toEqual(["admin_roles"]);
    await applyForwardPauseSchema(sql);
    await pauseForward(sql, "gogocash.useradmins", ["session"]);
    expect(await withheld()).toEqual(["admin_roles", "useradmins"]);
    await db.exec("DROP TABLE sync.ownership");
    expect(await withheld()).toEqual(["useradmins"]);
  });

  it("names each auth collection with a forward pause, in any database, once, in byte order, and no other collection", async () => {
    await initialisedBridge();
    await applyForwardPauseSchema(sql);
    for (const ns of ["gogocash.users", "gogocash.useradmins_archive", "gogocash.useradmins.archive", "gogocash.admin_regions2", "gogocash.offers"]) {
      await pauseForward(sql, ns, ["session"]);
    }
    expect(await withheld()).toEqual([]);
    await pauseForward(sql, "gogocash.useradmins", ["session", "profile"]);
    await pauseForward(sql, "staging.admin_regions", ["session"]);
    await pauseForward(sql, "gogocash.admin_roles", ["session"]);
    expect(await withheld()).toEqual(["admin_regions", "admin_roles", "useradmins"]);
  });

  it("names each auth collection with an ownership row whatever its owner: a flip (pg) and a flip-back still catching up (mongo)", async () => {
    await initialisedBridge();
    await applyReverseSchema(sql);
    await ownershipRow("gogocash.offers", "pg");
    expect(await withheld()).toEqual([]);
    await ownershipRow("gogocash.useradmins", "mongo");
    await ownershipRow("gogocash.admin_regions", "pg");
    expect(await withheld()).toEqual(["admin_regions", "useradmins"]);
    // Both tables naming the same collection still name it once.
    await applyForwardPauseSchema(sql);
    await pauseForward(sql, "gogocash.useradmins", ["session"]);
    expect(await withheld()).toEqual(["admin_regions", "useradmins"]);
  });
});

describe("identity.admin_session_snapshot: admin regions and custom roles", () => {
  it("lists every admin region in Mongo's sort({ slug: 1 }) order, a missing slug first, with its codec cells", async () => {
    await load(
      "admin_regions",
      { _id: new ObjectId("64f0c0ffee0000000000c002"), slug: "sea", label: "Southeast Asia", countryCodes: ["TH", "SG"] },
      { _id: new ObjectId("64f0c0ffee0000000000c001"), slug: "anz", label: "ANZ", countryCodes: ["AU"] },
      { _id: new ObjectId("64f0c0ffee0000000000c003"), label: "No slug" },
    );
    const { regions } = await snapshot(A1);
    expect(regions.map((region) => region.id)).toEqual(["64f0c0ffee0000000000c003", "64f0c0ffee0000000000c001", "64f0c0ffee0000000000c002"]);
    expect(regions[2]).toEqual({
      id: "64f0c0ffee0000000000c002",
      slug: "sea",
      label: "Southeast Asia",
      country_codes_state: "value",
      country_codes_ejson: ["TH", "SG"],
      null_present: [],
      extra: null,
      extra_bytes: false,
    });
    expect(regions[0]).toMatchObject({ slug: null, country_codes_state: "missing", country_codes_ejson: null });
  });

  it("lists only the admin_roles rows whose system is not true, in _id order", async () => {
    await load(
      "admin_roles",
      { _id: new ObjectId("64f0c0ffee0000000000d002"), roleId: "super_admin", label: "SA", system: true, permissions: [] },
      { _id: new ObjectId("64f0c0ffee0000000000d003"), roleId: "custom_b", label: "B", permissions: ["x"] },
      { _id: new ObjectId("64f0c0ffee0000000000d001"), roleId: "custom_a", label: "A", system: false, permissions: ["banner:view"] },
    );
    const { custom_roles } = await snapshot(A1);
    expect(custom_roles.map((role) => [role.id, role.role_id, role.system])).toEqual([
      ["64f0c0ffee0000000000d001", "custom_a", false],
      ["64f0c0ffee0000000000d003", "custom_b", null],
    ]);
    expect(custom_roles[0]).toMatchObject({ permissions_state: "value", permissions_ejson: ["banner:view"], extra_bytes: false });
  });
});

describe("identity.admin_session__envelope_has_extras", () => {
  const hasExtras = async (bytes: Uint8Array) =>
    (await db.query<{ has: boolean }>(`SELECT "identity"."admin_session__envelope_has_extras"($1::bytea) AS has`, [bytes])).rows[0]!.has;

  it("is true for an envelope with x, false for o alone, and true for bytes that are not an envelope", async () => {
    expect(await hasExtras(BSON.serialize({ o: new Binary(Buffer.from([1, 0, 0, 0])) }))).toBe(false);
    expect(await hasExtras(BSON.serialize({ o: new Binary(Buffer.from([1, 0, 0, 0])), x: new Binary(BSON.serialize({ a: 1 })) }))).toBe(true);
    expect(await hasExtras(BSON.serialize({ o: "not binary" }))).toBe(true);
    expect(await hasExtras(Uint8Array.from([5, 0, 0, 0]))).toBe(true);
    expect(await hasExtras(Uint8Array.from([9, 0, 0, 0, 0]))).toBe(true);
  });
});

describe("identity.admin_session_snapshot: grants (roles/roles.sql)", () => {
  it("lets admin_rw execute the snapshot and read nothing else: no table, no sync schema, no codec column, no helper", async () => {
    // Every table the snapshot reads exists, so both guarded lookups run under admin_rw's call.
    await applyForwardPauseSchema(sql);
    await applyReverseSchema(sql);
    await db.exec(ROLES);
    await initialisedBridge();
    await heartbeat(0);
    await ownershipRow("gogocash.offers", "pg");
    await load("useradmins", MONGOOSE_ADMIN);
    await load("admin_regions", { _id: new ObjectId("64f0c0ffee0000000000c001"), slug: "anz", label: "ANZ", countryCodes: ["AU"] });
    const { rows } = await db.query<Record<string, boolean>>(
      `SELECT has_function_privilege('admin_rw', 'identity.admin_session_snapshot(text)', 'EXECUTE') AS admin_rw,
              has_function_privilege('customer_rw', 'identity.admin_session_snapshot(text)', 'EXECUTE') AS customer_rw,
              has_function_privilege('shadow_ro', 'identity.admin_session_snapshot(text)', 'EXECUTE') AS shadow_ro,
              has_function_privilege('bridge_rw', 'identity.admin_session_snapshot(text)', 'EXECUTE') AS bridge_rw,
              EXISTS (SELECT FROM pg_proc p, aclexplode(p.proacl) a
                       WHERE p.oid IN ('identity.admin_session_snapshot(text)'::regprocedure,
                                       'identity.admin_session__envelope_has_extras(bytea)'::regprocedure)
                         AND a.grantee = 0) AS public_execute`,
    );
    expect(rows[0]).toEqual({ admin_rw: true, customer_rw: false, shadow_ro: false, bridge_rw: false, public_execute: false });
    await db.exec("SET ROLE admin_rw");
    try {
      const { rows: called } = await db.query<{ snapshot: AdminSessionSnapshotJson }>(ADMIN_SESSION_SNAPSHOT_QUERY, [A1]);
      expect(called[0]!.snapshot.admin!.email).toBe("a1@example.test");
      expect(called[0]!.snapshot.bridge).toMatchObject({ state: "STREAMING", withheld: [] });
      expect(called[0]!.snapshot.bridge.heartbeat_age_ms).toBeGreaterThanOrEqual(0);
      for (const probe of [
        `SELECT email FROM identity.useradmins`,
        `SELECT password FROM identity.useradmins`,
        `SELECT "roleId" FROM identity.admin_roles`,
        `SELECT _extra_ejson FROM app_config.admin_regions`,
        `SELECT state FROM sync.checkpoint`,
        `SELECT caught_up_at FROM sync.checkpoint`,
        `SELECT ns FROM sync.forward_pause`,
        `SELECT ns FROM sync.ownership`,
        `SELECT "identity"."admin_session__envelope_has_extras"('\\x0500000000'::bytea)`,
      ]) {
        await expect(db.query(probe), probe).rejects.toMatchObject({ code: "42501" });
      }
    } finally {
      await db.exec("RESET ROLE");
    }
  });

  it("pins the definer: SECURITY DEFINER, search_path pg_catalog then pg_temp, STABLE, one bare text argument", async () => {
    const { rows } = await db.query<Record<string, unknown>>(
      `SELECT p.prosecdef, p.proconfig, p.provolatile, pg_get_function_identity_arguments(p.oid) AS args
         FROM pg_proc p WHERE p.oid = 'identity.admin_session_snapshot(text)'::regprocedure`,
    );
    expect(rows[0]).toEqual({ prosecdef: true, proconfig: ["search_path=pg_catalog, pg_temp"], provolatile: "s", args: "text" });
  });
});
