// W1 S2 op 9 over HTTP, through the admin pipeline and createAdminApp: the
// router's decode, the guards, scope before the market, the registry and the
// set reads, the freshness gate, the envelope, ETag and HEAD, and the pinned
// gaps of §11. Each test starts from a fresh PGlite database with the sixteen
// identities of the golden suite and the sea region, so no test reads
// another's rows.
import { createRequire } from "node:module";

import { buildIso3166CountrySeed } from "@gogocash/contracts";
import { BSON, BSONRegExp, BSONSymbol, Int32, ObjectId } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GoldenAdminAuth } from "../../../packages/api-contract-golden/src/index.ts";
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  ADMIN_FORBIDDEN,
  ADMIN_SESSION_UNAVAILABLE,
  ADMIN_TOKEN_NOT_FOUND,
} from "../../../packages/workers-kernel/src/index.ts";
import { lazySqlClient, type SqlClient, type SqlParam } from "../../../packages/workers-kernel/src/sql.ts";
import { ADMIN_CMS_MARKET_REQUIRED_MESSAGE, adminFloatingWidgetRoute } from "../src/w1/floating-widget.ts";
import { bearer, callAdmin, type AdminCall } from "./support/admin-kit.ts";
import { adminDatabase, type AdminDatabase } from "./support/database.ts";

const etag = createRequire(import.meta.url)("etag") as (body: Buffer, options: { weak: boolean }) => string;

const NOW_MS = Date.parse("2026-10-01T03:04:05.678Z");
const JSON_TYPE = "application/json; charset=utf-8";
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const INTERNAL = "Internal server error";
const TH_PATH = "/admin/floating-widget/TH";

const AT = new Date("2026-09-30T00:00:00.000Z");
const START = new Date("2026-10-01T00:00:00.000Z");
const END = new Date("2026-10-08T00:00:00.000Z");
const STATIC = "https://media.gogocash.co/floating-widget/";
const ANIMATED = "https://media.gogocash.co/floating-widget-animated/";

/** The sixteen identities of the golden suite, by the plan's §9.1 names. */
const id = (n: number) => `64f0c0ffee0000000000a0${n.toString(16).padStart(2, "0")}`;
const ID = {
  hq: id(1),
  superadmin: id(2),
  nullScope: id(3),
  unknownKind: id(4),
  miscasedKind: id(5),
  stringScope: id(6),
  vnSupport: id(7),
  normEditor: id(8),
  seaAccountant: id(9),
  nowhereViewer: id(10),
  emptyViewer: id(11),
  globalViewer: id(12),
  customBanner: id(13),
  customNoBanner: id(14),
  ghost: id(15),
  nullRole: id(16),
} as const;
/** No useradmins row has this id. */
const NO_ROW = "64f0c0ffee0000000000a0ee";

const IDENTITIES: Array<[string, Record<string, unknown>]> = [
  [ID.hq, { role: "viewer", scope: { kind: "hq" } }],
  [ID.superadmin, { role: "superadmin" }],
  [ID.nullScope, { role: "viewer", scope: null }],
  [ID.unknownKind, { role: "viewer", scope: { kind: "continent", countryCodes: ["VN"] } }],
  [ID.miscasedKind, { role: "viewer", scope: { kind: "Country", countryCodes: ["VN"] } }],
  [ID.stringScope, { role: "viewer", scope: "country" }],
  [ID.vnSupport, { role: "support", scope: { kind: "country", countryCodes: ["VN"] } }],
  [ID.normEditor, { role: "editor", scope: { kind: "country", countryCodes: ["th", " Vietnam ", "XX", 5] } }],
  [ID.seaAccountant, { role: "accountant", scope: { kind: "region", regionIds: [" sea ", 7] } }],
  [ID.nowhereViewer, { role: "viewer", scope: { kind: "region", regionIds: ["nowhere"] } }],
  [ID.emptyViewer, { role: "viewer", scope: { kind: "country", countryCodes: [] } }],
  [ID.globalViewer, { role: "viewer", scope: { kind: "country", countryCodes: ["GLOBAL"] } }],
  [ID.customBanner, { role: "banner_reader", scope: { kind: "country", countryCodes: ["VN"] } }],
  [ID.customNoBanner, { role: "brand_reader" }],
  [ID.ghost, { role: "ghost-role" }],
  [ID.nullRole, { role: null, scope: { kind: "country", countryCodes: ["TH"] } }],
];

const admin = (idHex: string, fields: Record<string, unknown>): Record<string, unknown> => ({
  _id: new ObjectId(idHex),
  email: `admin-${idHex}@example.test`,
  password: "synthetic-not-a-hash",
  username: `admin-${idHex}`,
  session_version: new Int32(0),
  ...fields,
});

const SEA = {
  _id: new ObjectId("64f0c0ffee0000000000e001"),
  slug: "sea",
  label: "Southeast Asia",
  countryCodes: ["TH", "VN", "PH", "LA"],
};
const BANNER_ROLE = {
  _id: new ObjectId("64f0c0ffee0000000000d001"),
  roleId: "banner_reader",
  system: false,
  permissions: ["banner:view"],
};
const BRAND_ROLE = {
  _id: new ObjectId("64f0c0ffee0000000000d002"),
  roleId: "brand_reader",
  system: false,
  permissions: ["brands:view"],
};

let oid = 0;
/** A distinct, fixed ObjectId for every document a test writes. */
const nextId = () => new ObjectId(`64f0c0ffee0000000000${(++oid).toString(16).padStart(4, "0")}`);

/** A set document as FloatingWidgetService.replaceSet writes it. */
const set = (key: string, widgets: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  _id: nextId(),
  key,
  market: key,
  widgets,
  createdAt: AT,
  updatedAt: AT,
  __v: 0,
  ...extra,
});

/** A stored widget row as toStoredFloatingWidget writes it. */
const widget = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  widget_id: "fw-songkran",
  appearance: { size: 64, shape: "circle", corner: "bottom-right" },
  enabled: true,
  priority: 10,
  label: "Songkran quest",
  image_static_url: `${STATIC}1700000000000-bubble.webp`,
  image_animated_url: null,
  motion: "bob",
  link_kind: "app",
  link: "quest",
  starts_at: START,
  ends_at: END,
  ...over,
});

/** The 3-row TH set of the order test: stored order, a disabled row, an expired row. */
const P10 = [
  widget({
    widget_id: "fw-low",
    enabled: true,
    priority: 10,
    label: "Low",
    image_static_url: `${STATIC}low.webp`,
    image_animated_url: null,
    motion: "none",
    link_kind: "app",
    link: "quest",
  }),
  widget({
    widget_id: "fw-high",
    enabled: false,
    priority: 90,
    label: "High",
    image_static_url: `${STATIC}high.webp`,
    image_animated_url: `${ANIMATED}high.webp`,
    motion: "pulse",
    link_kind: "external",
    link: "https://example.com/high",
  }),
  widget({
    widget_id: "fw-mid",
    enabled: true,
    priority: 50,
    label: "Mid",
    image_static_url: `${STATIC}mid.webp`,
    image_animated_url: null,
    motion: "wiggle",
    link_kind: "app",
    link: "wallet",
    starts_at: new Date("2026-09-01T00:00:00.000Z"),
    ends_at: new Date("2026-09-08T00:00:00.000Z"),
  }),
];

/** The literal body Nest answers for P10: stored order, every row, nothing dropped. */
const P10_ROWS_JSON = [
  '{"widgetId":"fw-low","appearance":{"size":64,"shape":"circle","corner":"bottom-right"},"enabled":true,"priority":10,"label":"Low","imageStaticUrl":"https://media.gogocash.co/floating-widget/low.webp","imageAnimatedUrl":null,"motion":"none","link":{"kind":"app","destination":"quest"},"startsAt":"2026-10-01T00:00:00.000Z","endsAt":"2026-10-08T00:00:00.000Z"}',
  '{"widgetId":"fw-high","appearance":{"size":64,"shape":"circle","corner":"bottom-right"},"enabled":false,"priority":90,"label":"High","imageStaticUrl":"https://media.gogocash.co/floating-widget/high.webp","imageAnimatedUrl":"https://media.gogocash.co/floating-widget-animated/high.webp","motion":"pulse","link":{"kind":"external","url":"https://example.com/high"},"startsAt":"2026-10-01T00:00:00.000Z","endsAt":"2026-10-08T00:00:00.000Z"}',
  '{"widgetId":"fw-mid","appearance":{"size":64,"shape":"circle","corner":"bottom-right"},"enabled":true,"priority":50,"label":"Mid","imageStaticUrl":"https://media.gogocash.co/floating-widget/mid.webp","imageAnimatedUrl":null,"motion":"wiggle","link":{"kind":"app","destination":"wallet"},"startsAt":"2026-09-01T00:00:00.000Z","endsAt":"2026-09-08T00:00:00.000Z"}',
];
const P10_TEXT = `{"market":"TH","widgets":[${P10_ROWS_JSON.join(",")}]}`;
const EMPTY_TH = '{"market":"TH","widgets":[]}';

let database: AdminDatabase;

beforeEach(async () => {
  database = await adminDatabase();
  for (const [idHex, fields] of IDENTITIES) await database.load("useradmins", admin(idHex, fields));
  await database.load("admin_roles", BANNER_ROLE, BRAND_ROLE);
  await database.load("admin_regions", SEA);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
}, 60_000);

afterEach(async () => {
  vi.restoreAllMocks();
  await database.close();
});

/** Every country the ISO-3166 seed names, as the boot seed writes them (no Intl at read time). */
async function loadIsoRegistry(): Promise<void> {
  await database.load(
    "countries",
    ...buildIso3166CountrySeed().map((country) => ({ _id: nextId(), iso2: country.iso2, name: country.name, timezone: country.timezone })),
  );
}

interface Send {
  readonly path: string;
  /** The token's claims; null sends no Authorization header. */
  readonly auth?: GoldenAdminAuth | null;
  readonly init?: RequestInit;
  readonly env?: Readonly<Record<string, string>>;
  readonly sql?: SqlClient;
}

/** One request through createAdminApp with the op's route, signed as `auth` (HQ by default). */
async function send({ path, auth = { sub: ID.hq }, init = {}, env, sql }: Send): Promise<AdminCall> {
  const headers = new Headers(init.headers);
  if (auth !== null) for (const [name, value] of Object.entries(bearer(auth, NOW_MS))) headers.set(name, value);
  return callAdmin({
    routes: [adminFloatingWidgetRoute],
    sql: sql ?? database.sql,
    nowMs: NOW_MS,
    path,
    init: { ...init, headers },
    env,
  });
}

/** A request after a fresh bridge group, so the freshness gate is open. */
async function get(path: string, auth: GoldenAdminAuth | null = { sub: ID.hq }, init: RequestInit = {}): Promise<AdminCall> {
  await database.bridgeGroup();
  return send({ path, auth, init });
}

/** The envelope { statusCode, message, timestamp, path }, its timestamp checked and pinned. */
function expectEnvelope(response: AdminCall, status: number, message: string, path: string): void {
  expect({ path, status: response.status }).toEqual({ path, status });
  expect(response.headers.get("content-type")).toBe(JSON_TYPE);
  const body = JSON.parse(response.text) as { timestamp: string };
  expect(Object.keys(body)).toEqual(["statusCode", "message", "timestamp", "path"]);
  expect(body.timestamp).toMatch(ISO);
  expect(response.text).toBe(JSON.stringify({ statusCode: status, message, timestamp: body.timestamp, path }));
}

/** database.sql with one table's reads refused, as a dropped read is. */
function failingOn(table: string): SqlClient {
  const sql = {
    query: (text: string, params?: readonly SqlParam[]) =>
      text.includes(table) ? Promise.reject(new Error(`${table}: read refused`)) : database.sql.query(text, params),
  };
  return sql as unknown as SqlClient;
}

/** The statements issued since `before`, that read the registry and the set. */
function readsSince(before: number): { registry: number; sets: number } {
  const issued = database.sql.statements.slice(before);
  return {
    registry: issued.filter((text) => text.includes("app_config.countries")).length,
    sets: issued.filter((text) => text.includes("app_config.floating_widget_sets")).length,
  };
}

describe("GET /admin/floating-widget/{market} through the admin pipeline", () => {
  it("H1: an HQ viewer's TH set answers Nest's body, with the content type, no Cache-Control and the weak ETag", async () => {
    await database.load("floating_widget_sets", set("TH", P10));
    const response = await get(TH_PATH);
    expect(response.status).toBe(200);
    expect(response.text).toBe(P10_TEXT);
    expect(response.headers.get("content-type")).toBe(JSON_TYPE);
    expect(response.headers.get("cache-control")).toBeNull();
    expect(response.headers.get("etag")).toBe(etag(Buffer.from(response.text), { weak: true }));
  });

  it("H2: an empty table answers no widgets, and so does a registered market with no set", async () => {
    const th = await get(TH_PATH);
    expect({ status: th.status, text: th.text }).toEqual({ status: 200, text: EMPTY_TH });
    await loadIsoRegistry();
    const us = await get("/admin/floating-widget/US");
    expect({ status: us.status, text: us.text }).toEqual({ status: 200, text: '{"market":"US","widgets":[]}' });
  });

  it("H3: the market is canonicalised: trimmed, upper-cased, a ligature's ISO-2, a trailing slash, a case-insensitive literal", async () => {
    await loadIsoRegistry();
    const cases: Array<[string, string]> = [
      ["/admin/floating-widget/th", "TH"],
      ["/admin/floating-widget/%20vN%20", "VN"],
      ["/admin/floating-widget/T%48", "TH"],
      ["/admin/floating-widget/%EF%AC%86", "ST"],
      ["/admin/floating-widget/VN/", "VN"],
      ["/ADMIN/FLOATING-WIDGET/vn", "VN"],
    ];
    for (const [path, market] of cases) {
      const response = await get(path);
      const body = response.status === 200 ? (JSON.parse(response.text) as { market: string }) : null;
      expect({ path, status: response.status, market: body?.market }).toEqual({ path, status: 200, market });
    }
  });

  it("H4: a malformed or unregistered market is a 400 with the raw path, its query values redacted", async () => {
    await loadIsoRegistry();
    const cases: Array<[string, string]> = [
      ["/admin/floating-widget/THA", "/admin/floating-widget/THA"],
      ["/admin/floating-widget/%20", "/admin/floating-widget/%20"],
      ["/admin/floating-widget/T%2FH", "/admin/floating-widget/T%2FH"],
      ["/admin/floating-widget/media", "/admin/floating-widget/media"],
      ["/admin/floating-widget/ZZ", "/admin/floating-widget/ZZ"],
      ["/admin/floating-widget/ZZ?token=abc&x", "/admin/floating-widget/ZZ?token=[redacted]&x=[redacted]"],
    ];
    for (const [path, echoed] of cases) {
      expectEnvelope(await get(path), 400, ADMIN_CMS_MARKET_REQUIRED_MESSAGE, echoed);
    }
  });

  it("H5: an undecodable market is the router's 400, before any guard or statement, with or without a token", async () => {
    for (const auth of [{ sub: ID.hq }, null]) {
      const before = database.sql.statements.length;
      expectEnvelope(await get("/admin/floating-widget/%E0", auth), 400, "Failed to decode param '%E0'", "/admin/floating-widget/%E0");
      expect(database.sql.statements.length).toBe(before);
    }
  });

  it("H6: a scope refusal is a 403 (the kernel's exception keeps its status), and an unregistered market a 400, the registry read first", async () => {
    const vn = { sub: ID.vnSupport };
    expectEnvelope(await get(TH_PATH, vn), 403, ADMIN_GEO_OUT_OF_SCOPE, TH_PATH);
    expectEnvelope(await get("/admin/floating-widget/ZZ", vn), 400, ADMIN_CMS_MARKET_REQUIRED_MESSAGE, "/admin/floating-widget/ZZ");
  });

  it("H7: a malformed market reads nothing, an out-of-scope market reads the registry only, an in-scope market reads both", async () => {
    const vn = { sub: ID.vnSupport };
    let before = database.sql.statements.length;
    await get("/admin/floating-widget/THA", vn);
    expect(readsSince(before)).toEqual({ registry: 0, sets: 0 });
    before = database.sql.statements.length;
    await get(TH_PATH, vn);
    expect(readsSince(before)).toEqual({ registry: 1, sets: 0 });
    before = database.sql.statements.length;
    await get("/admin/floating-widget/VN", vn);
    expect(readsSince(before)).toEqual({ registry: 1, sets: 1 });
  });

  it("H8: a registry read that rejects is a 500 for TH with no set read; THA is still a 400", async () => {
    await database.bridgeGroup();
    const failing = failingOn("app_config.countries");
    const before = database.sql.statements.length;
    expectEnvelope(await send({ path: TH_PATH, sql: failing }), 500, INTERNAL, TH_PATH);
    expect(readsSince(before).sets).toBe(0);
    expectEnvelope(
      await send({ path: "/admin/floating-widget/THA", sql: failing }),
      400,
      ADMIN_CMS_MARKET_REQUIRED_MESSAGE,
      "/admin/floating-widget/THA",
    );
  });

  it("H9: a set read that rejects is a 500 envelope, with the path", async () => {
    await database.bridgeGroup();
    expectEnvelope(await send({ path: TH_PATH, sql: failingOn("app_config.floating_widget_sets") }), 500, INTERNAL, TH_PATH);
  });

  it("H10: with no registry rows the seed decides; with only VN, TH is refused; a row the driver refuses is a 500", async () => {
    expectEnvelope(await get("/admin/floating-widget/US"), 400, ADMIN_CMS_MARKET_REQUIRED_MESSAGE, "/admin/floating-widget/US");
    expect((await get("/admin/floating-widget/MM")).text).toBe('{"market":"MM","widgets":[]}');
    expect((await get(TH_PATH)).text).toBe(EMPTY_TH);

    await database.db.exec("DELETE FROM app_config.countries");
    await database.load("countries", { _id: nextId(), iso2: "VN", name: "VN", timezone: "UTC" });
    expectEnvelope(await get(TH_PATH), 400, ADMIN_CMS_MARKET_REQUIRED_MESSAGE, TH_PATH);
    expect((await get("/admin/floating-widget/VN")).text).toBe('{"market":"VN","widgets":[]}');

    await database.load("countries", { _id: nextId(), iso2: "KH", name: new BSONRegExp("(", ""), timezone: "UTC" });
    expectEnvelope(await get(TH_PATH), 500, INTERNAL, TH_PATH);
    expectEnvelope(await get("/admin/floating-widget/THA"), 400, ADMIN_CMS_MARKET_REQUIRED_MESSAGE, "/admin/floating-widget/THA");
  });

  it("H11: each identity's scope against TH, VN, SG, ZZ and THA, with the ISO-249 registry and the sea region", async () => {
    await loadIsoRegistry();
    const HQ_ROW = [200, 200, 200, 400, 400];
    const ROWS: Array<[string, number[]]> = [
      [ID.hq, HQ_ROW],
      [ID.superadmin, HQ_ROW],
      [ID.nullScope, HQ_ROW],
      [ID.unknownKind, HQ_ROW],
      [ID.miscasedKind, HQ_ROW],
      [ID.stringScope, HQ_ROW],
      [ID.vnSupport, [403, 200, 403, 400, 400]],
      [ID.normEditor, [200, 200, 403, 400, 400]],
      [ID.seaAccountant, [200, 200, 403, 400, 400]],
      [ID.nowhereViewer, [403, 403, 403, 400, 400]],
      [ID.emptyViewer, [403, 403, 403, 400, 400]],
      [ID.globalViewer, [403, 403, 403, 400, 400]],
    ];
    const MARKETS = ["TH", "VN", "SG", "ZZ", "THA"];
    const mismatches: unknown[] = [];
    for (const [idHex, expected] of ROWS) {
      for (const [index, market] of MARKETS.entries()) {
        const response = await get(`/admin/floating-widget/${market}`, { sub: idHex });
        if (response.status !== expected[index]) {
          mismatches.push({ identity: idHex, market, status: response.status, expected: expected[index] });
        }
      }
    }
    expect(mismatches).toEqual([]);
  }, 120_000);

  it("H12: a region row decides the sea accountant's markets; an empty table falls back to the compiled sea; a row without countryCodes is a 500 for everyone", async () => {
    const sea = { sub: ID.seaAccountant };
    await database.clear("app_config.admin_regions");
    await database.load("admin_regions", { ...SEA, countryCodes: ["SG"] });
    expectEnvelope(await get(TH_PATH, sea), 403, ADMIN_GEO_OUT_OF_SCOPE, TH_PATH);
    expect((await get("/admin/floating-widget/SG", sea)).status).toBe(200);

    await database.clear("app_config.admin_regions");
    expect((await get(TH_PATH, sea)).status).toBe(200);
    expectEnvelope(await get("/admin/floating-widget/SG", sea), 403, ADMIN_GEO_OUT_OF_SCOPE, "/admin/floating-widget/SG");

    await database.load("admin_regions", SEA, { _id: new ObjectId("64f0c0ffee0000000000e002"), slug: "apac", label: "APAC" });
    for (const auth of [{ sub: ID.hq }, sea]) {
      for (const path of [TH_PATH, "/admin/floating-widget/THA"]) {
        expectEnvelope(await get(path, auth), 500, INTERNAL, path);
      }
    }
  });

  it("H13: the guards: no token is a 401; a custom role needs banner:view; a null role is viewer; a role with no row is refused", async () => {
    expectEnvelope(await get(TH_PATH, null), 401, ADMIN_TOKEN_NOT_FOUND, TH_PATH);
    expect((await get("/admin/floating-widget/VN", { sub: ID.customBanner })).status).toBe(200);
    expectEnvelope(await get(TH_PATH, { sub: ID.customBanner }), 403, ADMIN_GEO_OUT_OF_SCOPE, TH_PATH);
    expectEnvelope(await get(TH_PATH, { sub: ID.customNoBanner }), 403, ADMIN_FORBIDDEN, TH_PATH);
    expectEnvelope(await get(TH_PATH, { sub: ID.ghost }), 403, ADMIN_FORBIDDEN, TH_PATH);
    expect((await get(TH_PATH, { sub: ID.nullRole })).status).toBe(200);
    expectEnvelope(await get("/admin/floating-widget/VN", { sub: ID.nullRole }), 403, ADMIN_GEO_OUT_OF_SCOPE, "/admin/floating-widget/VN");
  });

  it("H14: a stale bridge is a 503 before the registry or the set is read", async () => {
    await database.bridgeGroup(60);
    const before = database.sql.statements.length;
    expectEnvelope(await send({ path: TH_PATH }), 503, ADMIN_SESSION_UNAVAILABLE, TH_PATH);
    expect(readsSince(before)).toEqual({ registry: 0, sets: 0 });
  });

  it("H15: a database that refuses the connection is a 503 from the auth read", async () => {
    const refused = lazySqlClient({
      connect: () => Promise.reject(new Error("refused")),
      query: async () => ({ rows: [] }),
    });
    expectEnvelope(await send({ path: TH_PATH, sql: refused }), 503, ADMIN_SESSION_UNAVAILABLE, TH_PATH);
  });

  it("H16: the query string is ignored", async () => {
    await database.load("floating_widget_sets", set("TH", P10));
    const response = await get(`${TH_PATH}?market=VN&x=1&x=2&__proto__=1`);
    expect(response.status).toBe(200);
    expect(response.text).toBe(P10_TEXT);
  });

  it("H17: HEAD answers the GET's headers with no body; a matching If-None-Match is 304, unless Cache-Control says no-cache", async () => {
    await database.load("floating_widget_sets", set("TH", P10));
    const full = await get(TH_PATH);
    const tag = full.headers.get("etag");
    expect(tag).not.toBeNull();
    const head = await get(TH_PATH, { sub: ID.hq }, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.text).toBe("");
    expect(head.headers.get("etag")).toBe(tag);
    expect(head.headers.get("content-length")).toBe(String(new TextEncoder().encode(full.text).length));
    const notModified = await get(TH_PATH, { sub: ID.hq }, { headers: { "if-none-match": tag ?? "" } });
    expect(notModified.status).toBe(304);
    expect(notModified.text).toBe("");
    expect(notModified.headers.get("etag")).toBe(tag);
    const revalidated = await get(TH_PATH, { sub: ID.hq }, { headers: { "if-none-match": tag ?? "", "cache-control": "no-cache" } });
    expect(revalidated.status).toBe(200);
  });

  it("H18: paths that match no route are 404 before any guard", async () => {
    for (const path of ["/admin/floating-widget/", "/admin/floating-widget/TH//", "/admin/floating%2Dwidget/TH"]) {
      const response = await get(path, null);
      expect(response.status).toBe(404);
      expect(response.text).toContain(`Cannot GET ${path}`);
    }
  });

  it("H19: FLOATING_WIDGET_ENABLED does not gate the route", async () => {
    await database.load("floating_widget_sets", set("TH", P10));
    await database.bridgeGroup();
    for (const env of [undefined, { FLOATING_WIDGET_ENABLED: "0" }, { FLOATING_WIDGET_ENABLED: "1" }]) {
      const response = await send({ path: TH_PATH, env });
      expect({ env, status: response.status, text: response.text }).toEqual({ env, status: 200, text: P10_TEXT });
    }
  });

  it("H20: pinned gaps (§11): a key the port does not match is not found; a root DBRef-shaped document is read by its fields", async () => {
    // Gap 1: the key held as a Symbol, or as an array, is held in the extras, so the port finds no TH set.
    await database.load("floating_widget_sets", { ...set("TH", P10), key: new BSONSymbol("TH") });
    expect((await get(TH_PATH)).text).toBe(EMPTY_TH);
    await database.db.exec("DELETE FROM app_config.floating_widget_sets");
    await database.load("floating_widget_sets", { ...set("TH", P10), key: ["TH"] });
    expect((await get(TH_PATH)).text).toBe(EMPTY_TH);
    // Gap 2: a root document shaped like a DBRef. The driver hands Nest a DBRef, so Nest answers no widgets; the port reads the fields.
    await database.db.exec("DELETE FROM app_config.floating_widget_sets");
    await database.load(
      "floating_widget_sets",
      BSON.serialize({ _id: nextId(), $ref: "floating_widget_sets", $id: nextId(), key: "TH", widgets: P10 }),
    );
    expect((await get(TH_PATH)).text).toBe(P10_TEXT);
  });
});
