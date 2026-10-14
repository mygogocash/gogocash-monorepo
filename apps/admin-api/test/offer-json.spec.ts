import { BSON, ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";

// The hydrated-Offer serializer (W1 S2b) as a pure function, against real
// Mongoose. Each case's document (test/support/offer-json-cases.ts) is read
// the way src/w1/offer-row.ts reads a typed or EJSON cell (canonical EJSON
// through the kernel's decoder), and NEST holds what Mongoose 9.9.5 printed
// for the same BSON on the query path Nest takes (createModel, $init,
// JSON.stringify). The landing-rails offers golden proves the same rules end
// to end through the real Nest app; test/offer-row.spec.ts proves the rows.
import { BsonOpaque, fromCanonicalEjson } from "../../../packages/workers-kernel/src/bson/decode.ts";
import { OFFER_SCHEMA_MONGOOSE, OfferNotPortable, serializeHydratedOffer } from "../src/w1/offer-json.ts";
import { OFFER_JSON_CASES } from "./support/offer-json-cases.ts";

/** The document as the driver hands it to Mongoose, in the kernel's terms (an ObjectId or a Decimal128 is a BsonOpaque). */
const lean = (doc: Record<string, unknown>): Record<string, unknown> =>
  fromCanonicalEjson(BSON.EJSON.serialize(doc, { relaxed: false })) as Record<string, unknown>;

/** What Mongoose 9.9.5 printed for each case (plans/s2b/probe/oracle.cjs; the same under TZ=UTC and TZ=America/New_York). */
const NEST: Readonly<Record<string, { readonly json: string; readonly cashback: string }>> = {
  "J01 only an _id: every default first, in schema order, then _id, then competitor_rates' [] last": {
    json: "{\"merchant_domains\":[],\"is_require_approval\":0,\"tracking_period_mode\":\"auto\",\"flow_type\":\"three_step\",\"marketplace_store_offer\":false,\"countries_iso\":[],\"commissions\":[],\"special_commissions\":[],\"extra_point\":1,\"product_type\":[],\"upsize_start_date\":null,\"upsize_end_date\":null,\"upsize_start_time\":null,\"upsize_end_time\":null,\"upsize_special_commission\":null,\"upsize_max_cap\":null,\"source\":\"involve\",\"partner_availability\":\"unknown\",\"partner_last_sync_state\":\"never\",\"affiliate_network_id\":null,\"deeplink_store_id\":null,\"status\":\"approved\",\"is_global\":false,\"is_platform\":false,\"_id\":\"65010000000000000000c001\",\"competitor_rates\":[]}",
    cashback: "",
  },
  "J02 a stored key replaces its default where it is stored": {
    json: "{\"merchant_domains\":[],\"is_require_approval\":0,\"tracking_period_mode\":\"auto\",\"flow_type\":\"three_step\",\"marketplace_store_offer\":false,\"countries_iso\":[],\"commissions\":[],\"special_commissions\":[],\"product_type\":[],\"upsize_start_date\":null,\"upsize_end_date\":null,\"upsize_start_time\":null,\"upsize_end_time\":null,\"upsize_special_commission\":null,\"upsize_max_cap\":null,\"partner_availability\":\"unknown\",\"partner_last_sync_state\":\"never\",\"affiliate_network_id\":null,\"deeplink_store_id\":null,\"is_platform\":false,\"_id\":\"65010000000000000000c002\",\"status\":\"pending_review\",\"offer_name\":\"Order\",\"extra_point\":3,\"source\":\"manual\",\"is_global\":true,\"competitor_rates\":[]}",
    cashback: "",
  },
  "J03 Number casts: strings, booleans, a Date, an object's _id, '' and Infinity": {
    json: "{\"merchant_domains\":[],\"is_require_approval\":0,\"tracking_period_mode\":\"auto\",\"flow_type\":\"three_step\",\"marketplace_store_offer\":false,\"countries_iso\":[],\"commissions\":[],\"special_commissions\":[],\"extra_point\":1,\"product_type\":[],\"upsize_start_date\":null,\"upsize_end_date\":null,\"upsize_start_time\":null,\"upsize_end_time\":null,\"upsize_special_commission\":null,\"upsize_max_cap\":null,\"source\":\"involve\",\"partner_availability\":\"unknown\",\"partner_last_sync_state\":\"never\",\"affiliate_network_id\":null,\"deeplink_store_id\":null,\"status\":\"approved\",\"is_global\":false,\"is_platform\":false,\"_id\":\"65010000000000000000c003\",\"offer_id\":12,\"merchant_id\":16,\"validation_terms\":1,\"payment_terms\":1790812800000,\"tracking_days\":7,\"confirm_days\":null,\"max_cap\":null,\"extra_store_sort\":null,\"commission_store\":1000,\"__v\":0,\"competitor_rates\":[]}",
    cashback: "1000%",
  },
  "J04 Boolean, String and ref casts": {
    json: "{\"merchant_domains\":[],\"is_require_approval\":0,\"tracking_period_mode\":\"auto\",\"flow_type\":\"three_step\",\"marketplace_store_offer\":false,\"countries_iso\":[],\"commissions\":[],\"special_commissions\":[],\"extra_point\":1,\"product_type\":[],\"upsize_start_date\":null,\"upsize_end_date\":null,\"upsize_start_time\":null,\"upsize_end_time\":null,\"upsize_special_commission\":null,\"upsize_max_cap\":null,\"source\":\"involve\",\"partner_availability\":\"unknown\",\"partner_last_sync_state\":\"never\",\"affiliate_network_id\":null,\"deeplink_store_id\":null,\"status\":\"approved\",\"_id\":\"65010000000000000000c004\",\"disabled\":true,\"extra_store\":false,\"is_global\":true,\"is_platform\":false,\"offer_name\":\"42\",\"description\":\"false\",\"logo\":\"65010000000000000000c063\",\"currency\":\"THB\",\"tracking_link\":\"1e+21\",\"brand_id\":\"65020000000000000000abcd\",\"competitor_rates\":[]}",
    cashback: "",
  },
  "J05 Date casts: ISO, date only, offset, '', numeric text and a number": {
    json: "{\"merchant_domains\":[],\"is_require_approval\":0,\"tracking_period_mode\":\"auto\",\"flow_type\":\"three_step\",\"marketplace_store_offer\":false,\"countries_iso\":[],\"commissions\":[],\"special_commissions\":[],\"extra_point\":1,\"product_type\":[],\"upsize_start_date\":null,\"upsize_end_date\":null,\"upsize_start_time\":null,\"upsize_end_time\":null,\"upsize_special_commission\":null,\"upsize_max_cap\":null,\"source\":\"involve\",\"partner_availability\":\"unknown\",\"partner_last_sync_state\":\"never\",\"affiliate_network_id\":null,\"deeplink_store_id\":null,\"status\":\"approved\",\"is_global\":false,\"is_platform\":false,\"_id\":\"65010000000000000000c005\",\"datetime_created\":\"2026-10-01T03:04:05.000Z\",\"datetime_updated\":\"2026-09-30T00:00:00.000Z\",\"partner_last_synced_at\":\"2026-10-01T03:04:05.678Z\",\"reviewed_at\":null,\"ops_alerted_at\":\"1970-01-01T00:05:00.000Z\",\"tracking_hop_probed_at\":\"1970-01-01T00:00:00.005Z\",\"tracking_relinked_at\":\"2026-03-02T00:00:00.000Z\",\"createdAt\":\"2026-10-01T03:04:05.678Z\",\"competitor_rates\":[]}",
    cashback: "",
  },
  "J06 failed casts leave the key out, default included; a failed document array gets [] last": {
    json: "{\"merchant_domains\":[],\"flow_type\":\"three_step\",\"marketplace_store_offer\":false,\"commissions\":[],\"special_commissions\":[],\"extra_point\":1,\"product_type\":[],\"upsize_start_date\":null,\"upsize_end_date\":null,\"upsize_start_time\":null,\"upsize_end_time\":null,\"upsize_special_commission\":null,\"upsize_max_cap\":null,\"source\":\"involve\",\"partner_availability\":\"unknown\",\"partner_last_sync_state\":\"never\",\"affiliate_network_id\":null,\"deeplink_store_id\":null,\"status\":\"approved\",\"is_global\":false,\"is_platform\":false,\"_id\":\"65010000000000000000c006\",\"competitor_rates\":[]}",
    cashback: "",
  },
  "J07 null is kept, and replaces a default where it is stored": {
    json: "{\"merchant_domains\":[],\"is_require_approval\":0,\"tracking_period_mode\":\"auto\",\"flow_type\":\"three_step\",\"marketplace_store_offer\":false,\"countries_iso\":[],\"special_commissions\":[],\"product_type\":[],\"upsize_start_date\":null,\"upsize_end_date\":null,\"upsize_start_time\":null,\"upsize_end_time\":null,\"upsize_special_commission\":null,\"upsize_max_cap\":null,\"partner_availability\":\"unknown\",\"partner_last_sync_state\":\"never\",\"affiliate_network_id\":null,\"deeplink_store_id\":null,\"status\":\"approved\",\"is_platform\":false,\"_id\":\"65010000000000000000c007\",\"source\":null,\"extra_point\":null,\"commissions\":null,\"competitor_rates\":null,\"logo_asset\":null,\"is_global\":null,\"offer_name\":null}",
    cashback: "",
  },
  "J08 unknown keys: kept; a plain object copied with empties dropped; arrays kept as they are": {
    json: "{\"merchant_domains\":[],\"is_require_approval\":0,\"tracking_period_mode\":\"auto\",\"flow_type\":\"three_step\",\"marketplace_store_offer\":false,\"countries_iso\":[],\"commissions\":[],\"special_commissions\":[],\"extra_point\":1,\"product_type\":[],\"upsize_start_date\":null,\"upsize_end_date\":null,\"upsize_start_time\":null,\"upsize_end_time\":null,\"upsize_special_commission\":null,\"upsize_max_cap\":null,\"source\":\"involve\",\"partner_availability\":\"unknown\",\"partner_last_sync_state\":\"never\",\"affiliate_network_id\":null,\"deeplink_store_id\":null,\"status\":\"approved\",\"is_global\":false,\"is_platform\":false,\"_id\":\"65010000000000000000c008\",\"legacy\":{\"0\":\"integer-like first\",\"b\":[{}],\"c\":{\"d\":[]},\"x.y\":1},\"id\":\"an id field\",\"commission_rate\":\"3%\",\"list\":[{},[],{}],\"when\":\"2026-01-02T03:04:05.000Z\",\"ref\":\"65010000000000000000c062\",\"competitor_rates\":[]}",
    cashback: "",
  },
  "J09 single nested subdocuments: cast, unknown keys kept, an empty one dropped, a Date is an empty one": {
    json: "{\"merchant_domains\":[],\"is_require_approval\":0,\"tracking_period_mode\":\"auto\",\"flow_type\":\"three_step\",\"marketplace_store_offer\":false,\"countries_iso\":[],\"commissions\":[],\"special_commissions\":[],\"extra_point\":1,\"product_type\":[],\"upsize_start_date\":null,\"upsize_end_date\":null,\"upsize_start_time\":null,\"upsize_end_time\":null,\"upsize_special_commission\":null,\"upsize_max_cap\":null,\"source\":\"involve\",\"partner_availability\":\"unknown\",\"partner_last_sync_state\":\"never\",\"affiliate_network_id\":null,\"deeplink_store_id\":null,\"status\":\"approved\",\"is_global\":false,\"is_platform\":false,\"_id\":\"65010000000000000000c009\",\"logo_asset\":{\"url\":\"https://cdn.example.test/j09.png\",\"legacy_width\":64,\"uploaded_at\":\"2026-09-01T00:00:00.000Z\",\"provider\":\"2\"},\"competitor_rates\":[]}",
    cashback: "",
  },
  "J10 a document array: elements never dropped, falsy elements kept, a Date element empty, a non-array wrapped": {
    json: "{\"merchant_domains\":[],\"is_require_approval\":0,\"tracking_period_mode\":\"auto\",\"flow_type\":\"three_step\",\"marketplace_store_offer\":false,\"countries_iso\":[],\"commissions\":[],\"special_commissions\":[],\"extra_point\":1,\"product_type\":[],\"upsize_start_date\":null,\"upsize_end_date\":null,\"upsize_start_time\":null,\"upsize_end_time\":null,\"upsize_special_commission\":null,\"upsize_max_cap\":null,\"source\":\"involve\",\"partner_availability\":\"unknown\",\"partner_last_sync_state\":\"never\",\"affiliate_network_id\":null,\"deeplink_store_id\":null,\"status\":\"approved\",\"is_global\":false,\"is_platform\":false,\"_id\":\"65010000000000000000c00a\",\"competitor_rates\":[{},{\"platform\":\"shopback\",\"net_rate_percent\":4.5,\"as_of\":\"5\"},null,0,\"\",false,{}]}",
    cashback: "",
  },
  "J11 Mixed and arrays of Mixed: Decimal128 text, Dates, NaN and -0, a non-array wrapped": {
    json: "{\"merchant_domains\":[],\"is_require_approval\":0,\"tracking_period_mode\":\"auto\",\"flow_type\":\"three_step\",\"marketplace_store_offer\":false,\"countries_iso\":[],\"commissions\":[],\"extra_point\":1,\"upsize_start_date\":null,\"upsize_end_date\":null,\"upsize_start_time\":null,\"upsize_end_time\":null,\"upsize_special_commission\":null,\"upsize_max_cap\":null,\"source\":\"involve\",\"partner_availability\":\"unknown\",\"partner_last_sync_state\":\"never\",\"affiliate_network_id\":null,\"deeplink_store_id\":null,\"status\":\"approved\",\"is_global\":false,\"is_platform\":false,\"_id\":\"65010000000000000000c00b\",\"offer_display_tags\":{\"brand_category_enabled\":true,\"rate\":{\"$numberDecimal\":\"2.50\"},\"when\":\"2026-10-01T00:00:00.000Z\",\"nan\":null,\"negzero\":0},\"special_commissions\":[{\"only\":\"one\"}],\"product_type\":[{},{\"a\":[]},7,5e-324],\"competitor_rates\":[]}",
    cashback: "",
  },
  "J12 arrays of String: a non-array wrapped, numbers and booleans as text, null kept, an ObjectId as hex": {
    json: "{\"is_require_approval\":0,\"tracking_period_mode\":\"auto\",\"flow_type\":\"three_step\",\"marketplace_store_offer\":false,\"commissions\":[],\"special_commissions\":[],\"extra_point\":1,\"product_type\":[],\"upsize_start_date\":null,\"upsize_end_date\":null,\"upsize_start_time\":null,\"upsize_end_time\":null,\"upsize_special_commission\":null,\"upsize_max_cap\":null,\"source\":\"involve\",\"partner_availability\":\"unknown\",\"partner_last_sync_state\":\"never\",\"affiliate_network_id\":null,\"deeplink_store_id\":null,\"status\":\"approved\",\"is_global\":false,\"is_platform\":false,\"_id\":\"65010000000000000000c00c\",\"merchant_domains\":[\"one.example.test\"],\"countries_iso\":[\"5\",\"true\",null,\"TH\",\"65010000000000000000c061\",\"id-text\"],\"competitor_rates\":[]}",
    cashback: "",
  },
  "J13 label: a store rate": {
    json: "{\"merchant_domains\":[],\"is_require_approval\":0,\"tracking_period_mode\":\"auto\",\"flow_type\":\"three_step\",\"marketplace_store_offer\":false,\"countries_iso\":[],\"special_commissions\":[],\"extra_point\":1,\"product_type\":[],\"upsize_start_date\":null,\"upsize_end_date\":null,\"upsize_start_time\":null,\"upsize_end_time\":null,\"upsize_special_commission\":null,\"upsize_max_cap\":null,\"source\":\"involve\",\"partner_availability\":\"unknown\",\"partner_last_sync_state\":\"never\",\"affiliate_network_id\":null,\"deeplink_store_id\":null,\"status\":\"approved\",\"is_global\":false,\"is_platform\":false,\"_id\":\"65010000000000000000c00d\",\"commission_store\":5,\"commissions\":[{\"a\":\"99%\"}],\"competitor_rates\":[]}",
    cashback: "5%",
  },
  "J14 label: a store rate as text": {
    json: "{\"merchant_domains\":[],\"is_require_approval\":0,\"tracking_period_mode\":\"auto\",\"flow_type\":\"three_step\",\"marketplace_store_offer\":false,\"countries_iso\":[],\"commissions\":[],\"special_commissions\":[],\"extra_point\":1,\"product_type\":[],\"upsize_start_date\":null,\"upsize_end_date\":null,\"upsize_start_time\":null,\"upsize_end_time\":null,\"upsize_special_commission\":null,\"upsize_max_cap\":null,\"source\":\"involve\",\"partner_availability\":\"unknown\",\"partner_last_sync_state\":\"never\",\"affiliate_network_id\":null,\"deeplink_store_id\":null,\"status\":\"approved\",\"is_global\":false,\"is_platform\":false,\"_id\":\"65010000000000000000c00e\",\"commission_store\":3.5,\"competitor_rates\":[]}",
    cashback: "3.5%",
  },
  "J15 label: a store rate that does not cast falls back to the partner rate x 0.7": {
    json: "{\"merchant_domains\":[],\"is_require_approval\":0,\"tracking_period_mode\":\"auto\",\"flow_type\":\"three_step\",\"marketplace_store_offer\":false,\"countries_iso\":[],\"special_commissions\":[],\"extra_point\":1,\"product_type\":[],\"upsize_start_date\":null,\"upsize_end_date\":null,\"upsize_start_time\":null,\"upsize_end_time\":null,\"upsize_special_commission\":null,\"upsize_max_cap\":null,\"source\":\"involve\",\"partner_availability\":\"unknown\",\"partner_last_sync_state\":\"never\",\"affiliate_network_id\":null,\"deeplink_store_id\":null,\"status\":\"approved\",\"is_global\":false,\"is_platform\":false,\"_id\":\"65010000000000000000c00f\",\"commissions\":[{\"x\":\"20%\"},\"12%\",[\"9%\"]],\"competitor_rates\":[]}",
    cashback: "14%",
  },
  "J16 label: zero, then commissions as one object": {
    json: "{\"merchant_domains\":[],\"is_require_approval\":0,\"tracking_period_mode\":\"auto\",\"flow_type\":\"three_step\",\"marketplace_store_offer\":false,\"countries_iso\":[],\"special_commissions\":[],\"extra_point\":1,\"product_type\":[],\"upsize_start_date\":null,\"upsize_end_date\":null,\"upsize_start_time\":null,\"upsize_end_time\":null,\"upsize_special_commission\":null,\"upsize_max_cap\":null,\"source\":\"involve\",\"partner_availability\":\"unknown\",\"partner_last_sync_state\":\"never\",\"affiliate_network_id\":null,\"deeplink_store_id\":null,\"status\":\"approved\",\"is_global\":false,\"is_platform\":false,\"_id\":\"65010000000000000000c010\",\"commission_store\":0,\"commissions\":[{\"x\":\"20%\"}],\"competitor_rates\":[]}",
    cashback: "14%",
  },
  "J17 label: a store rate cut to two decimals, never rounded": {
    json: "{\"merchant_domains\":[],\"is_require_approval\":0,\"tracking_period_mode\":\"auto\",\"flow_type\":\"three_step\",\"marketplace_store_offer\":false,\"countries_iso\":[],\"special_commissions\":[],\"extra_point\":1,\"product_type\":[],\"upsize_start_date\":null,\"upsize_end_date\":null,\"upsize_start_time\":null,\"upsize_end_time\":null,\"upsize_special_commission\":null,\"upsize_max_cap\":null,\"source\":\"involve\",\"partner_availability\":\"unknown\",\"partner_last_sync_state\":\"never\",\"affiliate_network_id\":null,\"deeplink_store_id\":null,\"status\":\"approved\",\"is_global\":false,\"is_platform\":false,\"_id\":\"65010000000000000000c011\",\"commission_store\":2.555,\"commissions\":[],\"competitor_rates\":[]}",
    cashback: "2.55%",
  },
  "J18 label: a Decimal128 store rate": {
    json: "{\"merchant_domains\":[],\"is_require_approval\":0,\"tracking_period_mode\":\"auto\",\"flow_type\":\"three_step\",\"marketplace_store_offer\":false,\"countries_iso\":[],\"commissions\":[],\"special_commissions\":[],\"extra_point\":1,\"product_type\":[],\"upsize_start_date\":null,\"upsize_end_date\":null,\"upsize_start_time\":null,\"upsize_end_time\":null,\"upsize_special_commission\":null,\"upsize_max_cap\":null,\"source\":\"involve\",\"partner_availability\":\"unknown\",\"partner_last_sync_state\":\"never\",\"affiliate_network_id\":null,\"deeplink_store_id\":null,\"status\":\"approved\",\"is_global\":false,\"is_platform\":false,\"_id\":\"65010000000000000000c012\",\"commission_store\":12345678901234567000,\"competitor_rates\":[]}",
    cashback: "12345678901234567000%",
  },
  "J19 numbers JSON prints as Nest prints them": {
    json: "{\"merchant_domains\":[],\"is_require_approval\":0,\"tracking_period_mode\":\"auto\",\"flow_type\":\"three_step\",\"marketplace_store_offer\":false,\"countries_iso\":[],\"commissions\":[],\"special_commissions\":[],\"extra_point\":1,\"product_type\":[],\"upsize_start_date\":null,\"upsize_end_date\":null,\"upsize_start_time\":null,\"upsize_end_time\":null,\"upsize_special_commission\":null,\"source\":\"involve\",\"partner_availability\":\"unknown\",\"partner_last_sync_state\":\"never\",\"affiliate_network_id\":null,\"deeplink_store_id\":null,\"status\":\"approved\",\"is_global\":false,\"is_platform\":false,\"_id\":\"65010000000000000000c013\",\"offer_id\":1e+21,\"merchant_id\":5e-324,\"max_cap\":0,\"tracking_hop_status\":9007199254740992,\"competitor_rates\":[]}",
    cashback: "",
  },
};

describe("printed as Nest's Mongoose prints it", () => {
  it("has a recorded answer for every case, and the descriptor is for that Mongoose", () => {
    expect(OFFER_JSON_CASES.map((entry) => entry.name).sort()).toEqual(Object.keys(NEST).sort());
    expect(OFFER_SCHEMA_MONGOOSE).toBe("9.9.5");
  });

  for (const { name, doc } of OFFER_JSON_CASES) {
    it(name, () => {
      const printed = serializeHydratedOffer(lean(doc));
      expect(JSON.stringify(printed.item)).toBe(NEST[name]!.json);
      expect(printed.cashback).toBe(NEST[name]!.cashback);
    });
  }

  it("is a pure function: the same document twice prints the same bytes and is left as it was", () => {
    const input = lean(OFFER_JSON_CASES.find((entry) => entry.name.startsWith("J08"))!.doc);
    const before = JSON.stringify(input);
    expect(JSON.stringify(serializeHydratedOffer(input).item)).toBe(JSON.stringify(serializeHydratedOffer(input).item));
    expect(JSON.stringify(input)).toBe(before);
  });
});

describe("answers 503 where it cannot reproduce Nest exactly, never a guess", () => {
  const OID = new BsonOpaque("ObjectId", "65010000000000000000c0aa");
  const DECIMAL = new BsonOpaque("Decimal128", "2.5");
  /** The reason a document is refused, or "printed". */
  const reason = (fields: Record<string, unknown>): string => {
    try {
      serializeHydratedOffer({ _id: new BsonOpaque("ObjectId", "65010000000000000000c0ff"), ...fields });
      return "printed";
    } catch (error) {
      if (error instanceof OfferNotPortable) return error.reason;
      throw error;
    }
  };

  it.each<[string, string, Record<string, unknown>]>([
    // Date.prototype.toString reads the process's time zone and ICU data.
    ["a Date in a String path", "date-in-string-path", { offer_name: new Date(0) }],
    ["a Date in an array of String", "date-in-string-path", { countries_iso: ["TH", new Date(0)] }],
    ["a Date in a subdocument's String path", "date-in-string-path", { logo_asset: { url: new Date(0) } }],
    // new Date(text) reads a non-ISO string as local time.
    ["a string in a Date path that is not ISO", "string-in-date-path", { createdAt: "Oct 1, 2026" }],
    ["a short numeric string in a Date path", "string-in-date-path", { createdAt: "5" }],
    ["an array in a Date path", "array-in-date-path", { reviewed_at: [] }],
    ["an ObjectId in a Date path", "objectid-in-date-path", { reviewed_at: OID }],
    ["a Decimal128 in a Date path", "decimal-in-date-path", { reviewed_at: DECIMAL }],
    ["an ObjectId in a Number path", "objectid-in-number-path", { max_cap: OID }],
    ["an object whose _id is an ObjectId, in a Number path", "objectid-in-number-path", { max_cap: { _id: OID } }],
    // A ref path hydrates a plain object as a populated document.
    ["a plain object in brand_id", "ref-path", { brand_id: { _id: OID } }],
    ["an array in brand_id", "ref-path", { brand_id: ["65010000000000000000c0aa"] }],
    ["a Decimal128 in brand_id", "decimal-in-ref-path", { brand_id: DECIMAL }],
    ["an ObjectId as a single nested subdocument", "opaque-in-subdocument-path", { logo_asset: OID }],
    ["an ObjectId as a document array element", "opaque-in-subdocument-path", { competitor_rates: [OID] }],
    // bestPartnerPercent reads Object.values: the driver's ObjectId holds its bytes in an own Buffer.
    ["an ObjectId directly in commissions", "opaque-commission-row", { commissions: [OID] }],
    ["a Decimal128 as the whole of commissions", "opaque-commission-row", { commissions: DECIMAL }],
    // Schema.path() resolves a dotted root name through subdocument paths.
    ["a dotted root name", "field-name", { "logo_asset.url": "x" }],
    ["a $-name", "field-name", { legacy: { $ref: "x" } }],
    ["a _bsontype name", "field-name", { legacy: { _bsontype: "ObjectId" } }],
    ["an own constructor", "field-name", { offer_display_tags: [{ constructor: "x" }] }],
    ["an own toString", "field-name", { currency: { toString: "x" } }],
    ["a Long past ±2^53", "bson:Long", { legacy: new BsonOpaque("Long", "9007199254740993") }],
    ["a Decimal128 read from bytes (no text)", "bson:Decimal128", { legacy: new BsonOpaque("Decimal128") }],
    ["a Binary", "bson:Binary", { legacy: new BsonOpaque("Binary", "bin") }],
    ["a Timestamp", "bson:Timestamp", { legacy: new BsonOpaque("Timestamp", "21474836481") }],
    ["Code", "bson:Code", { legacy: new BsonOpaque("Code") }],
    ["MinKey", "bson:MinKey", { legacy: new BsonOpaque("MinKey") }],
    ["MaxKey", "bson:MaxKey", { legacy: new BsonOpaque("MaxKey") }],
    ["a DBRef", "bson:DBRef", { legacy: new BsonOpaque("DBRef") }],
    ["a regex", "bson:RegExp", { legacy: /a/i }],
    ["undefined", "bson:undefined", { legacy: undefined }],
    ["an _id that is not an ObjectId", "objectid-path", { _id: "65010000000000000000c0ff" }],
  ])("%s: %s", (_label, expected, fields) => {
    expect(reason(fields)).toBe(expected);
  });

  it("prints what Mongoose prints for the same kinds where they are deterministic", () => {
    // A Decimal128 with its text casts to a number, a Date to its milliseconds, an ObjectId in a String path to its hex.
    expect(reason({ max_cap: DECIMAL, tracking_days: new Date(5), offer_name: OID })).toBe("printed");
    // A cast that throws is no refusal: Mongoose leaves the key out.
    expect(reason({ disabled: OID, brand_id: new Date(0), logo_asset: "str" })).toBe("printed");
    // An ObjectId inside a commissions row prints its hex to the label, as the driver's toString does.
    expect(serializeHydratedOffer({ _id: OID, commissions: [{ a: OID, b: "12%" }] }).cashback).toBe("8.4%");
  });

  it("reads a fresh ObjectId the way the driver hands one over", () => {
    const hex = new ObjectId("65010000000000000000c0bb").toHexString();
    expect(JSON.stringify(serializeHydratedOffer({ _id: new BsonOpaque("ObjectId", hex) }).item)).toContain(`"_id":"${hex}"`);
  });
});
