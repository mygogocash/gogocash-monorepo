import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { PGlite, type Transaction } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { Binary, BSON, Decimal128, Double, Int32, Long, ObjectId } from "mongodb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// The bridge's own write path (data-model toPg, then the sync-bridge binder)
// and its own checkpoint store, as apps/customer-api's specs load fixtures.
import { createBinder } from "../../../apps/sync-bridge/src/apply/bind.ts";
import type { SqlClient, SqlParam, SqlQueryable } from "../../../apps/sync-bridge/src/sql/client.ts";
import { applySyncSchema, createCheckpointStore } from "../../../apps/sync-bridge/src/state/store.ts";
import { modelFor, toPg } from "../../data-model/src/index.ts";
import { ADMIN_SESSION_SNAPSHOT_QUERY, type AdminSessionSnapshotJson } from "../src/ddl/admin-session.ts";
import { parseDomains, resolveDomain } from "../src/ddl/domains.ts";
import { applyD1Draft } from "../src/route-b/apply-draft.ts";
import { validateContract } from "../src/validate-contract.ts";

// identity.admin_session_snapshot (ddl/draft/admin-session.sql, W1 S2): what
// the admin-api Worker reads once per request. Every row is a Mongo document
// written the bridge's way; every value is synthetic.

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
    expect(result.v).toBe(1);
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

describe("identity.admin_session_snapshot: the bridge's freshness", () => {
  it("reads state null before init, lag null before the first group, then the last group's cluster time against the database clock", async () => {
    expect((await snapshot(A1)).bridge).toEqual({ state: null, lag_ms: null });
    const store = createCheckpointStore(sql);
    await store.init({ startAt: { t: 1_790_000_000, i: 1 }, t0: { t: 1_790_000_000, i: 1 } });
    expect((await snapshot(A1)).bridge).toEqual({ state: "STREAMING", lag_ms: null });
    await committedGroup(2);
    const fresh = (await snapshot(A1)).bridge;
    expect(fresh.state).toBe("STREAMING");
    expect(fresh.lag_ms).toBeGreaterThanOrEqual(2_000);
    expect(fresh.lag_ms).toBeLessThan(4_000);
    // The latest group by seq decides, even when its cluster time is older.
    await committedGroup(60);
    expect((await snapshot(A1)).bridge.lag_ms).toBeGreaterThanOrEqual(60_000);
    await store.markHalted("test-halt");
    expect((await snapshot(A1)).bridge.state).toBe("HALTED");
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
    await db.exec(ROLES);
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
      for (const probe of [
        `SELECT email FROM identity.useradmins`,
        `SELECT password FROM identity.useradmins`,
        `SELECT "roleId" FROM identity.admin_roles`,
        `SELECT _extra_ejson FROM app_config.admin_regions`,
        `SELECT state FROM sync.checkpoint`,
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
