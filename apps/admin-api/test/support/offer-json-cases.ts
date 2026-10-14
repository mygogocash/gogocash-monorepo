// The documents test/offer-json.spec.ts serializes, one per rule of
// src/w1/offer-json.ts. Built with the driver's BSON classes only, so the S2b
// probe (real Mongoose 9.9.5, plans/s2b/probe/oracle.cjs) reads the very same
// bytes; the spec holds what Mongoose printed for each, verbatim.
import { Decimal128, Double, Int32, Long, ObjectId } from "mongodb";

const id = (n: number): ObjectId => new ObjectId(`65010000000000000000c${n.toString(16).padStart(3, "0")}`);
const at = (iso: string): Date => new Date(iso);

/** Each case: a stored Offer document as the driver hands it to Mongoose. */
export const OFFER_JSON_CASES: readonly { readonly name: string; readonly doc: Record<string, unknown> }[] = [
  { name: "J01 only an _id: every default first, in schema order, then _id, then competitor_rates' [] last", doc: { _id: id(1) } },
  {
    name: "J02 a stored key replaces its default where it is stored",
    doc: { _id: id(2), status: "pending_review", offer_name: "Order", extra_point: new Int32(3), source: "manual", is_global: true, competitor_rates: [] },
  },
  {
    name: "J03 Number casts: strings, booleans, a Date, an object's _id, '' and Infinity",
    doc: {
      _id: id(3),
      offer_id: "12",
      merchant_id: " 0x10 ",
      validation_terms: true,
      payment_terms: at("2026-10-01T00:00:00.000Z"),
      tracking_days: { _id: "7", note: "x" },
      confirm_days: { _id: null },
      max_cap: "",
      extra_store_sort: "Infinity",
      commission_store: "1e3",
      __v: new Double(-0),
    },
  },
  {
    name: "J04 Boolean, String and ref casts",
    doc: {
      _id: id(4),
      disabled: "yes",
      extra_store: new Int32(0),
      is_global: "1",
      is_platform: new Double(-0),
      offer_name: new Int32(42),
      description: false,
      logo: id(99),
      currency: { _id: "THB", extra: 1 },
      tracking_link: 1e21,
      brand_id: "65020000000000000000ABCD",
    },
  },
  {
    name: "J05 Date casts: ISO, date only, offset, '', numeric text and a number",
    doc: {
      _id: id(5),
      datetime_created: "2026-10-01T03:04:05Z",
      datetime_updated: "2026-09-30",
      partner_last_synced_at: "2026-10-01T10:04:05.678+07:00",
      reviewed_at: "",
      ops_alerted_at: "300000",
      tracking_hop_probed_at: new Int32(5),
      tracking_relinked_at: "2026-02-30",
      createdAt: at("2026-10-01T03:04:05.678Z"),
    },
  },
  {
    name: "J06 failed casts leave the key out, default included; a failed document array gets [] last",
    doc: {
      _id: id(6),
      is_require_approval: "x",
      tracking_period_mode: { a: 1 },
      merchant_id: [5],
      disabled: "maybe",
      brand_id: "nope",
      datetime_created: true,
      logo_asset: "not an object",
      competitor_rates: ["str"],
      countries_iso: [{ a: 1 }],
      reviewed_at: "2026-13-01T00:00:00Z",
    },
  },
  {
    name: "J07 null is kept, and replaces a default where it is stored",
    doc: { _id: id(7), source: null, extra_point: null, commissions: null, competitor_rates: null, logo_asset: null, is_global: null, offer_name: null },
  },
  {
    name: "J08 unknown keys: kept; a plain object copied with empties dropped; arrays kept as they are",
    doc: {
      _id: id(8),
      legacy: { a: {}, b: [{}], c: { d: [] }, "0": "integer-like first", "x.y": 1 },
      id: "an id field",
      commission_rate: "3%",
      empty: {},
      list: [{}, [], { e: {} }],
      when: at("2026-01-02T03:04:05.000Z"),
      ref: id(98),
    },
  },
  {
    name: "J09 single nested subdocuments: cast, unknown keys kept, an empty one dropped, a Date is an empty one",
    doc: {
      _id: id(9),
      logo_asset: { url: "https://cdn.example.test/j09.png", legacy_width: new Int32(64), uploaded_at: "2026-09-01", provider: new Int32(2), nested: { a: {} } },
      banner_asset: at("2026-01-01T00:00:00.000Z"),
    },
  },
  {
    name: "J10 a document array: elements never dropped, falsy elements kept, a Date element empty, a non-array wrapped",
    doc: {
      _id: id(10),
      competitor_rates: [{}, { platform: "shopback", net_rate_percent: "4.5", as_of: new Int32(5), note: { a: {} } }, null, 0, "", false, at("2026-01-01T00:00:00.000Z")],
    },
  },
  {
    name: "J11 Mixed and arrays of Mixed: Decimal128 text, Dates, NaN and -0, a non-array wrapped",
    doc: {
      _id: id(11),
      offer_display_tags: { brand_category_enabled: true, empty: {}, deep: { deeper: {} }, rate: Decimal128.fromString("2.50"), when: at("2026-10-01T00:00:00.000Z"), nan: NaN, negzero: new Double(-0) },
      upsize_product_types: {},
      special_commissions: { only: "one" },
      product_type: [{}, { a: [] }, Long.fromNumber(7), 5e-324],
    },
  },
  {
    name: "J12 arrays of String: a non-array wrapped, numbers and booleans as text, null kept, an ObjectId as hex",
    doc: { _id: id(12), merchant_domains: "one.example.test", countries_iso: [new Int32(5), true, null, "TH", id(97), { _id: "id-text" }] },
  },
  { name: "J13 label: a store rate", doc: { _id: id(13), commission_store: new Int32(5), commissions: [{ a: "99%" }] } },
  { name: "J14 label: a store rate as text", doc: { _id: id(14), commission_store: "3.5" } },
  { name: "J15 label: a store rate that does not cast falls back to the partner rate x 0.7", doc: { _id: id(15), commission_store: "5%", commissions: [{ x: "20%" }, "12%", ["9%"]] } },
  { name: "J16 label: zero, then commissions as one object", doc: { _id: id(16), commission_store: new Int32(0), commissions: { x: "20%" } } },
  { name: "J17 label: a store rate cut to two decimals, never rounded", doc: { _id: id(17), commission_store: 2.555, commissions: [] } },
  { name: "J18 label: a Decimal128 store rate", doc: { _id: id(18), commission_store: Decimal128.fromString("12345678901234567890.5") } },
  {
    name: "J19 numbers JSON prints as Nest prints them",
    doc: { _id: id(19), offer_id: 1e21, merchant_id: 5e-324, max_cap: new Double(-0), tracking_hop_status: Long.fromString("9007199254740992"), upsize_max_cap: NaN },
  },
];
