import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { BSON, Int32, ObjectId } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GoldenAdminAuth } from "../../../packages/api-contract-golden/src/index.ts";
import { adminAppChromeReadRoute, readAdminAppChromeView } from "../src/w1/app-chrome.ts";
import { bearer, callAdmin, SESSION_AND_MAINTENANCE_ENV } from "./support/admin-kit.ts";
import { adminDatabase, type AdminDatabase } from "./support/database.ts";

// GET /admin/app-chrome through the admin app (createAdminApp with this
// route only): the pipeline's refusals, the HTTP answer's bytes and headers,
// the scope that is never read, and the stale-bridge gate. Every case reads
// the same F3 data: the realistic set of the PGlite read spec, with the S1
// viewer. The golden recording covers Nest's answers for the same requests.

type Doc = Record<string, unknown>;
type Raw = Uint8Array;

// Express's weak ETag, as Nest's res.json computes it (etag 1.8.1, fresh 2.0.0).
const requireFromHere = createRequire(import.meta.url);
const etag = requireFromHere("etag") as (body: Buffer, options: { weak: boolean }) => string;

const NOW = "2026-10-01T03:04:05.678Z";
const NOW_MS = Date.parse(NOW);
const VIEWER = "64f0c0ffee0000000000a001";
const NO_ROW = "64f0c0ffee0000000000a002";
const TAG = 'W/"1424-aJ36krziku3THwIu8sQfLzX3EEA"';
const BYTES = 5156;
const FORBIDDEN = "You don't have permission for this action. Ask an administrator if you need access.";

const T0 = new Date("2026-09-01T00:00:00.000Z");
const T1 = new Date("2026-09-28T00:00:00.000Z");
const T2 = new Date(NOW);
const A = VIEWER;
const hex4 = (i: number) => i.toString(16).padStart(4, "0");
const chromeId = (i: number) => new ObjectId(`66f0c0de00000000000a${hex4(i)}`);
const countryId = (i: number) => new ObjectId(`66f0c0de00000000000c${hex4(i)}`);

const country = (i: number, iso2: unknown, name = "Country", timezone = "UTC"): Doc => ({
  _id: countryId(i),
  iso2,
  name,
  timezone,
  locale_ids: ["en"],
  payout_rails: [],
  fee_lane: "USD",
  updated_at: T0,
  updated_by: "seed:countries",
});

const r = (i: number, market: unknown, slot: unknown, destination: unknown, extra: Doc = {}): Doc => ({
  _id: chromeId(i),
  market,
  slot,
  destination,
  ...extra,
});

const U: Doc = { updated_at: T2, updated_by: A };

const F1_COUNTRIES = (): Doc[] => [
  country(1, "VN", "Vietnam", "Asia/Ho_Chi_Minh"),
  country(2, "TH", "Thailand", "Asia/Bangkok"),
  country(3, "PH", "Philippines", "Asia/Manila"),
  country(4, "LA", "Laos", "Asia/Vientiane"),
  country(5, "SG", "Singapore", "Asia/Singapore"),
];

const F3_CHROME = (): Doc[] => [
  r(1, "VN", "bottom_nav_4", "favorites", { updated_at: T1, updated_by: "seed:app-chrome" }),
  r(2, "PH", "bottom_nav_4", "favorites", { updated_at: T1, updated_by: "seed:app-chrome" }),
  r(3, "TH", "feature.spend", "live", { badge: "beta", ...U }),
  r(4, "TH", "mobile.density", "3", { badge: "none", ...U }),
  r(5, "TH", "customer.shell", "v2", { badge: "none", ...U }),
  r(6, "VN", "feature.quest", "hidden", { badge: "none", ...U }),
  r(7, "SG", "feature.golink", "coming_soon", { badge: "beta", ...U }),
  r(8, "JP", "bottom_nav_4", "hidden", { badge: "none", ...U }),
];

const int32le = (value: number): number[] => [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >>> 24) & 0xff];

/** One element with a hand-written value. */
function element(type: number, name: string, value: number[]): Raw {
  return Uint8Array.from([type, ...new TextEncoder().encode(name), 0, ...value]);
}

/** A raw BSON document from element bytes. */
function documentOf(...elements: Raw[]): Raw {
  const size = 4 + elements.reduce((total, item) => total + item.length, 0) + 1;
  const out = new Uint8Array(size);
  new DataView(out.buffer).setInt32(0, size, true);
  let at = 4;
  for (const item of elements) {
    out.set(item, at);
    at += item.length;
  }
  return out;
}

/** The element bytes js-bson writes for these fields. */
function elementsOf(fields: Doc): Raw {
  const bytes = BSON.serialize(fields);
  return bytes.subarray(4, bytes.length - 1);
}

/** A chrome document the driver refuses (invalid UTF-8 in an unrelated field): V18's first case. */
const refusedChrome = (): Raw =>
  documentOf(
    elementsOf({ _id: chromeId(99), market: "TH", slot: "bottom_nav_4", destination: "hidden" }),
    element(0x02, "note", [...int32le(3), 0xff, 0xfe, 0x00]),
  );

/** The S1 admin's useradmins row, as Mongoose writes it. */
const viewerRow = (fields: Doc): Doc => ({
  _id: new ObjectId(VIEWER),
  email: "viewer@example.test",
  password: "synthetic-not-a-hash",
  username: "viewer",
  session_version: new Int32(0),
  ...fields,
});

const REGION_SEA: Doc = { _id: new ObjectId("66f0c0de00000000000d0001"), slug: "sea", label: "Southeast Asia", countryCodes: ["TH", "VN", "PH", "LA"] };
const REGION_EMPTY: Doc = { _id: new ObjectId("66f0c0de00000000000d0002"), slug: "empty", label: "Empty", countryCodes: [] };

const CUSTOM_ROLE: Doc = {
  _id: new ObjectId("66f0c0de00000000000b0001"),
  roleId: "matrix_custom_role",
  label: "Matrix custom",
  system: false,
  permissions: ["banner:view", "banner:manage", "brands:manage"],
};

/** H3's conditional requests, with the status each one answers. */
const CONDITIONS: [string, Record<string, string>, number][] = [
  ["a matching If-None-Match", { "if-none-match": TAG }, 304],
  ["the strong form of the tag", { "if-none-match": TAG.slice(2) }, 304],
  ["a list holding the tag", { "if-none-match": `"other", ${TAG}` }, 304],
  ["If-None-Match: *", { "if-none-match": "*" }, 304],
  ["a different tag", { "if-none-match": 'W/"1-abc"' }, 200],
  ["a matching tag with Cache-Control: no-cache", { "if-none-match": TAG, "cache-control": "no-cache" }, 200],
  ["If-Modified-Since alone", { "if-modified-since": "Sat, 10 Oct 2026 00:00:00 GMT" }, 200],
];

let database: AdminDatabase;

beforeEach(async () => {
  database = await adminDatabase();
  await database.load("countries", ...F1_COUNTRIES());
  await database.load("market_app_chrome", ...F3_CHROME());
  await database.load("useradmins", viewerRow({ role: "viewer" }));
  await database.bridgeGroup();
}, 60_000);

afterEach(async () => {
  vi.restoreAllMocks();
  await database.close();
});

/** An admin access token for `auth`, issued at the scenario clock, with extra request headers. */
const authed = (auth: GoldenAdminAuth, headers: Record<string, string> = {}): RequestInit => ({
  headers: { ...bearer(auth, NOW_MS), ...headers },
});

const viewerAuth = (headers: Record<string, string> = {}): RequestInit => authed({ sub: VIEWER, role: "viewer" }, headers);

/** One request through the admin app, with the route under test. */
function serve(path: string, init?: RequestInit, env?: Readonly<Record<string, string>>) {
  return callAdmin({ routes: [adminAppChromeReadRoute], sql: database.sql, nowMs: NOW_MS, path, init, env });
}

/** The database's SqlClient, except that a statement containing `needle` fails with `message`. */
function sqlFailingOn(needle: string, message: string): AdminDatabase["sql"] {
  const inner = database.sql;
  return {
    statements: inner.statements,
    async query<Row extends Record<string, unknown>>(text: string, params?: Parameters<AdminDatabase["sql"]["query"]>[1]) {
      if (text.includes(needle)) throw new Error(message);
      return inner.query<Row>(text, params);
    },
  };
}

/** The fixed 500 envelope, with the pinned clock and the path's query redacted. */
const envelope500 = (path: string) =>
  JSON.stringify({ statusCode: 500, message: "Internal server error", timestamp: NOW, path });

describe("GET /admin/app-chrome through the admin app (W1 S2 op 3)", () => {
  it("H1: a viewer's GET answers 200 with the view's bytes, the JSON type, Content-Length and the weak ETag", async () => {
    const body = JSON.stringify(await readAdminAppChromeView(database.sql));
    const response = await serve("/admin/app-chrome", viewerAuth());
    expect(response.status).toBe(200);
    expect(response.text).toBe(body);
    expect(Buffer.byteLength(body)).toBe(BYTES);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("content-length")).toBe(String(BYTES));
    expect(response.headers.get("etag")).toBe(etag(Buffer.from(body), { weak: true }));
    expect(response.headers.get("etag")).toBe(TAG);
    expect(response.headers.get("cache-control")).toBeNull();
  });

  it("H2: HEAD answers GET's headers with no body", async () => {
    const response = await serve("/admin/app-chrome", { ...viewerAuth(), method: "HEAD" });
    expect(response.status).toBe(200);
    expect(response.text).toBe("");
    expect(response.headers.get("etag")).toBe(TAG);
    expect(response.headers.get("content-length")).toBe(String(BYTES));
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
  });

  it.each(CONDITIONS)("H3: a conditional GET, %s", async (_name, headers, status) => {
    const body = JSON.stringify(await readAdminAppChromeView(database.sql));
    const response = await serve("/admin/app-chrome", viewerAuth(headers));
    expect(response.status).toBe(status);
    expect(response.headers.get("etag")).toBe(TAG);
    if (status === 304) {
      expect(response.text).toBe("");
      expect(response.headers.get("content-type")).toBeNull();
      expect(response.headers.get("content-length")).toBeNull();
    } else {
      expect(response.text).toBe(body);
    }
  });

  it("H4: the query string is ignored", async () => {
    const body = JSON.stringify(await readAdminAppChromeView(database.sql));
    for (const path of ["/admin/app-chrome?market=TH&x=1", "/admin/app-chrome?market=TH&market=VN"]) {
      const response = await serve(path, viewerAuth());
      expect(response.status, path).toBe(200);
      expect(response.text, path).toBe(body);
    }
  });

  it("H5: routing: case and a trailing slash match, a %-encoded path does not, and PATCH is not served", async () => {
    const body = JSON.stringify(await readAdminAppChromeView(database.sql));
    const upper = await serve("/ADMIN/APP-CHROME/", viewerAuth());
    expect(upper.status).toBe(200);
    expect(upper.text).toBe(body);
    const encoded = await serve("/admin/app%2Dchrome", viewerAuth());
    expect(encoded.status).toBe(404);
    expect(JSON.parse(encoded.text)).toMatchObject({ statusCode: 404, message: "Cannot GET /admin/app%2Dchrome" });
    const patch = await serve("/admin/app-chrome", { method: "PATCH" });
    expect(patch.status).toBe(404);
    expect(JSON.parse(patch.text)).toMatchObject({ statusCode: 404, message: "Cannot PATCH /admin/app-chrome" });
  });

  it("H6: a failed chrome read answers the 500 envelope with the query redacted, and logs no database detail", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await callAdmin({
      routes: [adminAppChromeReadRoute],
      sql: sqlFailingOn("market_app_chrome", "down host=db.internal"),
      nowMs: NOW_MS,
      path: "/admin/app-chrome?market=TH",
      init: viewerAuth(),
    });
    expect(response.status).toBe(500);
    expect(response.text).toBe(envelope500("/admin/app-chrome?market=[redacted]"));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls.flat().map(String).join("\n")).not.toContain("db.internal");
  });

  it("H7: a failed registry read answers the 500 envelope, though the chrome read succeeds", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await callAdmin({
      routes: [adminAppChromeReadRoute],
      sql: sqlFailingOn("FROM app_config.countries", "down host=db.internal"),
      nowMs: NOW_MS,
      path: "/admin/app-chrome?market=TH",
      init: viewerAuth(),
    });
    expect(response.status).toBe(500);
    expect(response.text).toBe(envelope500("/admin/app-chrome?market=[redacted]"));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls.flat().map(String).join("\n")).not.toContain("db.internal");
  });

  it("H8: a document the driver refuses fails the whole read with the 500 envelope; the log holds no stored value", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await database.load("market_app_chrome", refusedChrome());
    const response = await serve("/admin/app-chrome?market=TH", viewerAuth());
    expect(response.status).toBe(500);
    expect(response.text).toBe(envelope500("/admin/app-chrome?market=[redacted]"));
    const logged = spy.mock.calls.flat().map(String).join("\n");
    expect(logged).not.toContain("hidden");
    expect(logged).not.toContain("bottom_nav_4");
  });

  it("H9: no token answers 401 token not found", async () => {
    const response = await serve("/admin/app-chrome");
    expect(response.status).toBe(401);
    expect(JSON.parse(response.text)).toMatchObject({ statusCode: 401, message: "token not found", path: "/admin/app-chrome" });
  });

  it("H9: superadmin, accountant, an absent role and a null role read the view", async () => {
    const body = JSON.stringify(await readAdminAppChromeView(database.sql));
    const variants: { label: string; row: Doc; auth: GoldenAdminAuth }[] = [
      { label: "superadmin", row: { role: "superadmin" }, auth: { sub: VIEWER, role: "superadmin" } },
      { label: "accountant", row: { role: "accountant" }, auth: { sub: VIEWER, role: "accountant" } },
      { label: "an absent role", row: {}, auth: { sub: VIEWER } },
      { label: "a null role", row: { role: null }, auth: { sub: VIEWER } },
    ];
    for (const { label, row, auth } of variants) {
      await database.clear("identity.useradmins");
      await database.load("useradmins", viewerRow(row));
      const response = await serve("/admin/app-chrome", authed(auth));
      expect(response.status, label).toBe(200);
      expect(response.text, label).toBe(body);
    }
  });

  it("H9: an empty role, an unknown role and a custom role answer 403", async () => {
    await database.load("admin_roles", CUSTOM_ROLE);
    const variants: { label: string; row: Doc; auth: GoldenAdminAuth }[] = [
      { label: "an empty role", row: { role: "" }, auth: { sub: VIEWER, role: "" } },
      { label: "an unknown role", row: { role: "ghost-role" }, auth: { sub: VIEWER, role: "ghost-role" } },
      { label: "a custom role", row: { role: "matrix_custom_role" }, auth: { sub: VIEWER, role: "matrix_custom_role" } },
    ];
    for (const { label, row, auth } of variants) {
      await database.clear("identity.useradmins");
      await database.load("useradmins", viewerRow(row));
      const response = await serve("/admin/app-chrome", authed(auth));
      expect(response.status, label).toBe(403);
      expect(JSON.parse(response.text), label).toMatchObject({ statusCode: 403, message: FORBIDDEN });
    }
  });

  it("H9: an MCP token answers 403, not allowlisted", async () => {
    const response = await serve(
      "/admin/app-chrome",
      authed({ sub: VIEWER, role: "viewer", session_channel: "mcp", session_generation: "mcp-gen-1" }),
      SESSION_AND_MAINTENANCE_ENV,
    );
    expect(response.status).toBe(403);
    expect(JSON.parse(response.text)).toMatchObject({ statusCode: 403, message: "This admin MCP read is not allowlisted." });
  });

  it("H9: a native token answers 200 with the same bytes", async () => {
    const body = JSON.stringify(await readAdminAppChromeView(database.sql));
    const response = await serve(
      "/admin/app-chrome",
      authed({ sub: VIEWER, role: "viewer", session_channel: "native", session_generation: "native-gen-1" }),
      SESSION_AND_MAINTENANCE_ENV,
    );
    expect(response.status).toBe(200);
    expect(response.text).toBe(body);
  });

  it("H9: maintenance mode answers a GET with 200 and the same bytes", async () => {
    const body = JSON.stringify(await readAdminAppChromeView(database.sql));
    const response = await serve("/admin/app-chrome", viewerAuth(), SESSION_AND_MAINTENANCE_ENV);
    expect(response.status).toBe(200);
    expect(response.text).toBe(body);
  });

  it("H9: a token whose admin has no row answers 401 no longer valid", async () => {
    const response = await serve("/admin/app-chrome", authed({ sub: NO_ROW, role: "viewer" }));
    expect(response.status).toBe(401);
    expect(JSON.parse(response.text)).toMatchObject({
      statusCode: 401,
      message: "Your admin session is no longer valid. Please sign in again.",
    });
  });

  it("H10: the admin's scope is never read: every scope answers the same bytes", async () => {
    const body = JSON.stringify(await readAdminAppChromeView(database.sql));
    const scopes: [string, Doc][] = [
      ["hq", { scope: { kind: "hq" } }],
      ["a country", { scope: { kind: "country", countryCodes: ["TH"] } }],
      ["an empty country list", { scope: { kind: "country", countryCodes: [] } }],
      ["a region", { scope: { kind: "region", regionIds: ["sea"] } }],
      ["an empty region", { scope: { kind: "region", regionIds: ["empty"] } }],
      ["an empty object", { scope: {} }],
      ["an unknown kind", { scope: { kind: "galaxy" } }],
      ["a null scope", { scope: null }],
      ["no scope", {}],
    ];
    for (const [label, scope] of scopes) {
      await database.clear("identity.useradmins");
      await database.load("useradmins", viewerRow({ role: "viewer", ...scope }));
      await database.clear("app_config.admin_regions");
      await database.load("admin_regions", REGION_SEA, REGION_EMPTY);
      const response = await serve("/admin/app-chrome", viewerAuth());
      expect(response.status, label).toBe(200);
      expect(response.text, label).toBe(body);
    }
  }, 60_000);

  it("H10b: the module imports no geo-scope code and reads no user or scope", () => {
    const code = readFileSync(new URL("../src/w1/app-chrome.ts", import.meta.url), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
    expect(code).not.toMatch(/\buser\b|\bscope\b/);
    expect(code).not.toMatch(/from\s+["'][^"']*scope/);
  });

  it("H11(a): a stale bridge (its last group 60 s behind) answers 503 and reads no chrome or registry row", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await database.bridgeGroup(60);
    const response = await serve("/admin/app-chrome", viewerAuth());
    expect(response.status).toBe(503);
    expect(JSON.parse(response.text)).toMatchObject({
      statusCode: 503,
      message: "Admin session verification is temporarily unavailable.",
    });
    expect(
      database.sql.statements.filter((text) => text.includes("market_app_chrome") || text.includes("app_config.countries")),
    ).toEqual([]);
  }, 60_000);

  it("H12: the manifest row and the route match the facts this read depends on", () => {
    const manifest = JSON.parse(
      readFileSync(new URL("../../../packages/api-contract/route-manifest.json", import.meta.url), "utf8"),
    ) as { routes: Doc[] };
    const row = manifest.routes.find((item) => item.op === "GET /admin/app-chrome");
    expect(row).toMatchObject({
      registration_index: 285,
      guards: ["AuthAdminGuard", "RolesGuard"],
      roles: ["viewer"],
      maintenance: "allow",
      default_status: 200,
      query: [],
      body: [],
      admin: {
        permissions: [],
        mcp_read: false,
        read_operation: false,
        write_operation: false,
        native_write_capability: null,
        money_approval: null,
        role_service: false,
      },
    });
    expect(adminAppChromeReadRoute.op).toBe("GET /admin/app-chrome");
  });
});
