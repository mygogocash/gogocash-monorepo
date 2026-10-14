import { BSON, BSONRegExp, Decimal128, Double, Int32, Long, ObjectId } from "mongodb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ADMIN_SESSION_SNAPSHOT_QUERY } from "../../../packages/db/src/ddl/admin-session.ts";
import { SEA_ADMIN_REGION } from "../../../packages/workers-kernel/src/index.ts";
import { BsonOpaque } from "../../../packages/workers-kernel/src/bson/decode.ts";
import type { SqlClient, SqlParam } from "../../../packages/workers-kernel/src/sql.ts";
import { readModelSessionSource } from "../src/admin/session-snapshot.ts";
import { adminDatabase, type AdminDatabase } from "./support/database.ts";

// The snapshot decoded as the Node driver hands AuthAdminGuard's findOne,
// AdminRoleService's lookup and AdminScopeService.listRegions their values,
// for documents written the bridge's way.

const A1 = "64f0c0ffee0000000000a001";
let database: AdminDatabase;
beforeEach(async () => {
  database = await adminDatabase();
});
afterEach(async () => {
  await database.close();
});

const load = () => readModelSessionSource(database.sql).load(A1);

function element(name: string, value: unknown): Buffer {
  const doc = BSON.serialize({ [name]: value });
  return Buffer.from(doc.subarray(4, doc.length - 1));
}
function rawDocument(...elements: Buffer[]): Uint8Array {
  const body = Buffer.concat(elements);
  const length = Buffer.alloc(4);
  length.writeInt32LE(body.length + 5);
  return new Uint8Array(Buffer.concat([length, body, Buffer.from([0])]));
}

describe("the admin row (AuthAdminGuard's projection)", () => {
  it("rebuilds a Mongoose-written row: the five fields, the scope's key order, nothing else", async () => {
    await database.load("useradmins", {
      _id: new ObjectId(A1),
      email: "a1@example.test",
      password: "never",
      role: "viewer",
      username: "a1",
      session_version: new Int32(3),
      scope: { kind: "country", countryCodes: ["TH"] },
      createdAt: new Date(0),
    });
    const { admin } = await load();
    expect(admin).toEqual({ _id: A1, email: "a1@example.test", username: "a1", role: "viewer", session_version: 3, scope: { kind: "country", countryCodes: ["TH"] } });
    expect(Object.keys(admin!.scope as object)).toEqual(["kind", "countryCodes"]);
  });

  it("keeps an explicit null apart from a missing field, and takes a value held in the extras", async () => {
    await database.load("useradmins", { _id: new ObjectId(A1), email: null, role: new Int32(5), session_version: "3", scope: null });
    const { admin } = await load();
    expect(admin).toStrictEqual({ _id: A1, email: null, username: undefined, role: 5, session_version: "3", scope: null });
  });

  it("rebuilds session_version from its BSON type: Double -0, an Int64 past 2^53 as a Long, a Decimal128 as an opaque value", async () => {
    await database.load("useradmins", { _id: new ObjectId(A1), session_version: new Double(-0) });
    expect(Object.is((await load()).admin!.session_version, -0)).toBe(true);
    await database.clear("identity.useradmins");
    await database.load("useradmins", { _id: new ObjectId(A1), session_version: Long.fromString("9007199254740993") });
    const long = (await load()).admin!.session_version;
    expect(long).toBeInstanceOf(BsonOpaque);
    expect(String(long)).toBe("9007199254740993");
    await database.clear("identity.useradmins");
    await database.load("useradmins", { _id: new ObjectId(A1), session_version: Decimal128.fromString("3") });
    expect((await load()).admin!.session_version).toBeInstanceOf(BsonOpaque);
  });

  it("answers null for no row", async () => {
    expect((await load()).admin).toBeNull();
  });

  it("refuses a row whose extras sit in the bytes envelope, and a value the driver refuses: both are the guard's 503", async () => {
    await database.load("useradmins", rawDocument(element("_id", new ObjectId(A1)), element("role", "viewer"), element("role", "superadmin")));
    await expect(load()).rejects.toThrow();
    await database.clear("identity.useradmins");
    await database.load("useradmins", { _id: new ObjectId(A1), scope: { kind: new BSONRegExp("x(", "") } });
    await expect(load()).rejects.toThrow();
  });
});

describe("custom roles (admin_roles.findOne({ roleId, system: false }))", () => {
  it("matches the id exactly, or inside an array, and only with system false", async () => {
    await database.load(
      "admin_roles",
      { _id: new ObjectId("64f0c0ffee0000000000d001"), roleId: "a", system: true, permissions: ["x"] },
      { _id: new ObjectId("64f0c0ffee0000000000d002"), roleId: "b", permissions: ["y"] },
      { _id: new ObjectId("64f0c0ffee0000000000d003"), roleId: ["c", "d"], system: false, permissions: ["banner:view"] },
      { _id: new ObjectId("64f0c0ffee0000000000d004"), roleId: "e", system: false },
    );
    const session = await load();
    expect(session.customRole("a")).toBeNull();
    expect(session.customRole("b")).toBeNull();
    expect(session.customRole("d")).toEqual({ system: false, permissions: ["banner:view"] });
    expect(session.customRole("e")).toEqual({ system: false, permissions: undefined });
    expect(session.customRole("C")).toBeNull();
  });

  it("fails the lookup when a row it would scan cannot be decoded", async () => {
    await database.load("admin_roles", rawDocument(element("_id", new ObjectId("64f0c0ffee0000000000d001")), element("roleId", "a"), element("roleId", "b")));
    const session = await load();
    expect(() => session.customRole("b")).toThrow();
  });
});

describe("the bridge's freshness and the Worker clock around the read (snapshot v2)", () => {
  it("reads the heartbeat's age, the withheld auth collections and the database clock, between two clock reads around the one query", async () => {
    await database.bridgeGroup(2);
    await database.withhold("gogocash.useradmins", "pause");
    const events: string[] = [];
    const sql: SqlClient = {
      query<Row extends Record<string, unknown>>(text: string, params?: readonly SqlParam[]) {
        events.push(text === ADMIN_SESSION_SNAPSHOT_QUERY ? "snapshot" : text);
        return database.sql.query<Row>(text, params);
      },
    };
    const readings = [1_000, 2_000];
    const clock = () => {
      events.push("clock");
      return readings.shift()!;
    };
    const { bridge } = await readModelSessionSource(sql, clock).load(A1);
    expect(events).toEqual(["clock", "snapshot", "clock"]);
    expect(bridge).toMatchObject({ state: "STREAMING", withheld: ["useradmins"], sentAtMs: 1_000, receivedAtMs: 2_000 });
    expect(bridge!.heartbeatAgeMs).toBeGreaterThanOrEqual(2_000);
    expect(bridge!.heartbeatAgeMs).toBeLessThan(60_000);
    expect(Number.isInteger(bridge!.dbNowMs)).toBe(true);
  });

  it("reads the Worker clock with Date.now by default, so the database clock falls between its two reads", async () => {
    const before = Date.now();
    const { bridge } = await load();
    const after = Date.now();
    expect(bridge).toMatchObject({ state: "STREAMING", heartbeatAgeMs: null, withheld: [] });
    expect([before <= bridge!.sentAtMs, bridge!.sentAtMs <= bridge!.dbNowMs, bridge!.dbNowMs <= bridge!.receivedAtMs, bridge!.receivedAtMs <= after]).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });

  it("refuses a snapshot of any other version, v1's lag included, and an answer without a row: both are the guard's 503", async () => {
    const answering = (rows: readonly Record<string, unknown>[]): SqlClient => ({
      query: <Row extends Record<string, unknown>>() => Promise.resolve({ rows: rows as Row[] }),
    });
    const v1 = { v: 1, admin: null, bridge: { state: "STREAMING", lag_ms: 0 }, regions: [], custom_roles: [] };
    for (const v of [1, 3, "2", null]) {
      await expect(readModelSessionSource(answering([{ snapshot: { ...v1, v } }])).load(A1), String(v)).rejects.toThrow("admin session snapshot");
    }
    await expect(readModelSessionSource(answering([])).load(A1)).rejects.toThrow("admin session snapshot");
  });
});

describe("admin regions (AdminScopeService.listRegions)", () => {
  it("answers the compiled region while admin_regions is empty, else every row as Nest maps it", async () => {
    expect((await load()).regions()).toEqual([SEA_ADMIN_REGION]);
    await database.load("admin_regions", { _id: new ObjectId("64f0c0ffee0000000000c001"), slug: "anz", label: "ANZ", countryCodes: ["AU"] });
    expect((await load()).regions()).toEqual([{ slug: "anz", label: "ANZ", countryCodes: ["AU"] }]);
  });

  it("throws, as Nest's spread does, for a row whose countryCodes is not iterable", async () => {
    await database.load("admin_regions", { _id: new ObjectId("64f0c0ffee0000000000c001"), slug: "anz", label: "ANZ" });
    const session = await load();
    expect(() => session.regions()).toThrow(TypeError);
  });
});
