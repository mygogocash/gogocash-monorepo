import jwt from "jsonwebtoken";
import { BSON, Int32, ObjectId } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ADMIN_SESSION_SNAPSHOT_QUERY } from "../../../packages/db/src/ddl/admin-session.ts";
import { SEA_ADMIN_REGION } from "../../../packages/workers-kernel/src/index.ts";
import type { SqlClient, SqlParam } from "../../../packages/workers-kernel/src/sql.ts";
import { adminRoute, type AdminHandler, type AdminRouteOptions } from "../src/admin/pipeline.ts";
import { readModelSessionSource } from "../src/admin/session-snapshot.ts";
import { createAdminApp } from "../src/app.ts";
import type { AdminBindings } from "../src/env.ts";
import { adminDatabase, type AdminDatabase } from "./support/database.ts";

// The admin request pipeline in Nest's order (src/admin/pipeline.ts):
// nothing is read before a valid token, the session is one statement, the
// freshness gate sits after AuthAdminGuard's row checks and before
// assertOperationAllowed and RolesGuard, and a handler gets request.user and
// AdminScopeService's access over the same snapshot. The request clock is
// frozen; the gate's own clock is the Worker's, read around the query.

const SECRET = "test-admin-secret-do-not-use";
const NOW_S = 1_790_000_000;
const A1 = "64f0c0ffee0000000000a001";
const UNAVAILABLE = { statusCode: 503, message: "Admin session verification is temporarily unavailable.", path: "/admin/home-layout" };
/** A path that each of the eight W1 S2 reads answers 200 for on an empty database (test/routes.spec.ts lists the ops). */
const W1_PATHS = [
  "/admin/countries",
  "/admin/app-open-popups",
  "/admin/auth-provider-availability",
  "/admin/app-chrome",
  "/admin/home-layout?market=TH",
  "/admin/landing-rails",
  "/admin/flash-sales",
  "/admin/floating-widget/TH",
];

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

type CallOptions = { env?: Partial<AdminBindings>; handler?: AdminHandler; op?: string; path?: string; source?: AdminRouteOptions["source"] };

async function call(init: RequestInit, options: CallOptions = {}) {
  const op = options.op ?? "GET /admin/home-layout";
  const app = createAdminApp({ now: () => new Date(NOW_S * 1000), routes: [adminRoute(op, options.handler ?? echo, { source: options.source })] });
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

describe("the freshness gate (W1 Gate-1 Q5, N = 5 s; snapshot v2)", () => {
  it("serves while the bridge's caught-up heartbeat is at most 5 s old on the database clock, and answers AuthAdminGuard's 503 past it or halted", async () => {
    await loadAdmin();
    await database.bridgeGroup(4);
    expect((await call(bearer())).status).toBe(200);
    await database.bridgeGroup(6);
    expect(await call(bearer())).toEqual({ status: 503, body: UNAVAILABLE });
    await database.bridgeGroup(0);
    await database.db.exec(`UPDATE sync.checkpoint SET state = 'HALTED', reason = 'test' WHERE id = 1`);
    expect(await call(bearer())).toEqual({ status: 503, body: UNAVAILABLE });
  });

  it("answers 503 before the first heartbeat, even just after a group commits, and when the bridge's schema is missing", async () => {
    await loadAdmin();
    expect(await call(bearer())).toEqual({ status: 503, body: UNAVAILABLE });
    // A committed group alone attests nothing: only the heartbeat says the bridge is caught up.
    await database.db.exec(
      `INSERT INTO sync.checkpoint_history (seq, group_max_cluster_time, resume_token, lsn_before)
       VALUES (nextval(pg_get_serial_sequence('sync.checkpoint_history', 'seq')), (floor(extract(epoch FROM now()))::bigint << 32) | 1, '\\x00'::bytea, '0/0'::pg_lsn)`,
    );
    expect(await call(bearer())).toEqual({ status: 503, body: UNAVAILABLE });
    await database.heartbeat();
    expect((await call(bearer())).status).toBe(200);
    await database.db.exec("ALTER TABLE sync.checkpoint DROP COLUMN caught_up_at");
    expect(await call(bearer())).toEqual({ status: 503, body: UNAVAILABLE });
    await database.db.exec("DROP TABLE sync.checkpoint");
    expect(await call(bearer())).toEqual({ status: 503, body: UNAVAILABLE });
  });

  it("serves a quiet database (gap 1): with no group for a minute and a heartbeat just now, each of the eight W1 reads answers 200", async () => {
    await loadAdmin({ role: "superadmin" });
    await database.bridgeGroup(60);
    expect(await call(bearer({ role: "superadmin" }))).toEqual({ status: 503, body: UNAVAILABLE });
    await database.heartbeat();
    const app = createAdminApp({ now: () => new Date(NOW_S * 1000) });
    for (const path of W1_PATHS) {
      const response = await app.request(path, bearer({ role: "superadmin" }), { JWT_ADMIN_SECRET: SECRET, sql: database.sql, clientIp: "203.0.113.7" });
      expect(response.status, path).toBe(200);
    }
  });

  it("closes for good once the bridge stops, whatever Mongo's clock stamped its last group (gap 10)", async () => {
    await loadAdmin();
    // A group stamped an hour ahead by a Mongo primary whose clock runs fast, and the heartbeat after it.
    await database.bridgeGroup(-3_600);
    expect(await call(bearer())).toEqual({ status: 503, body: UNAVAILABLE });
    // The bridge then crashes, leaving STREAMING: its last heartbeat only ages, so the gate stays shut.
    for (const secondsAgo of [6, 60, 3_600]) {
      await database.heartbeat(secondsAgo);
      expect(await call(bearer()), String(secondsAgo)).toEqual({ status: 503, body: UNAVAILABLE });
    }
    // A running bridge's heartbeat alone reopens it: no Mongo-clock value is read.
    await database.heartbeat(0);
    expect((await call(bearer())).status).toBe(200);
  });

  it("answers 503 while any auth collection has a forward pause or an ownership row, in any database, and not for another collection (gap 7)", async () => {
    await loadAdmin();
    await database.withhold("gogocash.offers", "pause");
    await database.withhold("gogocash.users", "pg");
    await database.withhold("gogocash.useradmins_archive", "mongo");
    for (const [ns, how] of [
      ["gogocash.useradmins", "pause"],
      ["gogocash.admin_roles", "pg"],
      ["staging.admin_regions", "mongo"],
    ] as const) {
      await database.heartbeat();
      expect((await call(bearer())).status, `before ${how} ${ns}`).toBe(200);
      await database.withhold(ns, how);
      expect(await call(bearer()), `${how} ${ns}`).toEqual({ status: 503, body: UNAVAILABLE });
      await database.db.exec(`DELETE FROM sync.forward_pause WHERE ns = '${ns}'; DELETE FROM sync.ownership WHERE ns = '${ns}'`);
    }
  });

  it("answers 503 when the database clock is more than 2 s off the Worker's clock around the query, as a cached snapshot's would be (gap 6)", async () => {
    await loadAdmin();
    await database.bridgeGroup();
    const skewed = (offsetMs: number): AdminRouteOptions["source"] => (bindings) => readModelSessionSource(bindings.sql, () => Date.now() + offsetMs);
    for (const offsetMs of [10_000, -10_000, 5_000, -5_000]) {
      expect(await call(bearer(), { source: skewed(offsetMs) }), String(offsetMs)).toEqual({ status: 503, body: UNAVAILABLE });
    }
    for (const offsetMs of [1_000, -1_000]) expect((await call(bearer(), { source: skewed(offsetMs) })).status, String(offsetMs)).toBe(200);
  });

  it("answers 503 for a snapshot of any other version, as a Worker and a draft that disagree would read one", async () => {
    await loadAdmin();
    await database.bridgeGroup();
    const asVersion = (v: unknown): SqlClient => ({
      async query<Row extends Record<string, unknown>>(text: string, params?: readonly SqlParam[]) {
        const { rows } = await database.sql.query<Row>(text, params);
        return { rows: rows.map((row) => ({ ...row, snapshot: { ...(row.snapshot as object), v } })) };
      },
    });
    expect((await call(bearer(), { env: { sql: asVersion(2) } })).status).toBe(200);
    for (const v of [1, 3]) expect(await call(bearer(), { env: { sql: asVersion(v) } }), String(v)).toEqual({ status: 503, body: UNAVAILABLE });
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

  it("answers a malformed body with Nest's 400 before any guard or statement, with no cors headers", async () => {
    await loadAdmin({ role: "superadmin" });
    await database.bridgeGroup();
    const auth = bearer({ role: "superadmin" }) as { headers: Record<string, string> };
    const app = createAdminApp({ now: () => new Date(NOW_S * 1000), routes: [adminRoute("PUT /admin/home-layout", echo)] });
    const response = await app.request(
      "/admin/home-layout",
      { method: "PUT", headers: { ...auth.headers, "content-type": "application/json", origin: "https://admin.gogocash.co" }, body: "{" },
      { JWT_ADMIN_SECRET: SECRET, sql: database.sql, clientIp: "203.0.113.7" },
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ statusCode: 400, message: "Malformed request body.", path: "/admin/home-layout" });
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(database.sql.statements).toEqual([]);
  });

  it("hands a valid body to the handler as context.body, parsed, once the guards have passed", async () => {
    await loadAdmin({ role: "superadmin" });
    await database.bridgeGroup();
    const auth = bearer({ role: "superadmin" }) as { headers: Record<string, string> };
    const { status, body } = await call(
      { method: "PUT", headers: { ...auth.headers, "content-type": "application/json" }, body: '{"layout":"published"}' },
      { op: "PUT /admin/home-layout" },
    );
    expect(status).toBe(200);
    expect(body).toMatchObject({ body: { layout: "published" } });
  });
});

describe("the deny log line (P1 item 7)", () => {
  it("drops a bot token from the log line; the 401 body keeps Nest's path", async () => {
    const { status, body } = await call(
      {},
      { op: "GET /admin/floating-widget/{market}", path: "/admin/floating-widget/bot123456:SECRET-T0KEN?token=abc" },
    );
    expect(status).toBe(401);
    expect(body?.path).toBe("/admin/floating-widget/bot123456:SECRET-T0KEN?token=[redacted]");
    const lines = vi.mocked(console.error).mock.calls.map((args) => String(args[0]));
    expect(lines.some((line) => /^GET \/admin\/floating-widget\/bot\[redacted\]\?token=\[redacted\] → 401: /.test(line))).toBe(true);
    expect(lines.join("\n")).not.toContain("SECRET-T0KEN");
  });
});
