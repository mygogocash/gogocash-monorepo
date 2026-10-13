import { readFileSync } from "node:fs";

import { BSON, BSONSymbol, Int32, ObjectId } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SqlClient, SqlParam } from "../../../packages/workers-kernel/src/sql.ts";
import { adminAuthProviderAvailabilityReadRoute } from "../src/w1/auth-provider-availability.ts";
import { bearer, callAdmin } from "./support/admin-kit.ts";
import { adminDatabase, type AdminDatabase } from "./support/database.ts";

// GET /admin/auth-provider-availability on the Worker's own route (W1 S2 op 5),
// over the bridge's rows on PGlite. The golden replay holds Nest's answers; these
// cases hold what a recording cannot express (README §7.2): a failed matrix read,
// a stale bridge, a Postgres UPDATE, the raw BSON corpus of lean(), and the
// Nest source pins this port copies.

const NOW_MS = Date.parse("2026-10-01T03:04:05.678Z");
const AT = new Date(NOW_MS);
const PATH = "/admin/auth-provider-availability";
const MATRIX_FROM = "FROM app_config.auth_provider_availability";
const ROUTE = [adminAuthProviderAvailabilityReadRoute];

// The answers of the golden data sets (D1 unless named).
const BASE1 = '{"ios":{"apple":true,"google":true},"android":{"google":true}}';
const TH1 = '{"ios":{"apple":true,"google":false,"line":true},"android":{"google":true},"web":{"line":true}}';
const TH1_ETAG = 'W/"5f-B4LsOF4HP+uEtz1h8E7gv0+Z/l4"';
const VN1 = '{"ios":{"apple":false,"google":true},"android":{"google":true}}';
const BASE2 = '{"android":{"google":false},"ios":{"apple":true,"google":true},"web":{"line":false},"miniapp":{"telegram":true}}';
const EMPTY = "{}";

type Doc = Record<string, unknown> | Uint8Array;

/** The bridge's database for the test in hand (set by beforeEach). */
let database: AdminDatabase;

/** The row id the plan writes as 66f000000000000000000011 for n = 11: the digits of n, not their hex value. */
function oid(n: number): ObjectId {
  return new ObjectId(`66f00000${String(n).padStart(16, "0")}`);
}

/** One admin decision as the Nest writer stores it (market absent = base). */
function cell(n: number, fields: Record<string, unknown>): Doc {
  return { _id: oid(n), ...fields, updated_at: AT, updated_by: "admin-1" };
}

/** A useradmins row as the bridge writes it: a viewer at session_version 0, unless `fields` says otherwise. */
function admin(idHex: string, fields: Record<string, unknown> = {}): Doc {
  return {
    _id: new ObjectId(idHex),
    email: `${idHex}@example.test`,
    password: "synthetic-not-a-hash",
    username: `admin-${idHex.slice(-2)}`,
    role: "viewer",
    session_version: new Int32(0),
    ...fields,
  };
}

const HQ = "64f0c0ffee0000000000a001";
const TH = "64f0c0ffee0000000000a006";
const VNTH = "64f0c0ffee0000000000a007";
const C_EMPTY = "64f0c0ffee0000000000a011";
const C_DATE = "64f0c0ffee0000000000a014";
const GHOST = "64f0c0ffee0000000000a034";

const hqAdmin = () => admin(HQ, { scope: { kind: "hq" } });
const thAdmin = () => admin(TH, { scope: { kind: "country", countryCodes: ["TH"] } });
const vnthAdmin = () => admin(VNTH, { scope: { kind: "country", countryCodes: ["vn", "TH"] } });
const cEmptyAdmin = () => admin(C_EMPTY, { scope: { kind: "country", countryCodes: [] } });
const ghostAdmin = () => admin(GHOST, { role: "ghost-role", scope: { kind: "hq" } });

/** The boot region: the compiled SEA's countries, as admin_regions holds it after boot. */
const SEA_BOOT = { _id: new ObjectId("66f0000000000000000000a1"), slug: "sea", label: "Southeast Asia", countryCodes: ["TH", "VN", "PH", "LA"] };
/** A region whose country list is null: spreading it throws. */
const BROKEN = { _id: new ObjectId("66f0000000000000000000a2"), slug: "broken", countryCodes: null };

/** D1: the seven decisions of the golden data set (the base, a TH overlay and a VN overlay). */
function d1(): Doc[] {
  return [
    cell(1, { platform: "web", provider: "line", market: "TH", enabled: true }),
    cell(2, { platform: "ios", provider: "apple", enabled: true }),
    cell(3, { platform: "ios", provider: "google", market: null, enabled: true }),
    cell(4, { platform: "android", provider: "google", enabled: true }),
    cell(5, { platform: "ios", provider: "line", market: "TH", enabled: true }),
    cell(6, { platform: "ios", provider: "google", market: "TH", enabled: false }),
    cell(7, { platform: "ios", provider: "apple", market: "VN", enabled: false }),
  ];
}

/** D2: the seven decisions with the …11 row enabled, before the Postgres UPDATE that disables it. */
function d2(): Doc[] {
  return [
    cell(11, { platform: "android", provider: "google", enabled: true }),
    cell(12, { platform: "ios", provider: "apple", enabled: true }),
    cell(13, { platform: "web", provider: "line", enabled: false }),
    cell(14, { platform: "ios", provider: "google", enabled: true }),
    cell(15, { platform: "ios", provider: "apple", market: "TH", enabled: true }),
    cell(16, { platform: "ios", provider: "apple", market: " th", enabled: false }),
    cell(17, { platform: "miniapp", provider: "telegram", market: "VNM", enabled: true }),
  ];
}

/** A BSON element (type, name, value) cut from a one-field document. */
function element(name: string, value: unknown): Uint8Array {
  const bytes = BSON.serialize({ [name]: value });
  return bytes.subarray(4, bytes.length - 1);
}

/** An element built by hand: a type byte, a name and raw value bytes, UTF-8 or not. */
function rawElement(type: number, name: string | readonly number[], value: Uint8Array | readonly number[]): Uint8Array {
  const nameBytes = typeof name === "string" ? new TextEncoder().encode(name) : Uint8Array.from(name);
  const out = new Uint8Array(nameBytes.length + 2 + value.length);
  out[0] = type;
  out.set(nameBytes, 1);
  out.set(value, nameBytes.length + 2);
  return out;
}

/** A document of these elements, in this order. Duplicate names are allowed, which no JS object can hold. */
function documentOf(...elements: Uint8Array[]): Uint8Array {
  const size = 4 + elements.reduce((total, part) => total + part.length, 0) + 1;
  const out = new Uint8Array(size);
  new DataView(out.buffer).setInt32(0, size, true);
  let at = 4;
  for (const part of elements) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** A BSON string body (int32 length, the bytes, NUL), from raw bytes that need not be UTF-8. */
function stringBody(bytes: readonly number[]): number[] {
  const length = bytes.length + 1;
  return [length & 0xff, (length >> 8) & 0xff, (length >> 16) & 0xff, length >>> 24, ...bytes, 0];
}

/** "ios" followed by a byte that is never valid UTF-8. */
const NOT_UTF8 = [0x69, 0x6f, 0x73, 0xff];

/** A raw decision: _id, the given elements, then the writer's audit fields. */
const doc = (n: number, ...elements: Uint8Array[]) =>
  documentOf(element("_id", oid(n)), ...elements, element("updated_at", AT), element("updated_by", "admin-1"));

/** Writes the bridge's rows and the admins, then one bridge group `bridgeSecondsAgo` behind the clock. */
async function seed(options: {
  readonly admins: readonly Doc[];
  readonly cells?: readonly Doc[];
  readonly regions?: readonly Doc[];
  readonly bridgeSecondsAgo?: number;
}): Promise<void> {
  await database.load("admin_regions", ...(options.regions ?? [SEA_BOOT]));
  await database.load("auth_provider_availability", ...(options.cells ?? []));
  await database.load("useradmins", ...options.admins);
  await database.bridgeGroup(options.bridgeSecondsAgo ?? 0);
}

type Extra = { readonly method?: string; readonly headers?: Record<string, string>; readonly sql?: SqlClient };

/** One request through the route, as the admin `idHex`, minted at NOW_MS. */
function get(idHex: string, query = "", extra: Extra = {}) {
  return callAdmin({
    routes: ROUTE,
    sql: extra.sql ?? database.sql,
    nowMs: NOW_MS,
    path: `${PATH}${query}`,
    init: { method: extra.method ?? "GET", headers: { ...bearer({ sub: idHex }, NOW_MS), ...extra.headers } },
  });
}

/** The statements that read the matrix table. */
function matrixReads(): string[] {
  return database.sql.statements.filter((text) => text.includes(MATRIX_FROM));
}

/** A database whose matrix read fails, as a dropped connection would: every other statement runs. */
function failingMatrix(): SqlClient {
  return {
    query<Row extends Record<string, unknown>>(text: string, params?: readonly SqlParam[]) {
      if (text.includes(MATRIX_FROM)) return Promise.reject(new Error("connect ECONNREFUSED db.internal:5432"));
      return database.sql.query<Row>(text, params);
    },
  };
}

// The Nest sources this port copies. A failing pin means Nest changed: re-plan, do not edit the pin.
function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

describe("op 5: the core and the Nest sources it copies", () => {
  it("U01: the core's SQL orders by id COLLATE \"C\" and promotes each BSON symbol with COALESCE", () => {
    const text = source("../../customer-api/src/w1/provider-availability.ts");
    expect(text).toMatch(/ORDER BY id COLLATE "C" ASC`/);
    for (const field of ["platform", "provider", "market"]) {
      expect(text).toContain(`COALESCE(${field}, _extra -> '${field}' ->> '$symbol') AS ${field}`);
    }
  });

  it("U14a: the controller reads the scope first and clamps the market, as this route does", () => {
    const text = source("../../api/src/auth-provider-availability/admin-auth-provider-availability.controller.ts");
    for (const pin of [
      "@Controller('admin/auth-provider-availability')",
      "@UseGuards(AuthAdminGuard, RolesGuard)",
      "@Roles('viewer')",
      "async read(@Query('market') market?: string, @Req() req?: Request) {",
      "if (isEmptyCountryAssignment(access.countrySet)) {",
      "const requested = market?.trim();",
      "if (!requested && !isHqCountrySet(access.countrySet)) {",
      "return this.availabilityService.getMatrix(access.countrySet[0]);",
      "const clamped = clampRequestedMarket(requested, access.countrySet);",
      "if (clamped.kind === 'empty') {",
      "clamped.kind === 'value' ? clamped.value : requested,",
    ]) {
      expect(text, pin).toContain(pin);
    }
  });

  it("U14b: the matrix service reads every row and keeps only BSON true", () => {
    const text = source("../../api/src/auth-provider-availability/auth-provider-availability.service.ts");
    expect(text).toContain("return (await this.entryModel.find().lean().exec()) as AvailabilityRow[];");
    expect(text).toContain("[row.provider]: row.enabled === true,");
  });

  it("U14c: the scope service reads the regions by slug, falls back to SEA, and spreads each country list", () => {
    const text = source("../../api/src/admin/scope/admin-scope.service.ts");
    for (const pin of [
      "const rows = await this.regionModel.find().sort({ slug: 1 }).lean().exec();",
      "if (rows.length === 0) return [SEA_ADMIN_REGION];",
      "countryCodes: [...row.countryCodes],",
      "if (user?.scope !== undefined) {",
    ]) {
      expect(text, pin).toContain(pin);
    }
  });
});

describe("op 5: GET /admin/auth-provider-availability on the Worker, over the bridge's rows", () => {
  beforeEach(async () => {
    database = await adminDatabase();
  }, 60_000);

  afterEach(async () => {
    vi.restoreAllMocks();
    await database.close();
  });

  it("U02: an empty assignment answers {} and reads no matrix row", async () => {
    await seed({ admins: [cEmptyAdmin()], cells: d1() });
    expect(await get(C_EMPTY)).toMatchObject({ status: 200, text: EMPTY });
    expect(matrixReads()).toEqual([]);
  });

  it("U03: a market outside a country's list answers {} and reads no matrix row", async () => {
    await seed({ admins: [thAdmin()], cells: d1() });
    expect(await get(TH, "?market=vn")).toMatchObject({ status: 200, text: EMPTY });
    expect(matrixReads()).toEqual([]);
  });

  it("U04: a country set answers its first country's matrix, in the resolved order, when no market is asked", async () => {
    await seed({ admins: [vnthAdmin()], cells: d1() });
    expect(await get(VNTH)).toMatchObject({ status: 200, text: VN1 });
  });

  it("U05: an unparsable or repeated market reads the base for HQ and nothing for a country", async () => {
    await seed({ admins: [hqAdmin(), thAdmin()], cells: d1() });
    expect((await get(HQ, "?market=THA")).text).toBe(BASE1);
    expect((await get(HQ, "?market=th&market=th")).text).toBe(BASE1);
    expect((await get(TH, "?market=th&market=th")).text).toBe(EMPTY);
  });

  it("U06: a failing matrix read is the 500 envelope for HQ, logged once; an empty assignment never reads it", async () => {
    await seed({ admins: [hqAdmin(), cEmptyAdmin()], cells: d1() });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sql = failingMatrix();
    const hq = await get(HQ, "?market=th", { sql });
    expect(hq.status).toBe(500);
    expect(JSON.parse(hq.text)).toMatchObject({ statusCode: 500, message: "Internal server error", path: `${PATH}?market=[redacted]` });
    expect(logged).toHaveBeenCalledTimes(1);
    expect(await get(C_EMPTY, "?market=th", { sql })).toMatchObject({ status: 200, text: EMPTY });
  });

  it("U07: a region that cannot be spread is a 500 for HQ, and a ghost role is a 403 before any scope read", async () => {
    await seed({ admins: [hqAdmin(), ghostAdmin()], cells: d1(), regions: [SEA_BOOT, BROKEN] });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await get(HQ)).toMatchObject({ status: 500 });
    const refused = await get(GHOST);
    expect(refused.status).toBe(403);
    expect(JSON.parse(refused.text)).toMatchObject({
      statusCode: 403,
      message: "You don't have permission for this action. Ask an administrator if you need access.",
      path: PATH,
    });
  });

  it("U08: a stale bridge answers the pipeline's 503 before any matrix statement", async () => {
    await seed({ admins: [hqAdmin()], cells: d1(), bridgeSecondsAgo: 60 });
    const stale = await get(HQ);
    expect(stale.status).toBe(503);
    expect(JSON.parse(stale.text)).toMatchObject({
      statusCode: 503,
      message: "Admin session verification is temporarily unavailable.",
      path: PATH,
    });
    expect(matrixReads()).toEqual([]);
  });

  it("U09: HEAD answers 200 with Content-Length 95 and no body, and the ETag then answers 304", async () => {
    await seed({ admins: [hqAdmin()], cells: d1() });
    const head = await get(HQ, "?market=th", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(head.headers.get("content-length")).toBe("95");
    expect(head.headers.get("etag")).toBe(TH1_ETAG);
    expect(head.text).toBe("");
    const fresh = await get(HQ, "?market=th", { headers: { "if-none-match": TH1_ETAG } });
    expect(fresh.status).toBe(304);
    expect(fresh.text).toBe("");
  });

  it("U10: the bridge's rows answer through the route, and an empty table answers {}", async () => {
    await seed({ admins: [hqAdmin(), vnthAdmin()], cells: d1() });
    expect((await get(HQ, "?market=th")).text).toBe(TH1);
    expect((await get(VNTH)).text).toBe(VN1);
    await database.db.exec("DELETE FROM app_config.auth_provider_availability");
    expect((await get(HQ)).text).toBe(EMPTY);
  });

  it("U11: a Postgres UPDATE moves the tuple, and ORDER BY id still lists the row where Mongo kept it", async () => {
    await seed({ admins: [hqAdmin()], cells: d2() });
    await database.db.exec("UPDATE app_config.auth_provider_availability SET enabled = false WHERE id = '66f000000000000000000011'");
    expect((await get(HQ)).text).toBe(BASE2);
  });

  it("U12a: a BSON symbol platform or provider reads as the string the driver promotes it to", async () => {
    await seed({
      admins: [hqAdmin()],
      cells: [
        cell(1, { platform: new BSONSymbol("android"), provider: "google", enabled: true }),
        cell(2, { platform: "ios", provider: new BSONSymbol("line"), market: new BSONSymbol("th"), enabled: true }),
        // A real subdocument spelled like the symbol wrapper is an object to Nest, not a string.
        cell(3, { platform: { $symbol: "web" }, provider: "line", enabled: true }),
      ],
    });
    expect((await get(HQ)).text).toBe('{"android":{"google":true}}');
    expect((await get(HQ, "?market=TH")).text).toBe('{"android":{"google":true},"ios":{"line":true}}');
  });

  it("U12b: a duplicated field reads as lean() does, the last occurrence winning", async () => {
    await seed({
      admins: [hqAdmin()],
      cells: [
        // enabled twice: false, then true.
        doc(1, element("platform", "ios"), element("provider", "apple"), element("enabled", false), element("enabled", true)),
        // platform twice: web, then ios.
        doc(2, element("platform", "web"), element("platform", "ios"), element("provider", "google"), element("enabled", true)),
        // provider twice, the last a BSON symbol, which the driver promotes.
        doc(3, element("platform", "ios"), element("provider", "line"), element("provider", new BSONSymbol("facebook")), element("enabled", true)),
        // platform twice, the last not a string: the row is dropped, not read as android.
        doc(4, element("platform", "android"), element("platform", new Int32(1)), element("provider", "google"), element("enabled", true)),
        // market twice: TH, then vn, so a VN overlay row.
        doc(5, element("platform", "ios"), element("provider", "apple"), element("market", "TH"), element("market", "vn"), element("enabled", false)),
        // enabled twice, the last a string: false.
        doc(6, element("platform", "web"), element("provider", "line"), element("enabled", true), element("enabled", "true")),
      ],
    });
    expect((await get(HQ)).text).toBe('{"ios":{"apple":true,"google":true,"facebook":true},"web":{"line":false}}');
    expect((await get(HQ, "?market=vn")).text).toBe('{"ios":{"apple":false,"google":true,"facebook":true},"web":{"line":false}}');
    expect((await get(HQ, "?market=TH")).text).toBe('{"ios":{"apple":true,"google":true,"facebook":true},"web":{"line":false}}');
  });

  it("U12c: a row whose root is shaped like a DBRef is dropped", async () => {
    await seed({
      admins: [hqAdmin()],
      cells: [
        { _id: oid(1), platform: "ios", provider: "google", enabled: true },
        { _id: oid(2), platform: "ios", provider: "apple", enabled: true, $ref: "auth_provider_availability", $id: 1 },
      ],
    });
    expect((await get(HQ)).text).toBe('{"ios":{"google":true}}');
    expect((await get(HQ, "?market=th")).text).toBe('{"ios":{"google":true}}');
  });

  it("U12d: a string the driver refuses anywhere makes the read the 500 envelope, with the path redacted", async () => {
    await seed({
      admins: [hqAdmin()],
      cells: [
        doc(1, element("platform", "android"), element("provider", "google"), element("enabled", true)),
        doc(2, element("platform", "ios"), element("provider", "apple"), element("enabled", true), rawElement(0x02, "note", stringBody(NOT_UTF8))),
      ],
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const broken = await get(HQ, "?market=th");
    expect(broken.status).toBe(500);
    expect(JSON.parse(broken.text)).toMatchObject({ statusCode: 500, message: "Internal server error", path: `${PATH}?market=[redacted]` });
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it("U16: a country code stored as a BSON date is filtered out, so the country set is VN (P2)", async () => {
    await seed({
      admins: [admin(C_DATE, { scope: { kind: "country", countryCodes: [new Date(0), "VN"] } })],
      cells: d1(),
    });
    expect(await get(C_DATE)).toMatchObject({ status: 200, text: VN1 });
  });
});
