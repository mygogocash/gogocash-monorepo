import { readFileSync } from "node:fs";

import { SEEDED_COUNTRIES } from "@gogocash/contracts";
import { BSONSymbol, Int32, ObjectId } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GoldenAdminAuth } from "../../../packages/api-contract-golden/src/index.ts";
import { ADMIN_SESSION_SNAPSHOT_QUERY } from "../../../packages/db/src/ddl/admin-session.ts";
import type { SqlClient, SqlParam } from "../../../packages/workers-kernel/src/sql.ts";
import { listCountries } from "../../customer-api/src/w1/countries.ts";
import { adminCountriesRoute } from "../src/w1/countries.ts";
import { bearer, callAdmin, SESSION_AND_MAINTENANCE_ENV } from "./support/admin-kit.ts";
import { adminDatabase, type AdminDatabase } from "./support/database.ts";

// GET /admin/countries on Workers (W1 S2 op 15), on PGlite over the rows the
// sync bridge writes. The handler is customer-api's listCountries; the route
// adds only Nest's guards. The expected bodies are the literals of the op-15
// plan (§3.5), byte for byte; the golden recording (countries.golden.spec.ts)
// is the authority that Nest answers the same.

const NOW = "2026-10-01T03:04:05.678Z";
const NOW_MS = Date.parse(NOW);
const at = new Date(NOW);
const ADMIN_PATH = "/admin/countries";
const VIEWER = "64f0c0ffee0000000000a001";
const SUPERADMIN = "64f0c0ffee0000000000a004";

const UNAVAILABLE = "Admin session verification is temporarily unavailable.";
const FORBIDDEN = "You don't have permission for this action. Ask an administrator if you need access.";
const ENVELOPE_KEYS = ["statusCode", "message", "timestamp", "path"];

/** 24 hex digits, zero-padded, as the plan's ids are written. */
const hex = (n: number) => n.toString(16).padStart(24, "0");

/** The plan's D1 body (832 bytes) and its weak ETag. */
const D1_BODY =
  '{"countries":[{"iso2":"LA","name":"Laos","timezone":"Asia/Vientiane","locale_ids":["en","lo"],"payout_rails":["crypto"],"fee_lane":"USD","updated_at":"1969-12-31T23:59:59.999Z","updated_by":"seed:countries"},{"iso2":"PH","name":"Philippines","timezone":"Asia/Manila","locale_ids":["en","fil"],"payout_rails":["crypto"],"fee_lane":"USD","updated_at":"2026-10-01T03:04:05.678Z","updated_by":"64f0c0ffee0000000000a001"},{"iso2":"TH","name":"Thailand","timezone":"Asia/Bangkok","locale_ids":["en","th"],"payout_rails":["bank","promptpay","crypto"],"fee_lane":"THB","updated_at":"2026-10-01T03:04:05.678Z","updated_by":"seed:countries"},{"iso2":"VN","name":"Vietnam","timezone":"Asia/Ho_Chi_Minh","locale_ids":["en","vi"],"payout_rails":["crypto"],"fee_lane":"USD","updated_at":"2026-10-01T03:04:05.678Z","updated_by":"seed:countries"}]}';
const D1_ETAG = 'W/"340-DEdfs0K2uaLuPxp/JJRVNJJSnUs"';

/** The plan's D4 body (736 bytes). */
const D4_BODY =
  '{"countries":[{"iso2":"AA","name":"null","timezone":"undefined","locale_ids":["en"],"payout_rails":[],"fee_lane":"USD"},{"iso2":"AB","name":"undefined","timezone":"undefined","locale_ids":[],"payout_rails":[],"fee_lane":"USD"},{"iso2":"AC","name":"C","timezone":"UTC","locale_ids":["en","th","en"],"payout_rails":["promptpay","bank"],"fee_lane":"USD","updated_at":"2026-10-01T03:04:05.678Z"},{"iso2":"AD","name":"D","timezone":"UTC","locale_ids":[],"payout_rails":[],"fee_lane":"USD"},{"iso2":"AE","name":"E","timezone":"UTC","locale_ids":[],"payout_rails":[],"fee_lane":"USD"},{"iso2":"AF","name":"F","timezone":"UTC","locale_ids":[],"payout_rails":["crypto"],"fee_lane":"THB","updated_at":"1970-01-01T00:00:00.000Z","updated_by":""}]}';

/** D1 in insertion order TH, VN, LA, PH: that order differs from _id order and from iso2 order. */
function launchFour() {
  return [
    { _id: new ObjectId(hex(0xa4)), iso2: "TH", name: "Thailand", timezone: "Asia/Bangkok", locale_ids: ["en", "th"], payout_rails: ["bank", "promptpay", "crypto"], fee_lane: "THB", updated_at: at, updated_by: "seed:countries", __v: 0 },
    { _id: new ObjectId(hex(0xa3)), iso2: "VN", name: "Vietnam", timezone: "Asia/Ho_Chi_Minh", locale_ids: ["en", "vi"], payout_rails: ["crypto"], fee_lane: "USD", updated_at: at, updated_by: "seed:countries", __v: 0 },
    { _id: new ObjectId(hex(0xa2)), iso2: "LA", name: "Laos", timezone: "Asia/Vientiane", locale_ids: ["en", "lo"], payout_rails: ["crypto"], fee_lane: "USD", updated_at: new Date("1969-12-31T23:59:59.999Z"), updated_by: "seed:countries", __v: 0 },
    { _id: new ObjectId(hex(0xa1)), iso2: "PH", name: "Philippines", timezone: "Asia/Manila", locale_ids: ["en", "fil"], payout_rails: ["crypto"], fee_lane: "USD", updated_at: at, updated_by: VIEWER, __v: 0 },
  ];
}

/** A typed country document as the seeds write one; `extra` overrides any field. */
function full(idHex: string, iso2: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    _id: new ObjectId(idHex),
    iso2,
    name: `N-${String(iso2)}`,
    timezone: "Asia/Bangkok",
    locale_ids: ["en"],
    payout_rails: ["crypto"],
    fee_lane: "USD",
    updated_at: at,
    updated_by: "seed:countries",
    __v: 0,
    ...extra,
  };
}

function withoutIso2(document: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(document).filter(([name]) => name !== "iso2"));
}

/** A Worker answer's error envelope, with the frozen clock's timestamp. */
function envelope(statusCode: number, message: string, path = ADMIN_PATH) {
  return { statusCode, message, timestamp: NOW, path };
}

/** A web-channel access token for `id` (the viewer by default), issued at the frozen clock. */
function asAdmin(claims: Partial<GoldenAdminAuth> = {}, id = VIEWER): RequestInit {
  return { headers: bearer({ sub: id, ...claims }, NOW_MS) };
}

/** A SqlClient that rejects every statement matching `fails`, and runs the rest on the database. */
function failing(database: AdminDatabase, fails: RegExp): SqlClient {
  return {
    query<Row extends Record<string, unknown>>(text: string, params?: readonly SqlParam[]) {
      return fails.test(text) ? Promise.reject(new Error("down")) : database.sql.query<Row>(text, params);
    },
  };
}

let database: AdminDatabase;

beforeEach(async () => {
  database = await adminDatabase();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
}, 60_000);

afterEach(async () => {
  vi.restoreAllMocks();
  await database.close();
});

async function loadViewer(fields: Record<string, unknown> = {}, id = VIEWER) {
  await database.load("useradmins", {
    _id: new ObjectId(id),
    email: `${id}@example.test`,
    password: "not-a-hash",
    role: "viewer",
    username: id,
    session_version: new Int32(0),
    ...fields,
  });
}

async function loadLaunchFour() {
  await database.load("countries", ...launchFour());
}

type CallOptions = { readonly init?: RequestInit; readonly path?: string; readonly env?: Readonly<Record<string, string>>; readonly sql?: SqlClient };

/** One request through the route's app, at the frozen clock. */
function call(options: CallOptions = {}) {
  return callAdmin({
    routes: [adminCountriesRoute],
    sql: options.sql ?? database.sql,
    nowMs: NOW_MS,
    path: options.path ?? ADMIN_PATH,
    init: options.init,
    env: options.env,
  });
}

describe("the route's manifest facts and source", () => {
  it("is manifest op 78 with Nest's guard facts", () => {
    const manifest = JSON.parse(readFileSync(new URL("../../../packages/api-contract/route-manifest.json", import.meta.url), "utf8")) as {
      routes: Record<string, unknown>[];
    };
    const row = manifest.routes.find((route) => route.op === "GET /admin/countries");
    expect(row).toMatchObject({
      registration_index: 78,
      roles: ["viewer"],
      maintenance: "allow",
      guards: ["AuthAdminGuard", "RolesGuard"],
      default_status: 200,
      body: [],
      query: [],
      admin: { permissions: [], role_service: false },
    });
    expect(adminCountriesRoute.op).toBe("GET /admin/countries");
  });

  it("has no SQL of its own: it calls customer-api's listCountries", () => {
    const source = readFileSync(new URL("../src/w1/countries.ts", import.meta.url), "utf8");
    expect(source).toMatch(/from "\.\.\/\.\.\/\.\.\/customer-api\/src\/w1\/countries\.ts"/);
    expect(source).not.toMatch(/app_config\.countries/);
  });
});

describe("the list, on the bridge's rows", () => {
  it("answers the compiled seed list in declared order while the table is empty", async () => {
    const text = JSON.stringify(await listCountries(database.sql));
    expect(text).toBe(JSON.stringify({ countries: SEEDED_COUNTRIES }));
    expect(Buffer.byteLength(text)).toBe(1043);
  });

  it("orders by iso2, not by insertion or _id order", async () => {
    await loadLaunchFour();
    await database.bridgeGroup();
    expect(JSON.stringify(await listCountries(database.sql))).toBe(D1_BODY);
  });

  it("orders as Mongo's binary comparison: empty first, upper before lower, UTF-8 not UTF-16", async () => {
    const byteOrder = ["vn", "SG", "\u{1F600}", "Ü", "", "TH ", "Z", "", "ID", "TH"];
    await database.load("countries", ...byteOrder.map((iso2, i) => full(hex(0xb0 + i), iso2)));
    const { countries } = await listCountries(database.sql);
    expect(countries.map((country) => country.iso2)).toEqual(["", "ID", "SG", "TH", "TH ", "Z", "vn", "Ü", "", "\u{1F600}"]);
  });

  it("puts a missing iso2 first and prints it 'undefined'", async () => {
    await database.load("countries", full(hex(0xc1), "TH"), withoutIso2(full(hex(0xc2), "x")), full(hex(0xc3), ""));
    const { countries } = await listCountries(database.sql);
    expect(countries.map((country) => country.iso2)).toEqual(["undefined", "", "TH"]);
    expect(countries[0]!.name).toBe("N-x");
  });

  it("prints an explicit null iso2 as 'null'", async () => {
    await database.load("countries", full(hex(0xd1), "TH"), full(hex(0xd2), null), full(hex(0xd3), ""));
    const { countries } = await listCountries(database.sql);
    expect(countries.map((country) => country.iso2)).toEqual(["null", "", "TH"]);
  });

  it("maps every typed-column shape as list() does", async () => {
    const shapes = [
      { _id: new ObjectId(hex(0xe1)), iso2: "AA", name: null, locale_ids: ["en"] },
      { _id: new ObjectId(hex(0xe2)), iso2: "AB" },
      { _id: new ObjectId(hex(0xe3)), iso2: "AC", name: "C", timezone: "UTC", locale_ids: ["en", "xx-unknown", 7, "th", "en"], payout_rails: ["promptpay", "carrier-pigeon", "bank"], fee_lane: "GBP", updated_at: at, updated_by: 42 },
      { _id: new ObjectId(hex(0xe4)), iso2: "AD", name: "D", timezone: "UTC", locale_ids: "en", payout_rails: null, fee_lane: "thb", updated_at: "2026-10-01T00:00:00Z", updated_by: null },
      { _id: new ObjectId(hex(0xe5)), iso2: "AE", name: "E", timezone: "UTC", locale_ids: [], payout_rails: [], fee_lane: null, updated_at: null, legacy_flag: true, __v: 3 },
      { _id: new ObjectId(hex(0xe6)), iso2: "AF", name: "F", timezone: "UTC", locale_ids: { en: 1 }, payout_rails: ["crypto"], fee_lane: "THB", updated_at: new Date(0), updated_by: "" },
    ];
    await database.load("countries", ...shapes);
    expect(JSON.stringify(await listCountries(database.sql))).toBe(D4_BODY);
  });

  it("orders duplicate iso2 rows by _id, which Mongo's unique index makes unreachable", async () => {
    await database.load("countries", full(hex(0xf8), "TH", { name: "second" }), full(hex(0xf7), "TH", { name: "first" }));
    const { countries } = await listCountries(database.sql);
    expect(countries.map((country) => country.name)).toEqual(["first", "second"]);
  });
});

describe("through the admin pipeline", () => {
  it("ignores the admin's scope and every query string", async () => {
    await loadViewer({ scope: { kind: "country", countryCodes: [] } });
    await loadLaunchFour();
    await database.bridgeGroup();
    const res = await call({ init: asAdmin(), path: `${ADMIN_PATH}?market=VN&constructor=x` });
    expect(res.status).toBe(200);
    expect(res.text).toBe(D1_BODY);
  });

  it("issues exactly one parameterless SELECT and no write", async () => {
    await loadViewer();
    await loadLaunchFour();
    await database.bridgeGroup();
    const res = await call({ init: asAdmin() });
    expect(res.status).toBe(200);
    const { statements } = database.sql;
    expect(statements).toHaveLength(2);
    expect(statements[0]).toBe(ADMIN_SESSION_SNAPSHOT_QUERY);
    expect(statements[1]).toMatch(/^\s*SELECT[\s\S]+FROM app_config\.countries/);
    for (const text of statements) expect(text).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
  });

  it("answers 200 with Express's headers for a viewer", async () => {
    await loadViewer();
    await loadLaunchFour();
    await database.bridgeGroup();
    const res = await call({ init: asAdmin() });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("content-length")).toBe("832");
    expect(res.headers.get("etag")).toBe(D1_ETAG);
    expect(res.headers.has("cache-control")).toBe(false);
    expect(res.text).toBe(D1_BODY);
  });

  it("answers HEAD with GET's headers and no body, and 304 for a matching If-None-Match", async () => {
    await loadViewer();
    await loadLaunchFour();
    await database.bridgeGroup();
    const head = await call({ init: { ...asAdmin(), method: "HEAD" } });
    expect(head.status).toBe(200);
    expect(head.text).toBe("");
    expect(head.headers.get("content-length")).toBe("832");
    expect(head.headers.get("etag")).toBe(D1_ETAG);

    const notModified = await call({ init: { headers: { ...bearer({ sub: VIEWER }, NOW_MS), "if-none-match": D1_ETAG } } });
    expect(notModified.status).toBe(304);
    expect(notModified.headers.get("etag")).toBe(D1_ETAG);
    expect(notModified.headers.has("content-type")).toBe(false);
    expect(notModified.headers.has("content-length")).toBe(false);
    expect(notModified.text).toBe("");
  });

  it("refuses as Nest does: no token, an unranked role, and a native MCP read", async () => {
    await loadViewer();
    await loadViewer({ role: "ghost-role" }, "64f0c0ffee0000000000a00b");
    await database.load("useradmins", {
      _id: new ObjectId(SUPERADMIN),
      email: "superadmin@example.test",
      password: "not-a-hash",
      role: "superadmin",
      username: "superadmin",
      session_version: new Int32(0),
    });
    await database.bridgeGroup();

    const noToken = await call({});
    expect(noToken.status).toBe(401);
    expect(JSON.parse(noToken.text)).toEqual(envelope(401, "token not found"));
    expect(Object.keys(JSON.parse(noToken.text))).toEqual(ENVELOPE_KEYS);

    const ghost = await call({ init: asAdmin({}, "64f0c0ffee0000000000a00b") });
    expect(ghost.status).toBe(403);
    expect(JSON.parse(ghost.text)).toEqual(envelope(403, FORBIDDEN));
    expect(Object.keys(JSON.parse(ghost.text))).toEqual(ENVELOPE_KEYS);

    const mcp = await call({ init: asAdmin({ session_channel: "mcp", session_generation: "mcp-gen-1" }, SUPERADMIN), env: SESSION_AND_MAINTENANCE_ENV });
    expect(mcp.status).toBe(403);
    expect(JSON.parse(mcp.text)).toEqual(envelope(403, "This admin MCP read is not allowlisted."));
  });

  it("answers the read-error 503 when the bridge heartbeat is older than 5 s", async () => {
    await loadViewer();
    await loadLaunchFour();
    await database.bridgeGroup(60);
    const res = await call({ init: asAdmin() });
    expect(res.status).toBe(503);
    expect(JSON.parse(res.text)).toEqual(envelope(503, UNAVAILABLE));
    expect(Object.keys(JSON.parse(res.text))).toEqual(ENVELOPE_KEYS);
  });

  it("answers the same 503 when the session snapshot read itself fails", async () => {
    await loadViewer();
    await loadLaunchFour();
    await database.bridgeGroup();
    const res = await call({ init: asAdmin(), sql: failing(database, /admin_session_snapshot/) });
    expect(res.status).toBe(503);
    expect(JSON.parse(res.text)).toEqual(envelope(503, UNAVAILABLE));
  });

  it("answers the 500 envelope when the countries SELECT fails", async () => {
    await loadViewer();
    await loadLaunchFour();
    await database.bridgeGroup();
    const res = await call({ init: asAdmin(), sql: failing(database, /FROM app_config\.countries/) });
    expect(res.status).toBe(500);
    expect(JSON.parse(res.text)).toEqual(envelope(500, "Internal server error"));
    expect(Object.keys(JSON.parse(res.text))).toEqual(ENVELOPE_KEYS);
  });
});

describe("values the bridge keeps in the extras (customer-api README gap 8; admin-api README gap 14, closed in W1 S4a)", () => {
  it("W4: an Int32 iso2 answers 503: Nest prints \"5\" first, a place the port cannot compute from the text column", async () => {
    await database.load("countries", full(hex(0xa4), "TH"), full(hex(0xe5), new Int32(5)));
    await expect(listCountries(database.sql)).rejects.toMatchObject({
      status: 503,
      message: "Service Unavailable",
      logDetail: "countries_unportable iso2-held",
    });
  });

  it("W5: a BSON symbol name prints \"Thai\", as Nest prints it", async () => {
    await database.load("countries", full(hex(0xa4), "TH", { name: new BSONSymbol("Thai") }));
    const { countries } = await listCountries(database.sql);
    expect(countries[0]!.name).toBe("Thai");
  });

  it("W6: a BSON symbol locale is kept as \"en\", as Nest keeps it", async () => {
    await database.load("countries", full(hex(0xa4), "TH", { locale_ids: [new BSONSymbol("en"), "th"] }));
    const { countries } = await listCountries(database.sql);
    expect(countries[0]!.locale_ids).toEqual(["en", "th"]);
  });

  it("answers W4's 503 through the admin pipeline in the filter's envelope, and logs the reason code only", async () => {
    await loadViewer();
    await database.load("countries", full(hex(0xa4), "TH"), full(hex(0xe5), new Int32(5)));
    await database.bridgeGroup();
    const res = await call({ init: asAdmin() });
    expect(res.status).toBe(503);
    expect(JSON.parse(res.text)).toEqual(envelope(503, "Service Unavailable"));
    expect(Object.keys(JSON.parse(res.text))).toEqual(ENVELOPE_KEYS);
    expect(vi.mocked(console.error).mock.calls.map((line) => line.join(" "))).toEqual([`GET ${ADMIN_PATH} → 503: countries_unportable iso2-held`]);
  });
});
