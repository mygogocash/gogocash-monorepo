// What the golden recording of GET /admin/landing-rails asks Nest when its
// rails name offers that exist (W1 S2b, the hydrated-Offer serializer: the T
// group of op 17). Edit it only together with a fresh recording:
//   node packages/api-contract-golden/bin/record.ts --suite apps/admin-api/test/golden/landing-rails-offers.suite.ts --out apps/admin-api/test/golden/landing-rails-offers.golden.json
// Deterministic by construction (kit.ts): fixed ids and clock; the fuzz
// scenario's offers come from a seeded PRNG over driver BSON classes only.
//
// mongod stores _id first, so every offer starts with it; a root name that is
// integer-like would come before it in a JS object, so none is (nested ones
// are fine: Mongo keeps a subdocument's order).
//
// Every offer here is one the Worker must print byte for byte: the values it
// answers 503 for (apps/admin-api/src/w1/offer-json.ts) are proven in
// test/offer-json.spec.ts and test/landing-rails.spec.ts instead, because a
// replay compares every exchange. Seeds keep Mongo's live offer indexes
// valid: (source, offer_id) unique, provider_external_id unique per source
// when a string, and no two array values under one compound index.
import { Decimal128, Double, Int32, Long, ObjectId } from "mongodb";

import type { GoldenSuite, GoldenSuiteRequest } from "../../../../packages/api-contract-golden/src/index.ts";
import { adminDocument, ejson, signedAs } from "./kit.ts";
import mongooseOffers from "./landing-rails-offers.data.json" with { type: "json" };

const NOW = "2026-10-01T03:04:05.678Z";
const LR = "/admin/landing-rails";

/** The identities of landing-rails.suite.ts that read offers here. */
const who = (i: number): string => `66a0000000000000000017${i.toString(16).padStart(2, "0")}`;
const HQ_SUPER = who(1);
const HQ_VIEWER = who(2);
const TH_VIEWER = who(5);
const VN_TH_EDITOR = who(6);
const SEA_ACCOUNTANT = who(9);

const seedAuth = (): Record<string, unknown[]> => ({
  useradmins: [
    adminDocument(HQ_SUPER, { role: "superadmin" }),
    adminDocument(HQ_VIEWER, { role: "viewer", scope: { kind: "hq" } }),
    adminDocument(TH_VIEWER, { role: "viewer", scope: { kind: "country", countryCodes: ["TH"] } }),
    adminDocument(VN_TH_EDITOR, { role: "editor", scope: { kind: "country", countryCodes: ["vn", " Thailand "] } }),
    adminDocument(SEA_ACCOUNTANT, { role: "accountant", scope: { kind: "region", regionIds: ["sea"] } }),
  ],
  admin_regions: [
    ejson({ _id: new ObjectId("65d000000000000000000001"), slug: "sea", label: "SEA", countryCodes: ["TH", "VN", "PH", "LA"] }),
  ],
});

const railDoc = (n: number, fields: Record<string, unknown>): Record<string, unknown> =>
  ejson({ _id: new ObjectId(`65a00000000000000000b${n.toString(16).padStart(3, "0")}`), ...fields });

/** F<n>: an offer that exists; E<n>: an id no offer has. */
const F = (n: number): string => `65010000000000000000f1${n.toString(16).padStart(2, "0")}`;
const E = (n: number): string => `65010000000000000000${n.toString(16).padStart(4, "0")}`;
const entries = (...ids: string[]) => ids.map((offerId) => ({ offerId, cashback: "" }));

// ------------------------------------------------------------------ lr-offers: the plan's T group (op-17-plan.md §4.3.2)

const at = (iso: string): Date => new Date(iso);

/** F01–F08: each a family of the rules the serializer follows. */
const handOffers = (): Record<string, unknown>[] => [
  // F01 realistic: as Mongoose saves a new offer (_id first, defaults, timestamps, __v last).
  ejson({
    _id: new ObjectId(F(1)),
    offer_id: new Int32(500001),
    merchant_id: new Int32(400001),
    offer_name: "Synthetic Realistic",
    merchant_domains: ["realistic.example.test"],
    is_require_approval: new Int32(0),
    logo: "https://cdn.example.test/f01.png",
    tracking_period_mode: "auto",
    flow_type: "three_step",
    marketplace_store_offer: false,
    countries: "Thailand",
    countries_iso: ["TH"],
    commissions: [{ Fashion: "8%" }],
    special_commissions: [],
    commission_store: 4.2,
    extra_point: new Int32(1),
    product_type: [],
    upsize_start_date: null,
    upsize_end_date: null,
    upsize_start_time: null,
    upsize_end_time: null,
    upsize_special_commission: null,
    upsize_max_cap: null,
    source: "manual",
    partner_availability: "unknown",
    partner_last_sync_state: "never",
    affiliate_network_id: null,
    deeplink_store_id: null,
    status: "approved",
    is_global: false,
    is_platform: false,
    competitor_rates: [],
    createdAt: at("2026-09-01T00:00:00.000Z"),
    updatedAt: at("2026-09-30T00:00:00.000Z"),
    __v: new Int32(0),
  }),
  // F02 minimal legacy: every default lands first, in schema order, then the stored keys.
  ejson({ _id: new ObjectId(F(2)), offer_id: new Int32(500002), merchant_id: new Int32(400002), offer_name: "Synthetic Minimal" }),
  // F03 strings where numbers and booleans belong: init casts them; the label reads the cast value.
  ejson({
    _id: new ObjectId(F(3)),
    offer_id: new Int32(500003),
    merchant_id: "12",
    offer_name: "Synthetic Store String",
    commission_store: "3.5",
    is_global: "yes",
    disabled: "0",
    tracking_days: "  7 ",
    extra_point: "",
    __v: new Int32(2),
  }),
  // F04 a store rate that does not cast (key gone) and commissions that are not an array (wrapped).
  ejson({
    _id: new ObjectId(F(4)),
    offer_id: new Int32(500004),
    merchant_id: new Int32(400004),
    offer_name: "Synthetic Percent",
    commission_store: "5%",
    commissions: { x: "20%" },
    countries_iso: "TH",
    merchant_domains: [new Int32(5), true, null, "percent.example.test"],
  }),
  // F05 zero and null: null overwrites a default where it is stored; 0 gives no store label.
  ejson({
    _id: new ObjectId(F(5)),
    offer_id: new Int32(500005),
    merchant_id: new Int32(0),
    offer_name: "Synthetic Zero Null",
    commission_store: new Int32(0),
    commissions: null,
    extra_point: null,
    countries_iso: null,
    competitor_rates: null,
    logo_asset: null,
    status: null,
    max_cap: new Double(-0),
  }),
  // F06 dates and ids as strings: ISO and date-only strings, "" is null, a numeric string is ms, an upper-case ref id.
  ejson({
    _id: new ObjectId(F(6)),
    offer_id: new Int32(500006),
    merchant_id: new Int32(400006),
    offer_name: "Synthetic Dates",
    datetime_created: "2026-10-01T03:04:05Z",
    datetime_updated: "2026-09-30",
    reviewed_at: "",
    ops_alerted_at: "300000",
    partner_last_synced_at: "2026-10-01T10:04:05.678+07:00",
    brand_id: "65020000000000000000B006",
    allows_deep_linking: "yes",
    cashback_allowed: new Int32(1),
  }),
  // F07 subdocuments: unknown keys kept, an empty one dropped, document array elements never dropped.
  ejson({
    _id: new ObjectId(F(7)),
    offer_id: new Int32(500007),
    merchant_id: new Int32(400007),
    offer_name: "Synthetic Subdocs",
    logo_asset: { url: "https://cdn.example.test/f07.png", legacy_width: new Int32(64), uploaded_at: "2026-09-01", provider: new Int32(2) },
    banner_asset: {},
    competitor_rates: [{}, { platform: "shopback", net_rate_percent: "4.5", note: { a: {} } }, null, { caveat: "none", as_of: new Int32(5) }],
    offer_display_tags: { brand_category_enabled: true, brand_category_label: "", expire_in_days: null, nested: {} },
  }),
  // F08 cast failures, Infinity and unknown keys with empty values.
  ejson({
    _id: new ObjectId(F(8)),
    offer_id: Infinity,
    merchant_id: "abc",
    offer_name: "Synthetic Cast Fail",
    is_require_approval: "x",
    tracking_period_mode: { _id: "manual" },
    extra_store: "maybe",
    legacy: { a: {}, b: [{}], c: { d: [] }, "0": "an integer-like key is first in its object" },
    upsize_product_types: [],
    countries_iso: [["TH"]],
    commissions: [{ a: "7.5 %" }, "12%", [], null],
    source: "fuzz-f08",
  }),
];

const railsOffers = (): Record<string, unknown>[] => [
  railDoc(1, { railId: "trending", market: "TH", position: new Int32(0), brandsDesktop: entries(F(1), F(2), F(3)), brandsMobile: entries(F(4), F(1)) }),
  railDoc(2, { railId: "deals", market: "TH", position: new Int32(1), brands: entries(F(5), F(6), F(7), F(8), F(1).toUpperCase()) }),
  railDoc(3, { railId: "trending", market: "VN", position: new Int32(0), brands: entries(F(2), E(0x99)) }),
  railDoc(4, { railId: "ph", market: "PH", position: new Int32(0), brands: entries(E(0x98)) }),
];

/** The index of T-2 among lr-offers' exchanges: T-9 sends its ETag back. */
const T2_INDEX = 1;
const requestsT: GoldenSuiteRequest[] = [
  { method: "GET", path: LR, auth: signedAs(HQ_VIEWER) }, // T-1
  { method: "GET", path: `${LR}?market=TH`, auth: signedAs(HQ_VIEWER) }, // T-2
  { method: "GET", path: LR, auth: signedAs(TH_VIEWER) }, // T-3
  { method: "GET", path: `${LR}?market=VN`, auth: signedAs(VN_TH_EDITOR) }, // T-4
  { method: "HEAD", path: `${LR}?market=TH`, auth: signedAs(HQ_VIEWER) }, // T-5
  { method: "GET", path: `${LR}?market=PH`, auth: signedAs(HQ_VIEWER) }, // T-6
  { method: "GET", path: LR, auth: signedAs(SEA_ACCOUNTANT) }, // T-7
  { method: "GET", path: `${LR}?market=th`, auth: signedAs(HQ_VIEWER) }, // T-8
  { method: "GET", path: `${LR}?market=TH`, headers: { "if-none-match": `{{etag:${T2_INDEX}}}` }, auth: signedAs(HQ_VIEWER) }, // T-9
];

// ------------------------------------------------------------------ lr-offers-mongoose: as Nest's Mongoose wrote them

/** landing-rails-offers.data.json: eight offers written by Mongoose 9.9.5 (save, create, an upsert, an update, a raw legacy insert). */
const realOffers = mongooseOffers as Record<string, unknown>[];
const realIds = realOffers.map((offer) => (offer._id as { $oid: string }).$oid);

const railsMongoose = (): Record<string, unknown>[] => [
  railDoc(11, { railId: "realistic", market: "TH", position: new Int32(0), brandsDesktop: entries(...realIds), brandsMobile: entries(...realIds.slice(0, 3)) }),
  railDoc(12, { railId: "realistic", market: "VN", position: new Int32(0), brands: entries(realIds[1]!, realIds[3]!, realIds[6]!) }),
];

// ------------------------------------------------------------------ lr-offers-fuzz: a seeded corpus inside the portable domain

/** mulberry32. */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PATHS: Readonly<Record<string, readonly string[]>> = {
  String: ["offer_name", "description", "preview_url", "shop_now_url", "currency", "logo", "lookup_value", "tracking_period_mode", "tracking_mode", "confirm_mode", "flow_type", "tracking_subtitle", "confirm_subtitle", "categories", "categories_normalized", "countries", "tracking_link", "commission_tracking", "tracking_type", "directory_page", "logo_desktop", "logo_mobile", "offer_name_display", "banner", "logo_circle", "banner_mobile", "type", "upsize_start_date", "upsize_end_date", "upsize_start_time", "upsize_end_time", "sync_mode", "partner_display_name", "partner_description", "partner_availability", "partner_last_sync_state", "partner_last_sync_error", "tracking_hop_class", "tracking_hop_host", "tracking_hop_error", "tracking_liveness_applied_by_type", "tracking_liveness_applied_by_id", "tracking_liveness_applied_by_label", "tracking_liveness_unhide_override_reason", "affiliate_network_id", "deeplink_store_id", "status", "reviewed_by", "rejection_reason", "default_country", "policy_category_id", "custom_terms", "note_to_user", "app_deeplink"],
  Number: ["merchant_id", "is_require_approval", "validation_terms", "payment_terms", "tracking_days", "confirm_days", "provider_offer_id", "provider_merchant_id", "manual_policy_reserved_by_offer_id", "commission_store", "max_cap", "extra_store_sort", "extra_point", "upsize_special_commission", "upsize_max_cap", "tracking_hop_status", "tracking_hop_remap_previous_offer_id", "tracking_hop_remap_next_offer_id", "tracking_relink_from_offer_id", "tracking_relink_to_offer_id", "consecutive_mint_failures", "__v"],
  Boolean: ["allows_deep_linking", "marketplace_store_offer", "disabled", "extra_store", "all_product_types", "upsize_all_product_types", "tracking_liveness_skip_auto_hide", "cashback_allowed", "is_global", "is_platform"],
  Date: ["datetime_updated", "datetime_created", "partner_last_synced_at", "tracking_hop_probed_at", "tracking_relinked_at", "tracking_liveness_applied_at", "mint_circuit_last_failure_at", "mint_circuit_updated_at", "reviewed_at", "ops_alerted_at", "createdAt", "updatedAt"],
  Ref: ["brand_id"],
  StringArray: ["merchant_domains", "countries_iso"],
  MixedArray: ["commissions", "special_commissions", "product_type"],
  Mixed: ["offer_display_tags", "upsize_product_types"],
  Asset: ["logo_asset", "banner_asset"],
  Rates: ["competitor_rates"],
};
/** Fields under a compound index: never an array, so two of them can never be parallel arrays. */
const NO_ARRAY = new Set(["status", "ops_alerted_at", "createdAt", "offer_name", "offer_name_display", "extra_point", "brand_id", "countries", "tracking_hop_class", "tracking_hop_probed_at", "provider_offer_id", "provider_merchant_id"]);

function fuzzOffers(seed: number, count: number): Record<string, unknown>[] {
  const rnd = prng(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rnd() * items.length)]!;
  const chance = (p: number): boolean => rnd() < p;
  const int = (lo: number, hi: number): number => lo + Math.floor(rnd() * (hi - lo + 1));
  const STRINGS = ["", "abc", " padded ", "Trending Brands", "12", "1.5", "-0", "0x10", "1e3", "Infinity", "NaN", "true", "false", "yes", "no", "1", "0", "300000", "65010000000000000000ABCD", "5%", "%5", "7.5 %", "abc12%", "  4  ", "✈️ Travel", "ไทย", "a\u0000b", "1e400", "0.1", "2.555%", "12%", " 20 % off", "TH"];
  const number = (): unknown =>
    pick([new Int32(0), new Int32(1), new Int32(-1), new Int32(5), new Int32(2147483647), new Double(0), new Double(-0), 1.5, 2.555, 1e21, 5e-324, NaN, Infinity, -Infinity, 0.1, 3.5, 70.12345, new Double(100), Long.fromNumber(3), Long.fromString("9007199254740992")]);
  const date = (): Date => pick([new Date(Date.UTC(2026, 9, 1, 3, 4, 5, 678)), new Date(0), new Date(-86400000), new Date(Date.UTC(1999, 0, 1)), new Date(8.64e15), new Date(-8.64e15)]);
  const oid = (): ObjectId => pick([new ObjectId("65010000000000000000e001"), new ObjectId("123456789012345678901234"), new ObjectId("66b0aaaaaaaaaaaaaaaaaaaa")]);
  const KEYS = ["a", "b", "x", "rate", "label", "nested", "v", "0", "17", "a.b", "_id", "shop", "Health & Beauty."];
  const free = (depth = 0): unknown => {
    const k = rnd();
    if (depth < 3 && k < 0.18) return Object.fromEntries(Array.from({ length: int(0, 3) }, () => [pick(KEYS), free(depth + 1)]));
    if (depth < 3 && k < 0.3) return Array.from({ length: int(0, 3) }, () => free(depth + 1));
    if (k < 0.52) return pick(STRINGS);
    if (k < 0.68) return number();
    if (k < 0.74) return chance(0.5);
    if (k < 0.8) return null;
    if (k < 0.88) return date();
    if (k < 0.95) return oid();
    return pick(["", 0, false]);
  };
  const stringish = (): unknown =>
    pick<() => unknown>([() => pick(STRINGS), number, () => chance(0.5), oid, () => ({ _id: pick(["str-id", "", "65010000000000000000e001"]), other: 1 }), () => ({ a: 1 }), () => ({}), () => [pick(STRINGS)], () => ({ _id: 5 })])();
  // A Decimal128 only where a numeric column keeps its text (a root Number path other than __v):
  // read back from the bytes extras it has no text, and the Worker answers 503.
  const numberish = (decimal = false): unknown =>
    pick<() => unknown>([
      number,
      number,
      number,
      () => pick(STRINGS),
      () => chance(0.5),
      date,
      () => (decimal ? Decimal128.fromString(pick(["2.50", "12345678901234567890.5", "NaN", "Infinity"])) : number()),
      () => ({ _id: pick([5, "7", null, "x", true, new Date(0), { a: 1 }, [1]]) }),
      () => ({ a: 5 }),
      () => [5],
      () => [],
    ])();
  const booleanish = (): unknown =>
    pick<() => unknown>([() => chance(0.5), () => pick(["true", "false", "yes", "no", "1", "0", "TRUE", "", "2"]), () => pick([new Int32(1), new Int32(0), new Double(1), new Double(-0), new Int32(2), NaN]), oid, date, () => ({}), () => [true]])();
  const dateish = (): unknown =>
    pick<() => unknown>([date, date, () => pick(["", "2026-10-01", "2026-10-01T03:04:05Z", "2026-10-01T03:04:05.678+07:00", "2026-10-01T03:04Z", "2026-02-30", "2026-13-01T00:00:00Z", "300000", "-300000", "1e6", "Infinity"]), () => pick([new Int32(5), 1.5e12, -1, NaN, Infinity, 8.64e15, 9e15]), () => chance(0.5), () => ({}), () => ({ a: 1 })])();
  const asset = (): unknown => {
    const k = rnd();
    if (k < 0.08) return date();
    if (k < 0.16) return pick<unknown>(["str", new Int32(5), true, [], [{ url: "x" }]]);
    const out: Record<string, unknown> = {};
    for (const key of ["provider", "ownership", "owner_key", "url", "bucket", "object_key", "sha256", "original_name", "content_type"]) {
      if (chance(0.4)) out[key] = chance(0.8) ? pick(["r2", "command-owned", "https://cdn.example.test/a.png", "k1", "image/png"]) : stringish();
    }
    if (chance(0.4)) out.uploaded_at = chance(0.7) ? date() : dateish();
    if (chance(0.25)) out[pick(["extra", "legacy_url", "0", "a.b"])] = free(1);
    return out;
  };
  const rate = (): unknown => {
    const k = rnd();
    if (k < 0.12) return pick<unknown>([null, "", new Int32(0), false, NaN, new Double(-0), date()]);
    const out: Record<string, unknown> = {};
    if (chance(0.6)) out.platform = chance(0.8) ? pick(["shopback", "magpie"]) : stringish();
    if (chance(0.6)) out.net_rate_percent = chance(0.8) ? pick<unknown>([new Int32(5), 7.25, new Double(0)]) : numberish();
    if (chance(0.6)) out.as_of = chance(0.8) ? "2026-10-01" : stringish();
    if (chance(0.6)) out.caveat = chance(0.8) ? pick(["none", "in_app_only"]) : stringish();
    if (chance(0.2)) out[pick(["note", "src", "9"])] = free(1);
    return out;
  };
  // An ObjectId directly in commissions feeds its bytes to the label: the Worker answers 503.
  const notObjectId = (value: unknown): unknown => (value instanceof ObjectId ? "was-an-object-id" : value);
  const percentRow = (): unknown =>
    pick<unknown>([{ a: "7.5 %" }, { x: "20%" }, { rate: "12%", label: "Shop" }, {}, { a: 5 }, { a: ["9%"] }, { "Health & Beauty.": "6%" }, { "0": "11%", z: "3%" }, { n: { deep: "50%" } }, { d: new Date(0), p: "4%" }, { o: new ObjectId("65010000000000000000e001") }]);
  const generate: Readonly<Record<string, () => unknown>> = {
    String: stringish,
    Number: () => numberish(true),
    Boolean: booleanish,
    Date: dateish,
    Ref: () => pick<unknown>([oid(), oid(), "65010000000000000000ABCD", "65010000000000000000abcd", "nope", "aaaaaaaaaaaa", new Int32(5), true, new Date(0)]),
    StringArray: () =>
      chance(0.25)
        ? pick<unknown>(["TH", new Int32(5), { a: 1 }, { _id: "x" }, true])
        : Array.from({ length: int(0, 4) }, () => pick<unknown>([pick(STRINGS), number(), null, oid(), true, { _id: "id-as-string" }, { a: 1 }, [1]])),
    MixedArray: () =>
      chance(0.2)
        ? pick<unknown>([percentRow(), pick(STRINGS), number(), {}, date()])
        : Array.from({ length: int(0, 4) }, () => pick<unknown>([percentRow(), percentRow(), pick(STRINGS), number(), null, [], ["5%"], {}, date(), notObjectId(free(1))])),
    Mixed: () => free(0),
    Asset: asset,
    Rates: () => (chance(0.2) ? rate() : Array.from({ length: int(0, 3) }, rate)),
  };
  const offers: Record<string, unknown>[] = [];
  for (let n = 0; n < count; n++) {
    const fields: [string, unknown][] = [["_id", new ObjectId(`65010000000000000000${(0xa000 + n).toString(16)}`)]];
    // (source, offer_id) unique: one of the two is this offer's own.
    if (chance(0.7)) {
      fields.push(["offer_id", new Int32(700000 + n)]);
      if (chance(0.6)) fields.push(["source", pick(["involve", "manual", "optimise", "accesstrade", "impact", ""])]);
    } else {
      fields.push(["source", `fuzz-${n}`]);
      if (chance(0.7)) fields.push(["offer_id", numberish()]);
    }
    if (chance(0.3)) fields.push(["provider_external_id", chance(0.7) ? `ext-${n}` : pick<unknown>([null, new Int32(n), true])]);
    const density = pick([0.15, 0.4, 0.7, 0.95]);
    for (const [type, paths] of Object.entries(PATHS)) {
      for (const path of paths) {
        if (!chance(density)) continue;
        let value = chance(0.08) ? null : path === "__v" ? numberish() : generate[type]!();
        if (NO_ARRAY.has(path) && Array.isArray(value)) value = null;
        fields.push([path, value]);
      }
    }
    for (let u = int(0, 3); u > 0; u--) fields.push([pick(["legacy_rate", "extra", "commission_rate", "id", "notes", "meta", "z_last", "Offer", "v2"]), free(0)]);
    // Any order but _id's: mongod stores _id first. (A JS object puts an integer-like name first, so none is a root name here.)
    for (let i = fields.length - 1; i > 1; i--) {
      const j = 1 + Math.floor(rnd() * i);
      [fields[i], fields[j]] = [fields[j]!, fields[i]!];
    }
    offers.push(ejson(Object.fromEntries(fields)));
  }
  return offers;
}

const FUZZ_COUNT = 96;
const fuzz = fuzzOffers(1702, FUZZ_COUNT);
const fuzzIds = fuzz.map((offer) => (offer._id as { $oid: string }).$oid);

/** Three rails, each naming 16 offers per device list: the legacy read prints all 96 fuzz offers. */
const railsFuzz = (): Record<string, unknown>[] =>
  Array.from({ length: 3 }, (_, k) =>
    railDoc(21 + k, {
      railId: `fuzz-${k}`,
      market: k === 2 ? "VN" : "TH",
      position: new Int32(k),
      brandsDesktop: entries(...fuzzIds.slice(k * 32, k * 32 + 16)),
      brandsMobile: entries(...fuzzIds.slice(k * 32 + 16, k * 32 + 32)),
    }),
  );

const suite: GoldenSuite = {
  op: "GET /admin/landing-rails",
  scenarios: [
    {
      name: "lr-offers",
      now: NOW,
      collections: { ...seedAuth(), landingrailconfigs: railsOffers(), offers: handOffers() },
      requests: requestsT,
    },
    {
      name: "lr-offers-mongoose",
      now: NOW,
      collections: { ...seedAuth(), landingrailconfigs: railsMongoose(), offers: realOffers },
      requests: [
        { method: "GET", path: LR, auth: signedAs(HQ_VIEWER) }, // M-1: legacy, both rails
        { method: "GET", path: LR, auth: signedAs(TH_VIEWER) }, // M-2: TH
      ],
    },
    {
      name: "lr-offers-fuzz",
      now: NOW,
      collections: { ...seedAuth(), landingrailconfigs: railsFuzz(), offers: fuzz },
      requests: [
        { method: "GET", path: LR, auth: signedAs(HQ_SUPER) }, // Z-1: legacy, all 96 offers
        { method: "GET", path: `${LR}?market=VN`, auth: signedAs(HQ_VIEWER) }, // Z-2: one rail
      ],
    },
  ],
};

export default suite;
