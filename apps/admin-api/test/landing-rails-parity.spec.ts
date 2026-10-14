import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

import { BSON, BSONSymbol, Decimal128, Double, Int32, Long, ObjectId } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The port (W1 S2 op 17, lane 17a) against Nest's own code, function by function.
// The oracle is Nest's source, evaluated with its types stripped (as
// apps/customer-api/test/app-open-popups.spec.ts does): the two merchandising
// methods are sliced from admin-merchandising.service.ts, which pulls in Nest
// and Mongoose and so cannot be imported here. Both sides read the same
// documents: the port through PGlite (the bridge's own path), Nest through a
// stub of its three model calls over the driver's round trip.
import * as nestRail from "../../api/src/offer/landing-rail.contract.ts";
import * as nestTop from "../../api/src/offer/top-brand.contract.ts";
import {
  clampRequestedMarket,
  HQ_ACCESS,
  isHqCountrySet,
  type AdminGeoAccess,
} from "../../../packages/workers-kernel/src/index.ts";
import {
  DEFAULT_LANDING_RAIL_CARD_VARIANT,
  MAX_LANDING_RAIL_BRANDS,
  MAX_LANDING_RAILS,
  normalizeLandingRailId,
  normalizeLandingRailMeta,
  normalizeTopBrandEntries,
  resolveDeviceBrandEntries,
  resolveOfferCashbackLabel,
  sortLandingRails,
  type LandingRailConfigLike,
} from "../src/w1/landing-rails-contract.ts";
import { getLandingRails, OFFER_JSON, resolveMerchandisingMarket } from "../src/w1/landing-rails.ts";
import { adminDatabase, type AdminDatabase } from "./support/database.ts";

type Doc = Record<string, unknown>;
type Oracle = {
  readonly resolveMerchandisingMarket: (market: string | undefined, access: AdminGeoAccess) => unknown;
  readonly getLandingRails: (this: unknown, market?: string, access?: AdminGeoAccess) => Promise<unknown>;
};

// ------------------------------------------------------------------ Nest's code

const MERCHANDISING = readFileSync(new URL("../../api/src/admin/admin-merchandising.service.ts", import.meta.url), "utf8");

/** The method declared at `start` (a two-space indented line), through its closing "\n  }\n", with its leading newline dropped. */
function sliceMethod(source: string, start: string, what: string): string {
  const from = source.indexOf(start);
  const to = from === -1 ? -1 : source.indexOf("\n  }\n", from);
  if (from === -1 || to === -1) throw new Error(`admin-merchandising.service.ts no longer declares ${what} as expected`);
  return source.slice(from + 1, to + "\n  }\n".length);
}

const nestCode = stripTypeScriptTypes(
  [
    sliceMethod(MERCHANDISING, "\n  private resolveMerchandisingMarket(", "resolveMerchandisingMarket").replace(
      /^ {2}private resolveMerchandisingMarket\(/,
      "function resolveMerchandisingMarket(",
    ),
    sliceMethod(MERCHANDISING, "\n  async getLandingRails(", "getLandingRails").replace(
      /^ {2}async getLandingRails\(/,
      "async function getLandingRails(",
    ),
  ].join("\n"),
);

const NEST_ORACLE = new Function(
  "HQ_ACCESS",
  "isHqCountrySet",
  "clampRequestedMarket",
  "sortLandingRails",
  "normalizeLandingRailMeta",
  "MAX_LANDING_RAILS",
  "MAX_LANDING_RAIL_BRANDS",
  "resolveDeviceBrandEntries",
  "resolveOfferCashbackLabel",
  `${nestCode}\nreturn { resolveMerchandisingMarket, getLandingRails };`,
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
) as Oracle;

/**
 * Nest's `this` for getLandingRails: the two model calls it makes, over the
 * driver's round trip of each document (BSON out and back: a symbol comes back
 * as a string, a safe Long as a number). No offer is stored.
 */
function nestThis(docs: readonly Doc[]) {
  const stored = docs.map((doc) => BSON.deserialize(BSON.serialize(doc)) as Doc);
  return {
    resolveMerchandisingMarket: NEST_ORACLE.resolveMerchandisingMarket,
    landingRailConfigModel: {
      find(filter?: { market?: string }) {
        const rows = filter === undefined ? stored : stored.filter((doc) => doc.market === filter.market || (Array.isArray(doc.market) && doc.market.includes(filter.market)));
        return { lean: () => ({ exec: async () => rows }) };
      },
    },
    offerModel: {
      find(filter: { _id: { $in: string[] } }) {
        return {
          exec: async () => {
            if (!filter._id.$in.every((id) => /^[0-9a-fA-F]{24}$/.test(id))) throw new Error("CastError");
            return [];
          },
        };
      },
    },
  };
}

// ------------------------------------------------------------------ the matrix

const ACCESSES: readonly { readonly label: string; readonly access: AdminGeoAccess }[] = [
  { label: "HQ", access: HQ_ACCESS },
  { label: "country [TH]", access: { scope: { kind: "country", countryCodes: ["TH"] }, countrySet: ["TH"] } },
  { label: "country [VN, TH]", access: { scope: { kind: "country", countryCodes: ["VN", "TH"] }, countrySet: ["VN", "TH"] } },
  { label: "country []", access: { scope: { kind: "country", countryCodes: [] }, countrySet: [] } },
  { label: "country [PH, TH]", access: { scope: { kind: "country", countryCodes: ["PH", "TH"] }, countrySet: ["PH", "TH"] } },
  { label: "country [NARNIA]", access: { scope: { kind: "country", countryCodes: ["NARNIA"] }, countrySet: ["NARNIA"] } },
];

const MARKETS: readonly (string | undefined)[] = [undefined, "", "   ", "TH", "th", " vn ", "VN", "PH", "THA", "TH,VN", "a", "MY", " TH"];

/** A document's _id: the 24-hex id a corpus numbers from 01 up. */
const corpusId = (n: number): ObjectId => new ObjectId(`65a00000000000000000${n.toString(16).padStart(4, "0")}`);
/** A 24-hex offer id that exists nowhere. */
const H = (n: number): string => `64ab0000000000000000${n.toString(16).padStart(4, "0")}`;

const mongoosePlain = (n: number, fields: Doc): Doc => ({ _id: corpusId(n), ...fields });

const realistic: Doc[] = [
  mongoosePlain(1, {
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
  mongoosePlain(2, {
    railId: "trending",
    market: "VN",
    title: "Trending VN",
    position: new Int32(0),
    brands: [{ offerId: H(3), cashback: "" }],
    brandsDesktop: [{ offerId: H(3), cashback: "" }],
    brandsMobile: [{ offerId: H(4), cashback: "" }],
  }),
  mongoosePlain(3, {
    railId: "deals",
    market: "PH",
    title: "Deals",
    emoji: "✈️",
    link: "/category/Travel",
    position: new Int32(1),
    enabled: true,
    brands: [{ offerId: H(5), cashback: "" }],
    brandsDesktop: [{ offerId: H(5), cashback: "" }],
    brandsMobile: [],
  }),
  mongoosePlain(4, {
    railId: "makeup",
    market: "TH",
    title: "Makeup Must Have!",
    position: new Int32(2),
    brands: [{ offerId: H(6), cashback: "" }],
    brandsDesktop: [{ offerId: H(6), cashback: "" }, { offerId: H(7), cashback: "" }],
  }),
  mongoosePlain(5, { railId: "legacy", position: new Int32(4), brands: [{ offerId: H(8), cashback: "" }] }),
  mongoosePlain(6, { railId: "nullmarket", market: null, position: new Int32(5) }),
];

const order: Doc[] = [
  ...["b", "a", "a-b", "a0", "ab", "A B"].map((railId, k) => mongoosePlain(10 + k, { railId, market: "TH", position: 0 })),
  mongoosePlain(16, { railId: "z", market: "TH", position: 0.5 }),
  mongoosePlain(17, { railId: "y", market: "TH", position: "0x10" }),
  mongoosePlain(18, { railId: "x", market: "TH", position: true }),
  mongoosePlain(19, { railId: "w", market: "TH", position: [7] }),
  mongoosePlain(20, { railId: "v", market: "TH", position: {} }),
  mongoosePlain(21, { railId: "u", market: "TH", position: Infinity }),
  mongoosePlain(22, { railId: "t", market: "TH", position: new Double(-0) }),
  mongoosePlain(23, { railId: "s", market: "TH", position: 1e21 }),
  mongoosePlain(24, { railId: "r", market: "TH", position: Long.fromNumber(3) }),
  mongoosePlain(25, { railId: "q", market: "TH", position: Decimal128.fromString("2.50") }),
  mongoosePlain(26, { railId: "o", market: "TH", position: Long.fromString("9007199254740993") }),
  mongoosePlain(27, { railId: "n", market: "TH", position: NaN }),
  mongoosePlain(28, { railId: "p", market: "VN", position: 0 }),
  mongoosePlain(29, { railId: "b", market: "VN", position: 0 }),
];

const lists: Doc[] = [
  mongoosePlain(30, { railId: "absent-lists", market: "TH", position: 0, brands: [{ offerId: H(1) }] }),
  mongoosePlain(31, { railId: "empty-lists", market: "TH", position: 1, brands: [{ offerId: H(2) }], brandsDesktop: [], brandsMobile: [] }),
  mongoosePlain(32, { railId: "null-lists", market: "TH", position: 2, brands: [{ offerId: H(3) }], brandsDesktop: null, brandsMobile: null }),
  mongoosePlain(33, { railId: "string-lists", market: "TH", position: 3, brandsDesktop: "abc", brandsMobile: "abc" }),
  mongoosePlain(34, {
    railId: "seventeen",
    market: "TH",
    position: 4,
    brandsDesktop: Array.from({ length: 17 }, (_, k) => ({ offerId: H(10 + k) })),
    brandsMobile: Array.from({ length: 17 }, (_, k) => ({ offerId: H(30 + k) })),
  }),
  mongoosePlain(35, {
    railId: "dupes",
    market: "TH",
    position: 5,
    brandsDesktop: [{ offerId: H(1) }, { offerId: H(1) }, { offerId: H(2) }, { offerId: H(2) }],
    brandsMobile: [{ offerId: H(2) }, { offerId: ` ${H(2)} ` }],
  }),
  mongoosePlain(36, {
    railId: "blank-ids",
    market: "TH",
    position: 6,
    brandsDesktop: [{ offerId: "" }, { offerId: "   " }, {}, { offerId: null }],
  }),
  mongoosePlain(37, {
    railId: "non-objects",
    market: "TH",
    position: 7,
    brandsDesktop: ["str", null, 5, { offerId: H(4) }],
    brandsMobile: [null, 5],
  }),
  mongoosePlain(38, {
    railId: "oid-offer",
    market: "TH",
    position: 8,
    brandsDesktop: [{ offerId: new ObjectId(H(4)) }],
    brandsMobile: [{ offerId: new ObjectId(H(5)) }],
  }),
  mongoosePlain(39, {
    railId: "upper-hex",
    market: "TH",
    position: 9,
    brandsDesktop: [{ offerId: H(4).toUpperCase() }, { offerId: H(4) }],
  }),
];

const markets: Doc[] = [
  mongoosePlain(40, { railId: "arr-market", market: ["TH", "VN"], position: 0 }),
  mongoosePlain(41, { railId: "sym-market", market: new BSONSymbol("TH"), position: 1 }),
  mongoosePlain(42, { railId: "quirk-a", market: "a", position: 2 }),
  mongoosePlain(43, { railId: "narnia-market", market: "NARNIA", position: 3 }),
  mongoosePlain(44, { railId: "lower-th", market: "th", position: 4 }),
  mongoosePlain(45, { railId: "th-plain", market: "TH", position: 5 }),
];

const cast: Doc[] = [
  ...realistic,
  mongoosePlain(50, { railId: "cast-th", market: "TH", position: 9, brands: [{ offerId: "not-an-object-id" }] }),
  mongoosePlain(51, { railId: "cast-ph", market: "PH", position: 9, brands: [{ offerId: "aaaaaaaaaaaa" }] }),
];

const CORPORA: readonly { readonly name: string; readonly docs: readonly Doc[] }[] = [
  { name: "realistic", docs: realistic },
  { name: "order", docs: order },
  { name: "lists", docs: lists },
  { name: "markets", docs: markets },
  { name: "cast", docs: cast },
];

type Outcome = { readonly ok: true; readonly text: string } | { readonly ok: false };

async function portOutcome(database: AdminDatabase, market: string | undefined, access: AdminGeoAccess): Promise<Outcome> {
  try {
    return { ok: true, text: JSON.stringify(await getLandingRails(database.sql, OFFER_JSON, market, access)) };
  } catch {
    return { ok: false };
  }
}

async function nestOutcome(docs: readonly Doc[], market: string | undefined, access: AdminGeoAccess): Promise<Outcome> {
  try {
    return { ok: true, text: JSON.stringify(await NEST_ORACLE.getLandingRails.call(nestThis(docs), market, access)) };
  } catch {
    return { ok: false };
  }
}

for (const { name, docs } of CORPORA) {
  describe(`P-matrix: the ${name} corpus against Nest, 6 accesses x 13 markets`, () => {
    let database: AdminDatabase;
    beforeAll(async () => {
      database = await adminDatabase();
      for (const doc of docs) await database.load("landingrailconfigs", doc);
    }, 120_000);
    afterAll(async () => {
      await database.close();
    });

    for (const { label, access } of ACCESSES) {
      for (const market of MARKETS) {
        it(`${label}, market ${JSON.stringify(market ?? null)}`, async () => {
          expect(await portOutcome(database, market, access)).toEqual(await nestOutcome(docs, market, access));
        });
      }
    }

    it("answers 200 somewhere in the matrix, so the parity is not two refusals", async () => {
      let answered = 0;
      for (const { access } of ACCESSES) for (const market of MARKETS) if ((await portOutcome(database, market, access)).ok) answered += 1;
      expect(answered).toBeGreaterThan(0);
    });
  });
}

// ------------------------------------------------------------------ the extra tests

/** mulberry32: a seeded PRNG, so every generated case is the same on every run. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Runs `f`; a thrown TypeError is kept as its class, any other failure as its message. */
function attempt<T>(f: () => T): { readonly value: T } | { readonly error: string } {
  try {
    return { value: f() };
  } catch (error) {
    return { error: error instanceof TypeError ? "TypeError" : String(error) };
  }
}

const RAIL_KEYS = ["railId", "title", "emoji", "link", "cardVariant", "position", "enabled", "brands", "brandsDesktop", "brandsMobile"] as const;

/** The value pools the P-contract rails draw from: every type a stored rail can hold, and one that throws when read. */
function valuePool(rng: () => number): { readonly scalars: unknown[]; readonly entries: unknown[] } {
  const offerIds = [H(1), H(2), ` ${H(1)} `, H(1).toUpperCase(), "", "   ", "not-an-object-id", "aaaaaaaaaaaa", new ObjectId(H(3)), 7, null, undefined];
  void rng;
  return {
    scalars: [
      undefined,
      null,
      "",
      "  ",
      " Trending Brands ",
      "trending",
      "Travel Deals!",
      "a-b",
      "A B",
      "--x--",
      "ÅB",
      "a0",
      "false",
      "0",
      "no",
      "0x10",
      0,
      -0,
      1,
      2.5,
      -1.5,
      NaN,
      Infinity,
      true,
      false,
      [],
      ["x"],
      {},
      Object.create(null),
      "str",
      5,
    ],
    entries: [
      ...offerIds.map((offerId) => ({ offerId, cashback: "9%" })),
      { offerId: H(2) },
      {},
      "str",
      null,
      5,
      Object.create(null),
    ],
  };
}

describe("P-contract, P-constants, P-collation and P-quirk", () => {
  it("P-contract: every port export equals Nest's over 2,000 seeded rails", () => {
    const rng = mulberry32(307);
    const pool = valuePool(rng);
    const pick = <T,>(items: readonly T[]): T => items[Math.floor(rng() * items.length)]!;
    const entryList = (): unknown[] => Array.from({ length: Math.floor(rng() * 20) }, () => pick(pool.entries));
    const rails: LandingRailConfigLike[] = Array.from({ length: 2_000 }, () => {
      const rail: Record<string, unknown> = {};
      for (const key of RAIL_KEYS) {
        if (rng() < 0.3) continue;
        if (key === "brands" || key === "brandsDesktop" || key === "brandsMobile") {
          rail[key] = rng() < 0.2 ? pick([null, "abc", undefined]) : entryList();
        } else {
          rail[key] = pick(pool.scalars);
        }
      }
      return rail as LandingRailConfigLike;
    });

    rails.forEach((rail, index) => {
      expect(attempt(() => normalizeLandingRailId(rail.railId)), `normalizeLandingRailId, rail ${index}`).toEqual(
        attempt(() => nestRail.normalizeLandingRailId(rail.railId)),
      );
      expect(attempt(() => normalizeLandingRailMeta(rail, index)), `normalizeLandingRailMeta, rail ${index}`).toEqual(
        attempt(() => nestRail.normalizeLandingRailMeta(rail, index)),
      );
      expect(attempt(() => normalizeTopBrandEntries(rail.brands)), `normalizeTopBrandEntries, rail ${index}`).toEqual(
        attempt(() => nestTop.normalizeTopBrandEntries(rail.brands)),
      );
      for (const device of ["desktop", "mobile"] as const) {
        expect(attempt(() => resolveDeviceBrandEntries(rail, device)), `resolveDeviceBrandEntries ${device}, rail ${index}`).toEqual(
          attempt(() => nestTop.resolveDeviceBrandEntries(rail, device)),
        );
      }
    });

    // Compared by identity: the same objects, in the same order, so a stable sort's ties count.
    const position = new Map(rails.map((rail, index) => [rail, index] as const));
    const order = (sorted: readonly LandingRailConfigLike[]) => sorted.map((rail) => position.get(rail));
    for (let from = 0; from < rails.length; from += 25) {
      const chunk = rails.slice(from, from + 25);
      expect(attempt(() => order(sortLandingRails(chunk))), `sortLandingRails from ${from}`).toEqual(
        attempt(() => order(nestRail.sortLandingRails(chunk))),
      );
    }
  });

  it("P-label: resolveOfferCashbackLabel equals Nest's over 5,000 seeded offers (W1 S2b)", () => {
    const rng = mulberry32(3017);
    const pick = <T,>(items: readonly T[]): T => items[Math.floor(rng() * items.length)]!;
    const stores: unknown[] = [undefined, null, 0, -0, 5, 3.5, 2.555, 70.12345, -1, 1e21, NaN, Infinity, "", "3.5", "5%", " 12 % ", "abc", true, [], [5], {}];
    const cells: unknown[] = ["12%", "7.5 %", "9 %off", "%5", "5%%", "1.2.3%", "0%", "-3%", "x", "", 3, null, undefined, ["9%"], [["4%"]], { a: "6%" }, new Date(0)];
    const row = (): unknown => {
      const kind = rng();
      if (kind < 0.45) return Object.fromEntries(Array.from({ length: Math.floor(rng() * 4) }, (_, k) => [`k${k}`, pick(cells)]));
      return pick(cells);
    };
    const commissions = (): unknown => (rng() < 0.15 ? pick([null, undefined, "12%", { a: "8%" }]) : Array.from({ length: Math.floor(rng() * 5) }, row));
    for (let k = 0; k < 5_000; k += 1) {
      const offer = rng() < 0.03 ? pick([null, undefined]) : { commission_store: rng() < 0.4 ? undefined : pick(stores), commissions: commissions() };
      expect(resolveOfferCashbackLabel(offer as never), `offer ${k}`).toBe(nestTop.resolveOfferCashbackLabel(offer as never));
    }
  });

  it("P-constants: the limits and the default card variant equal Nest's", () => {
    expect(MAX_LANDING_RAILS).toBe(nestRail.MAX_LANDING_RAILS);
    expect(MAX_LANDING_RAIL_BRANDS).toBe(nestRail.MAX_LANDING_RAIL_BRANDS);
    expect(DEFAULT_LANDING_RAIL_CARD_VARIANT).toBe(nestRail.DEFAULT_LANDING_RAIL_CARD_VARIANT);
    expect([MAX_LANDING_RAILS, MAX_LANDING_RAIL_BRANDS]).toEqual([12, 16]);
  });

  it("P-collation: localeCompare orders [a-z0-9-] slugs as code units do, over 20,000 pairs", () => {
    const rng = mulberry32(307);
    const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789-";
    const slug = (): string => Array.from({ length: Math.floor(rng() * 7) }, () => alphabet[Math.floor(rng() * alphabet.length)]).join("");
    const codeUnits = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    const mismatches: [string, string][] = [];
    for (let k = 0; k < 20_000; k += 1) {
      const a = slug();
      const b = slug();
      if (Math.sign(a.localeCompare(b)) !== codeUnits(a, b)) mismatches.push([a, b]);
    }
    expect(mismatches).toEqual([]);
  });

  it("P-quirk: 'THA' on HQ reads market 'a', in the port and in Nest", () => {
    expect(resolveMerchandisingMarket("THA", HQ_ACCESS)).toEqual({ kind: "market", market: "a" });
    expect(NEST_ORACLE.resolveMerchandisingMarket("THA", HQ_ACCESS)).toEqual({ kind: "market", market: "a" });
  });
});
