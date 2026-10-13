import jwt from "jsonwebtoken";
import { BSON, Int32, ObjectId } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ADMIN_SESSION_SNAPSHOT_QUERY } from "../../../packages/db/src/ddl/admin-session.ts";
import { SEA_ADMIN_REGION } from "../../../packages/workers-kernel/src/index.ts";
import { adminRoute, type AdminHandler } from "../src/admin/pipeline.ts";
import { createAdminApp } from "../src/app.ts";
import type { AdminBindings } from "../src/env.ts";
import { adminDatabase, type AdminDatabase } from "./support/database.ts";

// The admin request pipeline in Nest's order (src/admin/pipeline.ts):
// nothing is read before a valid token, the session is one statement, the
// freshness gate sits after AuthAdminGuard's row checks and before
// assertOperationAllowed and RolesGuard, and a handler gets request.user and
// AdminScopeService's access over the same snapshot.

const SECRET = "test-admin-secret-do-not-use";
const NOW_S = 1_790_000_000;
const A1 = "64f0c0ffee0000000000a001";
const UNAVAILABLE = { statusCode: 503, message: "Admin session verification is temporarily unavailable.", path: "/admin/home-layout" };

function bearer(claims: Record<string, unknown> = {}, secret = SECRET): RequestInit {
  const payload = { sub: A1, typ: "admin_access", session_channel: "web", role: "viewer", session_version: 0, ...claims, iat: NOW_S - 60, exp: NOW_S + 840 };
  return { headers: { authorization: `Bearer ${jwt.sign(payload, secret)}` } };
}

let database: AdminDatabase;
beforeEach(async () => {
  database = await adminDatabase();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await database.close();
});

const echo: AdminHandler = async ({ user, access, body }) => ({ user, access: access(), body: body === undefined ? "undefined" : body });

async function call(init: RequestInit, options: { env?: Partial<AdminBindings>; handler?: AdminHandler; op?: string; path?: string } = {}) {
  const op = options.op ?? "GET /admin/home-layout";
  const app = createAdminApp({ now: () => new Date(NOW_S * 1000), routes: [adminRoute(op, options.handler ?? echo)] });
  const response = await app.request(options.path ?? "/admin/home-layout", init, { JWT_ADMIN_SECRET: SECRET, sql: database.sql, clientIp: "203.0.113.7", ...options.env });
  const text = await response.text();
  const body = (text === "" ? null : JSON.parse(text)) as Record<string, unknown> | null;
  if (body !== null) delete body.timestamp;
  return { status: response.status, body };
}

async function loadAdmin(fields: Record<string, unknown> = {}) {
  await database.load("useradmins", { _id: new ObjectId(A1), email: "a1@example.test", password: "x", role: "viewer", username: "a1", session_version: new Int32(0), ...fields });
}

describe("what the pipeline reads, and when", () => {
  it("reads nothing before a valid token: no header, a bad signature, an expired token, maintenance on a read", async () => {
    await loadAdmin();
    await database.bridgeGroup();
    for (const [init, env] of [
      [{}, {}],
      [bearer({}, "another-secret"), {}],
      [{ headers: { authorization: `Bearer ${jwt.sign({ sub: A1, typ: "admin_access", session_channel: "web", iat: NOW_S - 2000, exp: NOW_S - 1000 }, SECRET)}` } }, {}],
      [{}, { MAINTENANCE_MODE_ENABLED: "1" }],
    ] as const) {
      expect((await call(init, { env })).status).toBe(401);
    }
    expect(database.sql.statements).toEqual([]);
  });

  it("reads the session in one statement, the snapshot, even when RolesGuard consults a custom role", async () => {
    await loadAdmin({ role: "editor_lite" });
    await database.load("admin_roles", { _id: new ObjectId("64f0c0ffee0000000000d001"), roleId: "editor_lite", label: "L", system: false, permissions: ["banner:view"] });
    await database.bridgeGroup();
    const { status } = await call(bearer({ role: "editor_lite" }), { op: "GET /admin/flash-sales", path: "/admin/flash-sales" });
    expect(status).toBe(200);
    expect(database.sql.statements).toEqual([ADMIN_SESSION_SNAPSHOT_QUERY]);
  });
});

describe("the freshness gate (W1 Gate-1 Q5, N = 5 s)", () => {
  it("serves while the bridge's last applied group is within 5 s, and answers AuthAdminGuard's 503 past it, halted, or never applied", async () => {
    await loadAdmin();
    await database.bridgeGroup(4);
    expect((await call(bearer())).status).toBe(200);
    await database.bridgeGroup(6);
    expect(await call(bearer())).toEqual({ status: 503, body: UNAVAILABLE });
    await database.bridgeGroup(0);
    await database.db.exec(`UPDATE sync.checkpoint SET state = 'HALTED', reason = 'test' WHERE id = 1`);
    expect(await call(bearer())).toEqual({ status: 503, body: UNAVAILABLE });
  });

  it("answers 503 when no group was ever applied, and when the bridge's schema is missing", async () => {
    await loadAdmin();
    expect(await call(bearer())).toEqual({ status: 503, body: UNAVAILABLE });
    await database.db.exec("DROP TABLE sync.checkpoint_history");
    expect(await call(bearer())).toEqual({ status: 503, body: UNAVAILABLE });
  });

  it("answers 503 when the last applied group is stamped more than 1 s ahead of the database clock", async () => {
    await loadAdmin();
    // An hour ahead, as a Mongo primary whose clock runs fast would stamp it.
    await database.bridgeGroup(-3_600);
    expect(await call(bearer())).toEqual({ status: 503, body: UNAVAILABLE });
  });

  it("runs after the row checks: a missing row or another session_version is still the guard's 401", async () => {
    await loadAdmin({ session_version: new Int32(3) });
    await database.bridgeGroup(60);
    expect((await call(bearer({ sub: "64f0c0ffee0000000000a0ff" }))).status).toBe(401);
    expect((await call(bearer({ session_version: 2 }))).status).toBe(401);
  });

  it("runs before RolesGuard and assertOperationAllowed: a stale bridge answers 503 where they would refuse with 403", async () => {
    await loadAdmin({ role: "ghost-role" });
    await database.bridgeGroup(0);
    expect((await call(bearer())).status).toBe(403);
    await database.bridgeGroup(60);
    expect(await call(bearer())).toEqual({ status: 503, body: UNAVAILABLE });
  });
});

describe("what a handler gets", () => {
  it("gets request.user as the guards leave it, AdminScopeService's access over the same snapshot, and no body", async () => {
    await loadAdmin({ scope: { kind: "region", regionIds: [" anz "] } });
    await database.load(
      "admin_regions",
      { _id: new ObjectId("64f0c0ffee0000000000c001"), slug: "anz", label: "ANZ", countryCodes: ["au", "NZ"] },
      { _id: new ObjectId("64f0c0ffee0000000000c002"), slug: "sea", label: "SEA", countryCodes: ["TH"] },
    );
    await database.bridgeGroup();
    const { status, body } = await call(bearer());
    expect(status).toBe(200);
    expect(body).toEqual({
      user: { sub: A1, typ: "admin_access", session_channel: "web", role: "viewer", session_version: 0, iat: NOW_S - 60, exp: NOW_S + 840, email: "a1@example.test", username: "a1", scope: { kind: "region", regionIds: [" anz "] } },
      access: { scope: { kind: "region", regionIds: ["anz"] }, countrySet: ["AU", "NZ"] },
      body: "undefined",
    });
  });

  it("resolves a missing scope as HQ, and the compiled region while admin_regions is empty", async () => {
    await loadAdmin({ scope: { kind: "region", regionIds: ["sea"] } });
    await database.bridgeGroup();
    const { body } = await call(bearer());
    expect(body!.access).toEqual({ scope: { kind: "region", regionIds: ["sea"] }, countrySet: [...SEA_ADMIN_REGION.countryCodes] });
    await database.clear("identity.useradmins");
    await loadAdmin();
    expect((await call(bearer())).body!.access).toEqual({ scope: { kind: "hq" }, countrySet: "all" });
  });

  it("answers the 500 envelope when a region cannot be decoded, as Nest's listRegions fails", async () => {
    await loadAdmin();
    // A repeated name puts the row's extras in the bytes envelope, which the snapshot never returns.
    const element = (name: string, value: unknown) => {
      const doc = BSON.serialize({ [name]: value });
      return Buffer.from(doc.subarray(4, doc.length - 1));
    };
    const body = Buffer.concat([element("_id", new ObjectId("64f0c0ffee0000000000c009")), element("slug", "x"), element("label", "a"), element("label", "b")]);
    const length = Buffer.alloc(4);
    length.writeInt32LE(body.length + 5);
    await database.load("admin_regions", new Uint8Array(Buffer.concat([length, body, Buffer.from([0])])));
    await database.bridgeGroup();
    expect(await call(bearer())).toEqual({ status: 500, body: { statusCode: 500, message: "Internal server error", path: "/admin/home-layout" } });
  });

  it("refuses a request that may carry a body before any guard or statement, until S3 ports the body parsers", async () => {
    await loadAdmin({ role: "superadmin" });
    await database.bridgeGroup();
    const { status } = await call({ method: "PUT", ...bearer({ role: "superadmin" }) }, { op: "PUT /admin/home-layout" });
    expect(status).toBe(500);
    expect(database.sql.statements).toEqual([]);
  });
});
