import { readFileSync } from "node:fs";
import { createRequire, stripTypeScriptTypes } from "node:module";

import { BSON, BSONSymbol, Decimal128, Int32, ObjectId } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// GET /admin/landing-rails over HTTP, through the admin pipeline and the app,
// on PGlite (W1 S2 op 17, lanes 17a and 17b). Nest's answers for the 200s come
// from its own getLandingRails, evaluated from source (see
// landing-rails-parity.spec.ts), never from the port; a found offer's JSON is
// what real Mongoose 9.9.5 printed for the same document (W1 S2b probe).

import type { GoldenAdminAuth } from "../../../packages/api-contract-golden/src/index.ts";
import { W1_READS } from "../../../packages/db/src/ddl/w1-reads.ts";
import { HQ_ACCESS, isHqCountrySet, clampRequestedMarket, type AdminGeoAccess } from "../../../packages/workers-kernel/src/index.ts";
import type { SqlClient, SqlParam } from "../../../packages/workers-kernel/src/sql.ts";
import * as nestRail from "../../api/src/offer/landing-rail.contract.ts";
import * as nestTop from "../../api/src/offer/top-brand.contract.ts";
import { LANDING_RAILS_OP, landingRailsRoute, LEGACY_RAILS_SQL, MARKET_RAILS_SQL, OFFER_JSON } from "../src/w1/landing-rails.ts";
import { bearer, callAdmin, SESSION_AND_MAINTENANCE_ENV } from "./support/admin-kit.ts";
import { adminDatabase, type AdminDatabase } from "./support/database.ts";

const requireFromHere = createRequire(import.meta.url);
const etag = requireFromHere("etag") as (body: Buffer, options: { weak: boolean }) => string;

const NOW_MS = Date.parse("2026-10-01T03:04:05.678Z");
const NOW_ISO = new Date(NOW_MS).toISOString();
const ROUTES = [landingRailsRoute(OFFER_JSON)];
const LR = "/admin/landing-rails";
const EMPTY_BODY = '{"rails":[],"items":[],"maxRails":12,"maxBrands":16}';

/** Identities (plan §4.3.1); the ids are the test's own, and each row is written below. */
const HQ_SUPER = "66a0000000000000000017aa";
const HQ_VIEWER = "66a0000000000000000017bb";
const TH_VIEWER = "66a0000000000000000017cc";
const EMPTY_VIEWER = "66a0000000000000000017dd";
const GHOST = "66a0000000000000000017ee";
const CUSTOM = "66a0000000000000000017ef";
const MCP_SUPER = "66a0000000000000000017f0";

/** An offer id a rail may name; no offer is stored under it unless a test stores it. */
const E = (n: number): string => `65010000000000000000${n.toString(16).padStart(4, "0")}`;
/** A 24-hex offer id that exists nowhere. */
const H = (n: number): string => `64ab0000000000000000${n.toString(16).padStart(4, "0")}`;
const oid = (n: number): ObjectId => new ObjectId(`65a00000000000000000${n.toString(16).padStart(4, "0")}`);

let database: AdminDatabase;

beforeEach(async () => {
  database = await adminDatabase();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  await database.bridgeGroup(0);
}, 60_000);

afterEach(async () => {
  vi.restoreAllMocks();
  await database.close();
});

// ------------------------------------------------------------------ helpers

/** One request through the op's route, over the test database unless `sql` is given. */
function call(path: string, init: RequestInit = {}, options: { env?: Record<string, string>; sql?: SqlClient } = {}) {
  return callAdmin({ routes: ROUTES, sql: options.sql ?? database.sql, nowMs: NOW_MS, path, init, env: options.env });
}

/** RequestInit carrying an admin access token for `sub`. */
const as = (sub: string, auth: Partial<GoldenAdminAuth> = {}): RequestInit => ({ headers: bearer({ sub, ...auth }, NOW_MS) });

/** An admin row, written as the bridge writes one. Every field the test needs is passed: nothing defaults. */
async function admin(id: string, fields: Record<string, unknown>): Promise<void> {
  await database.load("useradmins", {
    _id: new ObjectId(id),
    email: `${id}@example.test`,
    password: "synthetic-not-a-hash",
    username: id,
    session_version: new Int32(0),
    ...fields,
  });
}

/** A rail document as the bridge's sample rows are written: market and position as the tests need them. */
function rail(n: number, fields: Record<string, unknown>): Record<string, unknown> {
  return { _id: oid(n), ...fields };
}

const logged = (): string => vi.mocked(console.error).mock.calls.map((args) => args.map(String).join(" ")).join("\n");
const rails = (text: string) => (JSON.parse(text) as { rails: { railId: string }[] }).rails.map((entry) => entry.railId);

// Raw BSON, for documents a JS object cannot express: duplicate names, invalid UTF-8 and DBRef-shaped roots.
// The helpers are those of apps/customer-api/test/home-layout.spec.ts.
const utf8 = new TextEncoder();

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function int32(n: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setInt32(0, n, true);
  return out;
}

/** One element exactly as BSON.serialize writes `{ [name]: value }`. */
function el(name: string, value: unknown): Uint8Array {
  const doc = BSON.serialize({ [name]: value });
  return doc.subarray(4, doc.length - 1);
}

/** A document from whole elements, duplicates and all. */
function doc(...elements: Uint8Array[]): Uint8Array {
  const body = concat(...elements);
  return concat(int32(body.length + 5), body, Uint8Array.of(0));
}

/** A BSON string value from raw bytes, so invalid UTF-8 can be written. */
function str(bytes: number[]): Uint8Array {
  return concat(int32(bytes.length + 1), Uint8Array.from(bytes), Uint8Array.of(0));
}

const INVALID_UTF8 = [0x61, 0xc3, 0x28]; // "a", then a lead byte with no continuation

// ------------------------------------------------------------------ Nest's answer, for the 200s

const MERCHANDISING = readFileSync(new URL("../../api/src/admin/admin-merchandising.service.ts", import.meta.url), "utf8");

/** The method declared at `start`, through its closing "\n  }\n", as Nest declares it. */
function sliceMethod(source: string, start: string, what: string): string {
  const from = source.indexOf(start);
  const to = from === -1 ? -1 : source.indexOf("\n  }\n", from);
  if (from === -1 || to === -1) throw new Error(`admin-merchandising.service.ts no longer declares ${what} as expected`);
  return source.slice(from + 1, to + "\n  }\n".length);
}

const nest = new Function(
  "HQ_ACCESS",
  "isHqCountrySet",
  "clampRequestedMarket",
  "sortLandingRails",
  "normalizeLandingRailMeta",
  "MAX_LANDING_RAILS",
  "MAX_LANDING_RAIL_BRANDS",
  "resolveDeviceBrandEntries",
  "resolveOfferCashbackLabel",
  `${stripTypeScriptTypes(
    [
      sliceMethod(MERCHANDISING, "\n  private resolveMerchandisingMarket(", "resolveMerchandisingMarket").replace(
        /^ {2}private resolveMerchandisingMarket\(/,
        "function resolveMerchandisingMarket(",
      ),
      sliceMethod(MERCHANDISING, "\n  async getLandingRails(", "getLandingRails").replace(/^ {2}async getLandingRails\(/, "async function getLandingRails("),
    ].join("\n"),
  )}\nreturn { resolveMerchandisingMarket, getLandingRails };`,
)(
  HQ_ACCESS,
  isHqCountrySet,
  clampRequestedMarket,
  nestRail.sortLandingRails,
  nestRail.normalizeLandingRailMeta,
  nestRail.MAX_LANDING_RAILS,
  nestRail.MAX_LANDING_RAIL_BRANDS,
  nestTop.resolveDeviceBrandEntries,
  nestTop.resolveOfferCashbackLabel,
) as {
  resolveMerchandisingMarket: (market: string | undefined, access: AdminGeoAccess) => unknown;
  getLandingRails: (this: unknown, market?: string, access?: AdminGeoAccess) => Promise<unknown>;
};

/**
 * A found offer as Nest holds it: what real Mongoose 9.9.5 printed for the
 * stored document (its toJSON), and the cast values the label reads.
 */
type HydratedOffer = { readonly id: string; readonly json: string; readonly commission_store?: unknown; readonly commissions?: unknown };

/** Nest's answer to GET /admin/landing-rails for `docs`, as the body text Express sends. */
async function nestBody(
  docs: readonly Record<string, unknown>[],
  market: string | undefined,
  access: AdminGeoAccess,
  offers: readonly HydratedOffer[] = [],
): Promise<string> {
  const stored = docs.map((document) => BSON.deserialize(BSON.serialize(document)) as Record<string, unknown>);
  const self = {
    resolveMerchandisingMarket: nest.resolveMerchandisingMarket,
    landingRailConfigModel: {
      find(filter?: { market?: string }) {
        const rows = filter === undefined ? stored : stored.filter((row) => row.market === filter.market || (Array.isArray(row.market) && row.market.includes(filter.market)));
        return { lean: () => ({ exec: async () => rows }) };
      },
    },
    // find({ _id: { $in } }) with an ObjectId cast: any case of the hex finds the offer.
    offerModel: {
      find: (filter: { _id: { $in: string[] } }) => ({
        exec: async () =>
          offers
            .filter((offer) => filter._id.$in.some((id) => id.toLowerCase() === offer.id))
            .map((offer) => ({ _id: { toString: () => offer.id }, commission_store: offer.commission_store, commissions: offer.commissions, toJSON: () => JSON.parse(offer.json) as unknown })),
      }),
    },
  };
  return JSON.stringify(await nest.getLandingRails.call(self, market, access));
}

/** plan §4.3.1-style corpus: Mongoose-shaped rails in TH, VN and PH, with absent and null markets. */
const REALISTIC: Record<string, unknown>[] = [
  rail(1, {
    railId: "trending",
    market: "TH",
    title: "Trending Brands",
    emoji: "",
    link: "/brand",
    cardVariant: "brandLogoBadge",
    position: new Int32(0),
    enabled: true,
    brands: [{ offerId: H(1), cashback: "9%" }],
    brandsDesktop: [{ offerId: H(1), cashback: "9%" }, { offerId: H(2), cashback: "" }],
    brandsMobile: [{ offerId: H(2), cashback: "" }],
  }),
  rail(2, { railId: "trending", market: "VN", title: "Trending VN", position: new Int32(0), brands: [{ offerId: H(3) }], brandsMobile: [{ offerId: H(4) }] }),
  rail(3, { railId: "deals", market: "PH", title: "Deals", emoji: "✈️", link: "/category/Travel", position: new Int32(1), enabled: true, brands: [{ offerId: H(5) }] }),
  rail(4, { railId: "makeup", market: "TH", title: "Makeup Must Have!", position: new Int32(2), brands: [{ offerId: H(6) }], brandsDesktop: [{ offerId: H(6) }, { offerId: H(7) }] }),
  rail(5, { railId: "legacy", position: new Int32(4), brands: [{ offerId: H(8) }] }),
  rail(6, { railId: "nullmarket", market: null, position: new Int32(5) }),
];

/** H9's offer, and what real Mongoose 9.9.5 printed for it (plans/s2b/probe/oracle.cjs, TZ=UTC). */
const H9_OFFER = { _id: new ObjectId(E(1)), offer_name: "Synthetic offer", commission_store: 5, createdAt: new Date(NOW_MS), __v: 0 };
const H9_HYDRATED: HydratedOffer = {
  id: E(1),
  commission_store: 5,
  commissions: [],
  json: '{"merchant_domains":[],"is_require_approval":0,"tracking_period_mode":"auto","flow_type":"three_step","marketplace_store_offer":false,"countries_iso":[],"commissions":[],"special_commissions":[],"extra_point":1,"product_type":[],"upsize_start_date":null,"upsize_end_date":null,"upsize_start_time":null,"upsize_end_time":null,"upsize_special_commission":null,"upsize_max_cap":null,"source":"involve","partner_availability":"unknown","partner_last_sync_state":"never","affiliate_network_id":null,"deeplink_store_id":null,"status":"approved","is_global":false,"is_platform":false,"_id":"650100000000000000000001","offer_name":"Synthetic offer","commission_store":5,"createdAt":"2026-10-01T03:04:05.678Z","__v":0,"competitor_rates":[]}',
};

// ------------------------------------------------------------------ H1–H4: empty, scope, legacy

describe("the empty table, scope and the legacy read", () => {
  it("H1: an empty table, HQ, no query: 200 with the 52-byte body, its ETag, and no cache-control", async () => {
    await admin(HQ_VIEWER, { role: "viewer", scope: { kind: "hq" } });
    await database.bridgeGroup();
    const response = await call(LR, as(HQ_VIEWER));
    expect(response.status).toBe(200);
    expect(response.text).toBe(EMPTY_BODY);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("content-length")).toBe("52");
    expect(response.headers.get("etag")).toBe(etag(Buffer.from(EMPTY_BODY), { weak: true }));
    expect(response.headers.get("cache-control")).toBeNull();
  });

  it("H2: a country scope of [], no query: the same body, and no rails or offers statement", async () => {
    await admin(EMPTY_VIEWER, { role: "viewer", scope: { kind: "country", countryCodes: [] } });
    await database.bridgeGroup();
    const response = await call(LR, as(EMPTY_VIEWER));
    expect(response.status).toBe(200);
    expect(response.text).toBe(EMPTY_BODY);
    expect(database.sql.statements.filter((text) => /landingrailconfigs|catalog\.offers/.test(text))).toEqual([]);
  });

  it("H3: a TH viewer asking for VN: an empty body, and no rails statement", async () => {
    await admin(TH_VIEWER, { role: "viewer", scope: { kind: "country", countryCodes: ["TH"] } });
    await database.load("landingrailconfigs", rail(7, { railId: "vn-rail", market: "VN", position: 0 }));
    await database.bridgeGroup();
    const response = await call(`${LR}?market=VN`, as(TH_VIEWER));
    expect(response.status).toBe(200);
    expect(response.text).toBe(EMPTY_BODY);
    expect(database.sql.statements.filter((text) => text === MARKET_RAILS_SQL || text === LEGACY_RAILS_SQL)).toEqual([]);
  });

  it("H4: HQ legacy over the realistic corpus: the body equals Nest's, one rails read and one offers read", async () => {
    await admin(HQ_VIEWER, { role: "viewer", scope: { kind: "hq" } });
    for (const document of REALISTIC) await database.load("landingrailconfigs", document);
    await database.bridgeGroup();
    const response = await call(LR, as(HQ_VIEWER));
    expect(response.status).toBe(200);
    expect(response.text).toBe(await nestBody(REALISTIC, undefined, HQ_ACCESS));
    expect(database.sql.statements.filter((text) => text === LEGACY_RAILS_SQL)).toHaveLength(1);
    expect(database.sql.statements.filter((text) => text.includes("catalog.offers"))).toHaveLength(1);
  });
});

// ------------------------------------------------------------------ H5–H7: markets

describe("the market filter", () => {
  it("H5: a typed rail, an array, a symbol and two raw rails with a repeated market name: TH takes TH-first, VN takes VN-first", async () => {
    await admin(HQ_VIEWER, { role: "viewer", scope: { kind: "hq" } });
    await database.load(
      "landingrailconfigs",
      rail(20, { railId: "typed", market: "TH", position: 0 }),
      rail(21, { railId: "array", market: ["VN", "TH"], position: 1 }),
      rail(22, { railId: "symbol", market: new BSONSymbol("TH"), position: 2 }),
      doc(el("_id", oid(23)), el("railId", "dup-vn-first"), el("market", "VN"), el("market", "TH"), el("position", 3)),
      doc(el("_id", oid(24)), el("railId", "dup-th-first"), el("market", "TH"), el("market", "VN"), el("position", 4)),
    );
    await database.bridgeGroup();
    expect(rails((await call(`${LR}?market=TH`, as(HQ_VIEWER))).text)).toEqual(["typed", "array", "symbol", "dup-th-first"]);
    expect(rails((await call(`${LR}?market=VN`, as(HQ_VIEWER))).text)).toEqual(["array", "dup-vn-first"]);
  });

  it("H6: a stored market 'th' is not returned for TH: equality is byte-exact", async () => {
    await admin(HQ_VIEWER, { role: "viewer", scope: { kind: "hq" } });
    await database.load("landingrailconfigs", rail(25, { railId: "lower", market: "th", position: 0 }));
    await database.bridgeGroup();
    const response = await call(`${LR}?market=TH`, as(HQ_VIEWER));
    expect(response.status).toBe(200);
    expect(response.text).toBe(EMPTY_BODY);
  });

  it("H7: on HQ, THA, 'TH&market=VN' and 'a' each return exactly the rail whose market is \"a\"", async () => {
    await admin(HQ_VIEWER, { role: "viewer", scope: { kind: "hq" } });
    await database.load("landingrailconfigs", rail(26, { railId: "quirk", market: "a", position: 0 }), rail(27, { railId: "th-rail", market: "TH", position: 1 }));
    await database.bridgeGroup();
    for (const query of ["THA", "TH&market=VN", "a"]) {
      expect(rails((await call(`${LR}?market=${query}`, as(HQ_VIEWER))).text), query).toEqual(["quirk"]);
    }
  });
});

// ------------------------------------------------------------------ H8–H11: offers

describe("the offers a rail names", () => {
  it("H8: a rail naming an id Mongoose cannot cast: 500, the logged line names the error and never the id, and no offers statement ran", async () => {
    await admin(HQ_VIEWER, { role: "viewer", scope: { kind: "hq" } });
    await database.load("landingrailconfigs", rail(30, { railId: "bad", market: "TH", position: 0, brands: [{ offerId: "not-an-object-id" }] }));
    await database.bridgeGroup();
    const response = await call(`${LR}?market=TH`, as(HQ_VIEWER));
    expect(response.status).toBe(500);
    expect(JSON.parse(response.text)).toEqual({ statusCode: 500, message: "Internal server error", timestamp: NOW_ISO, path: "/admin/landing-rails?market=[redacted]" });
    expect(logged()).toContain("landing_rails_offer_id_not_castable");
    expect(logged()).not.toContain("not-an-object-id");
    expect(database.sql.statements.some((text) => text.includes("catalog.offers"))).toBe(false);
  });

  it("H9: a rail naming an offer stored in catalog.offers: 200, the item printed as Nest's Mongoose prints it, and its live cashback", async () => {
    await admin(HQ_VIEWER, { role: "viewer", scope: { kind: "hq" } });
    await database.load("offers", H9_OFFER);
    const rails = [rail(31, { railId: "held", market: "TH", position: 0, brands: [{ offerId: E(1), cashback: "1%" }] })];
    for (const document of rails) await database.load("landingrailconfigs", document);
    await database.bridgeGroup();
    const response = await call(`${LR}?market=TH`, as(HQ_VIEWER));
    expect(response.status).toBe(200);
    expect(response.text).toBe(await nestBody(rails, "TH", HQ_ACCESS, [H9_HYDRATED]));
    expect(JSON.parse(response.text)).toMatchObject({ rails: [{ brandsDesktop: [{ offerId: E(1), cashback: "5%" }] }] });
  });

  it("H10: an offer named only in upper-case hex: 200, found but never printed (Nest keys its map by String(_id))", async () => {
    await admin(HQ_VIEWER, { role: "viewer", scope: { kind: "hq" } });
    const lettered = E(0xabcd);
    await database.load("offers", { ...H9_OFFER, _id: new ObjectId(lettered) });
    const rails = [rail(32, { railId: "held-upper", market: "TH", position: 0, brands: [{ offerId: lettered.toUpperCase() }] })];
    for (const document of rails) await database.load("landingrailconfigs", document);
    await database.bridgeGroup();
    const response = await call(`${LR}?market=TH`, as(HQ_VIEWER));
    expect(response.status).toBe(200);
    expect(response.text).toBe(await nestBody(rails, "TH", HQ_ACCESS, [{ ...H9_HYDRATED, id: lettered }]));
    expect(JSON.parse(response.text)).toMatchObject({ items: [], rails: [{ brandsDesktop: [{ offerId: lettered.toUpperCase(), cashback: "" }] }] });
  });

  it("H11: ids that find nothing: 200, every cashback empty, and no items", async () => {
    await admin(HQ_VIEWER, { role: "viewer", scope: { kind: "hq" } });
    await database.load("landingrailconfigs", rail(33, { railId: "nothing", market: "TH", position: 0, brandsDesktop: [{ offerId: E(2) }, { offerId: E(3) }] }));
    await database.bridgeGroup();
    const response = await call(`${LR}?market=TH`, as(HQ_VIEWER));
    expect(response.status).toBe(200);
    const body = JSON.parse(response.text) as { rails: { brandsDesktop: { cashback: string }[] }[]; items: unknown[] };
    expect(body.rails[0]!.brandsDesktop.map((entry) => entry.cashback)).toEqual(["", ""]);
    expect(body.items).toEqual([]);
  });

  it("H21: a found offer holding a value the serializer cannot print exactly (a Date in a String path): 503 and the reason, never a guess", async () => {
    await admin(HQ_VIEWER, { role: "viewer", scope: { kind: "hq" } });
    await database.load("offers", { _id: new ObjectId(E(21)), offer_name: new Date(NOW_MS), offer_id: new Int32(21) });
    await database.load("landingrailconfigs", rail(40, { railId: "tz", market: "TH", position: 0, brands: [{ offerId: E(21) }] }));
    await database.bridgeGroup();
    const response = await call(`${LR}?market=TH`, as(HQ_VIEWER));
    expect(response.status).toBe(503);
    expect(JSON.parse(response.text)).toEqual({ statusCode: 503, message: "Service Unavailable", timestamp: NOW_ISO, path: "/admin/landing-rails?market=[redacted]" });
    expect(logged()).toContain("landing_rails_unportable date-in-string-path");
  });

  it("H22: a found offer the driver refuses (invalid UTF-8) answers 500 even beside an unportable one: the driver reads every document first", async () => {
    await admin(HQ_VIEWER, { role: "viewer", scope: { kind: "hq" } });
    await database.load("offers", { _id: new ObjectId(E(22)), offer_name: new Date(NOW_MS) });
    await database.load(
      "offers",
      doc(el("_id", new ObjectId(E(23))), el("offer_name", "refused"), concat(Uint8Array.of(0x02), utf8.encode("notes"), Uint8Array.of(0), str(INVALID_UTF8))),
    );
    await database.load("landingrailconfigs", rail(41, { railId: "both", market: "TH", position: 0, brands: [{ offerId: E(22) }, { offerId: E(23) }] }));
    await database.bridgeGroup();
    const response = await call(`${LR}?market=TH`, as(HQ_VIEWER));
    expect(response.status).toBe(500);
    expect(JSON.parse(response.text)).toMatchObject({ statusCode: 500, message: "Internal server error" });
  });

  it("H23: an unportable offer named only in upper case is never serialized: 200, as in Nest, where it is found and never read", async () => {
    await admin(HQ_VIEWER, { role: "viewer", scope: { kind: "hq" } });
    await database.load("offers", { _id: new ObjectId(E(0xabce)), offer_name: new Date(NOW_MS) });
    const rails = [rail(42, { railId: "upper-only", market: "TH", position: 0, brands: [{ offerId: E(0xabce).toUpperCase() }] })];
    for (const document of rails) await database.load("landingrailconfigs", document);
    await database.bridgeGroup();
    const response = await call(`${LR}?market=TH`, as(HQ_VIEWER));
    expect(response.status).toBe(200);
    expect(response.text).toBe(await nestBody(rails, "TH", HQ_ACCESS));
  });

  it("H24: a found offer stored as a DBRef-shaped document: 503, since the driver hands Mongoose a DBRef, not the offer", async () => {
    await admin(HQ_VIEWER, { role: "viewer", scope: { kind: "hq" } });
    await database.load("offers", doc(el("_id", new ObjectId(E(25))), el("$ref", "offers"), el("$id", new ObjectId(E(26)))));
    await database.load("landingrailconfigs", rail(43, { railId: "dbref", market: "TH", position: 0, brands: [{ offerId: E(25) }] }));
    await database.bridgeGroup();
    const response = await call(`${LR}?market=TH`, as(HQ_VIEWER));
    expect(response.status).toBe(503);
    expect(logged()).toContain("landing_rails_unportable root-dbref");
  });
});

// ------------------------------------------------------------------ H12–H15: stored values

describe("the stored values a rail can hold", () => {
  it("H12: invalid UTF-8 in an unread extra: 500 on HQ's legacy read, and 200 for a VN read that never decodes the TH row", async () => {
    await admin(HQ_VIEWER, { role: "viewer", scope: { kind: "hq" } });
    await database.load(
      "landingrailconfigs",
      doc(el("_id", oid(34)), el("railId", "bad-notes"), el("market", "TH"), el("position", 0), concat(Uint8Array.of(0x02), utf8.encode("notes"), Uint8Array.of(0), str(INVALID_UTF8))),
    );
    await database.bridgeGroup();
    expect((await call(LR, as(HQ_VIEWER))).status).toBe(500);
    const vn = await call(`${LR}?market=VN`, as(HQ_VIEWER));
    expect(vn.status).toBe(200);
    expect(vn.text).toBe(EMPTY_BODY);
  });

  it("H13: a root DBRef-shaped rail: the legacy body holds the empty rail, with its index as the position", async () => {
    await admin(HQ_VIEWER, { role: "viewer", scope: { kind: "hq" } });
    await database.load("landingrailconfigs", doc(el("_id", oid(35)), el("$ref", "landingrailconfigs"), el("$id", oid(36)), el("railId", "dbref-shaped")));
    await database.bridgeGroup();
    const response = await call(LR, as(HQ_VIEWER));
    expect(response.status).toBe(200);
    expect(JSON.parse(response.text)).toEqual({
      rails: [
        {
          railId: "",
          title: "",
          emoji: "",
          link: "",
          cardVariant: "brandLogoBadge",
          position: 0,
          enabled: true,
          orderDesktop: [],
          orderMobile: [],
          brandsDesktop: [],
          brandsMobile: [],
        },
      ],
      items: [],
      maxRails: 12,
      maxBrands: 16,
    });
  });

  it("H14: a value row whose brands_ejson is set to NULL: 500", async () => {
    await admin(HQ_VIEWER, { role: "viewer", scope: { kind: "hq" } });
    await database.load("landingrailconfigs", rail(37, { railId: "torn", market: "TH", position: 0, brands: [{ offerId: H(1) }] }));
    await database.db.exec(`UPDATE app_config.landingrailconfigs SET brands_ejson = NULL WHERE "railId" = 'torn'`);
    await database.bridgeGroup();
    expect((await call(LR, as(HQ_VIEWER))).status).toBe(500);
  });

  it("H15: a Decimal128 title held as bytes (a NUL in another extra): 503, and the decimal128 line", async () => {
    await admin(HQ_VIEWER, { role: "viewer", scope: { kind: "hq" } });
    await database.load("landingrailconfigs", rail(38, { railId: "dec", market: "TH", position: 0, title: Decimal128.fromString("1.5"), notes: "a\u0000b" }));
    await database.bridgeGroup();
    const response = await call(LR, as(HQ_VIEWER));
    expect(response.status).toBe(503);
    expect(logged()).toContain("landing_rails_unportable decimal128-bytes");
  });
});

// ------------------------------------------------------------------ H16–H17: HTTP and failures

describe("HTTP and failing reads", () => {
  it("H16: HEAD for the H4 request answers 200 with the same headers and no body; If-None-Match with its ETag answers 304", async () => {
    await admin(HQ_VIEWER, { role: "viewer", scope: { kind: "hq" } });
    for (const document of REALISTIC) await database.load("landingrailconfigs", document);
    await database.bridgeGroup();
    const get = await call(LR, as(HQ_VIEWER));
    const head = await call(LR, { ...as(HQ_VIEWER), method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.text).toBe("");
    const headers = (response: { headers: Headers }) => Object.fromEntries([...response.headers.entries()].filter(([name]) => name !== "date" && name !== "connection"));
    expect(headers(head)).toEqual(headers(get));
    const conditional = await call(LR, { headers: { ...bearer({ sub: HQ_VIEWER }, NOW_MS), "if-none-match": get.headers.get("etag")! } });
    expect(conditional.status).toBe(304);
    expect(conditional.headers.get("etag")).toBe(get.headers.get("etag"));
    expect(conditional.headers.get("content-type")).toBeNull();
  });

  it("H17: a client that rejects on the rails statement, and another that rejects on the offers statement: both 500", async () => {
    await admin(HQ_VIEWER, { role: "viewer", scope: { kind: "hq" } });
    await database.load("landingrailconfigs", rail(39, { railId: "held-17", market: "TH", position: 0, brands: [{ offerId: H(1) }] }));
    await database.bridgeGroup();
    const failingOn = (needle: string): SqlClient => ({
      async query<Row extends Record<string, unknown>>(text: string, params?: readonly SqlParam[]) {
        if (text.includes(needle)) throw new Error("connection reset");
        return database.sql.query<Row>(text, params);
      },
    });
    expect((await call(LR, as(HQ_VIEWER), { sql: failingOn("app_config.landingrailconfigs") })).status).toBe(500);
    expect((await call(`${LR}?market=TH`, as(HQ_VIEWER), { sql: failingOn("catalog.offers") })).status).toBe(500);
  });
});

// ------------------------------------------------------------------ H18–H19: the pipeline

describe("the pipeline in front of the route", () => {
  it("H18: no token, an MCP token, a ghost role, a custom role without the permission, and a stale heartbeat each get the guard's answer", async () => {
    await admin(HQ_VIEWER, { role: "viewer", scope: { kind: "hq" } });
    await admin(GHOST, { role: "ghost-role", scope: { kind: "hq" } });
    await admin(CUSTOM, { role: "brands_manager", scope: { kind: "hq" } });
    await admin(MCP_SUPER, { role: "superadmin", scope: { kind: "hq" } });
    await database.load("admin_roles", { _id: new ObjectId("65c00000000000000000000d"), roleId: "brands_manager", system: false, permissions: ["brands:manage", "banner:view"] });
    await database.bridgeGroup();

    const none = await call(LR, {});
    expect(none.status).toBe(401);
    expect(JSON.parse(none.text)).toMatchObject({ message: "token not found" });

    const mcp = await call(LR, as(MCP_SUPER, { session_channel: "mcp", session_generation: "mcp-gen-1" }), { env: SESSION_AND_MAINTENANCE_ENV });
    expect(mcp.status).toBe(403);
    expect(JSON.parse(mcp.text)).toMatchObject({ message: "This admin MCP read is not allowlisted." });

    for (const id of [GHOST, CUSTOM]) {
      const refused = await call(LR, as(id));
      expect(refused.status, id).toBe(403);
      expect(JSON.parse(refused.text)).toMatchObject({ message: "You don't have permission for this action. Ask an administrator if you need access." });
    }

    await database.bridgeGroup(60);
    const stale = await call(LR, as(HQ_VIEWER));
    expect(stale.status).toBe(503);
    expect(JSON.parse(stale.text)).toMatchObject({ message: "Admin session verification is temporarily unavailable." });
  });

  it("H19: a region without countryCodes, and an HQ superadmin with no scope field: 500, because resolveAccess runs first", async () => {
    await admin(HQ_SUPER, { role: "superadmin" });
    await database.load("admin_regions", { _id: new ObjectId("65d00000000000000000000a"), slug: "apac", label: "APAC" });
    await database.bridgeGroup();
    const response = await call(LR, as(HQ_SUPER));
    expect(response.status).toBe(500);
    expect(JSON.parse(response.text)).toMatchObject({ statusCode: 500, message: "Internal server error" });
  });
});

// ------------------------------------------------------------------ H20: source pins

describe("source pins", () => {
  it("H20: the statements keep Mongo's order and equality, the module keeps the bug for bug, and Nest still has the lines the port copies", () => {
    // W1 S4a: each statement is a definer function's body (packages/db src/ddl/w1-reads.ts); the module sends its call.
    expect([LEGACY_RAILS_SQL, MARKET_RAILS_SQL]).toEqual([W1_READS.landingRailsAll.call, W1_READS.landingRailsByMarket.call]);
    expect(W1_READS.landingRailsAll.body).toContain('ORDER BY id COLLATE "C" ASC');
    expect(W1_READS.landingRailsByMarket.body).toContain('ORDER BY id COLLATE "C" ASC');
    expect(W1_READS.landingRailsByMarket.body).toContain('market COLLATE "C" = $1');
    const port = readFileSync(new URL("../src/w1/landing-rails.ts", import.meta.url), "utf8");
    expect(port).toContain('"all"[0]');
    expect(MERCHANDISING).toContain("const first = access.countrySet[0];");
    expect(MERCHANDISING).toMatch(/\.find\(\{ _id: \{ \$in: unionIds \} \}\)\s*\.exec\(\)/);
    expect(LANDING_RAILS_OP).toBe("GET /admin/landing-rails");
  });
});
