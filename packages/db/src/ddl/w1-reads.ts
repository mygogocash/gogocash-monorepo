// ddl/draft/w1-reads.sql: the W1 admin reads as SECURITY DEFINER functions
// (W1 S4a; W1 Gate-1 Q8, recommended answer). admin_rw holds no table or
// column privilege, so each statement the admin-api Worker's W1 reads ran
// inline becomes one function that runs that statement, verbatim, and
// returns exactly its rows, in its order:
//
// - LANGUAGE sql, STABLE, SECURITY DEFINER, SET search_path = pg_catalog,
//   pg_temp. Every relation in a body is schema-qualified, a body builds no
//   dynamic SQL (a SQL function cannot), and its arguments are values bound
//   by position ($1), never identifiers.
// - RETURNS TABLE with the statement's own output columns and types, so the
//   driver parses each cell as it parsed the inline statement's.
// - PUBLIC loses EXECUTE when the function is created. admin_rw's EXECUTE
//   and the owner role's column SELECTs follow each read's declaration
//   (src/roles/definers.ts; roles/roles.sql).
// - The Worker sends `call`: the function in FROM WITH ORDINALITY, ordered by
//   that ordinality, so the rows keep the order the body's ORDER BY gave them.
//
// Name: the table the read serves, two underscores, what it reads. A spec
// that picks out a table's statements by its name still finds the call.
// Apply after admin-session.sql. Source of the definitions: W1_READS_LIST.

import type { DefinerFunction } from "../roles/definers.ts";
import { quoteIdent } from "./identifiers.ts";

/** A W1 read's argument: a value bound by position. */
export type W1ReadArg = "text" | "text[]";

/** One statement a W1 admin read ran inline, as the function that replaces it. */
export interface W1Read extends DefinerFunction {
  /** "schema.table__what": lower-case identifiers. */
  readonly name: string;
  readonly args: readonly W1ReadArg[];
  /** The statement's output columns, in order, each with its exact type. */
  readonly columns: readonly (readonly [column: string, type: string])[];
  /** The statement, verbatim; $1, $2 are the arguments in order. */
  readonly body: string;
  /** The reader it serves, for the generated comment (value-free). */
  readonly source: string;
  /** What a Worker sends instead of the body. */
  readonly call: string;
}

const NAME = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*__[a-z0-9_]+$/;
const TYPE = /^[a-z][a-z0-9 ]*(?:\[\])?$/;

/** A W1 read from its parts: the signature, the definer flags and the call follow from them. */
export function w1Read(spec: {
  readonly name: string;
  readonly args: readonly W1ReadArg[];
  readonly columns: readonly (readonly [column: string, type: string])[];
  readonly body: string;
  readonly source: string;
  readonly reads: Readonly<Record<string, readonly string[]>>;
  readonly probe: readonly unknown[];
}): W1Read {
  if (!NAME.test(spec.name)) throw new Error(`w1Read: ${spec.name} is not schema.table__what in lower case`);
  if (spec.columns.length === 0) throw new Error(`w1Read: ${spec.name} returns no column`);
  for (const [, type] of spec.columns) {
    if (!TYPE.test(type)) throw new Error(`w1Read: ${spec.name} has a column type that is not a plain type name`);
  }
  if (spec.body.includes("$fn$")) throw new Error(`w1Read: ${spec.name}'s body holds the dollar-quote tag`);
  if (spec.probe.length !== spec.args.length) throw new Error(`w1Read: ${spec.name}'s probe does not match its arguments`);
  const columns = spec.columns.map(([column]) => `r.${quoteIdent(column)}`).join(", ");
  const args = spec.args.map((type, index) => `$${index + 1}::${type}`).join(", ");
  return {
    ...spec,
    signature: `${spec.name}(${spec.args.join(", ")})`,
    definer: true,
    callers: ["admin_rw"],
    call: `SELECT ${columns} FROM ${spec.name}(${args}) WITH ORDINALITY AS r ORDER BY r.ordinality`,
  };
}

/** The CREATE FUNCTION and REVOKE for one read. */
export function w1ReadSql(read: W1Read): string {
  const columns = read.columns.map(([column, type]) => `${quoteIdent(column)} ${type}`).join(", ");
  return `-- ${read.name}: ${read.source}
CREATE FUNCTION ${read.signature}
  RETURNS TABLE (${columns})
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $fn$${read.body}$fn$;
REVOKE ALL ON FUNCTION ${read.signature} FROM PUBLIC;`;
}

// ------------------------------------------------------------------ the statements
//
// Each body below is a statement the eight W1 S2 admin reads ran inline,
// byte for byte (leading newline and indentation included). Two kinds:
//
// - Shared: customer-api's public port runs the same reader with its own
//   copy of the statement inline (src/w1/countries.ts, app-open-popups.ts,
//   floating-widget.ts, home-layout.ts, provider-availability.ts), and the
//   admin-api Worker passes the call through the reader's statement seam.
//   test/w1-reads.pglite.spec.ts proves each body equal to the reader's
//   default statement.
// - Admin only (app chrome, flash sales, landing rails and the offer lookup):
//   the body here is the only copy; the admin-api module sends the call.
//
// What each row means, and how the reader maps it to Nest's answer, is
// documented at the reader. The rules every body keeps: Mongo's natural order
// is stood in for by id COLLATE "C" (ObjectId hex sorts as its bytes); a
// value the bridge kept outside its typed column is looked up in _extra (the
// canonical EJSON extras as jsonb) or returned for the reader to decide on in
// the _extra_bson envelope; instants travel as int64 milliseconds text.

/** CountriesService.list(): find().sort({ iso2: 1 }), a null or missing iso2 first. */
const COUNTRIES_LIST_BODY = `
  SELECT iso2, name, timezone,
         locale_ids_ejson::text AS locale_ids_ejson, payout_rails_ejson::text AS payout_rails_ejson,
         fee_lane, updated_at, updated_by, _null_present,
         _extra_ejson::text AS extra_ejson, _extra_bson AS extra_bson
    FROM app_config.countries
   ORDER BY iso2 COLLATE "C" ASC NULLS FIRST, id COLLATE "C" ASC`;

/** The registry as GET /admin/app-open-popups reads it: list()'s order, iso2, name and timezone wherever they are held. */
const COUNTRIES_REGISTRY_BODY = `
  SELECT iso2, name, timezone, _null_present,
         locale_ids_ejson::text AS locale_ids_ejson, payout_rails_ejson::text AS payout_rails_ejson,
         _extra_ejson::text AS extra_ejson, _extra_bson AS extra_bson
    FROM app_config.countries
   ORDER BY iso2 COLLATE "C" ASC NULLS FIRST, id COLLATE "C" ASC`;

/** CountriesService.listIso2Codes as GET /admin/floating-widget/{market} reads it: every row, no order (only membership counts). */
const COUNTRIES_REGISTERED_CODES_BODY = `
  SELECT iso2, name, timezone, _null_present,
         locale_ids_ejson::text AS locale_ids_ejson,
         payout_rails_ejson::text AS payout_rails_ejson,
         _extra_ejson::text AS extra_ejson, _extra_bson AS extra_bson
    FROM app_config.countries`;

/** Mongo's equality { market: $1 } over the typed column and the canonical EJSON extras: the string, a symbol of it, or an array holding either. */
const MARKET_MATCH = `(market COLLATE "C" = $1
      OR (market IS NULL AND (
            _extra -> 'market' = jsonb_build_object('$symbol', $1::text)
         OR (jsonb_typeof(_extra -> 'market') = 'array'
             AND (_extra -> 'market' @> jsonb_build_array($1::text)
               OR _extra -> 'market' @> jsonb_build_array(jsonb_build_object('$symbol', $1::text)))))))`;

/** HomeLayoutService.readMarket's findOne({ market }): the matches, plus the rows whose market may be held only in the bytes extras, in _id order. */
const HOME_LAYOUT_READ_MARKET_BODY = `
  SELECT matched, modules, modules_state, updated_at_ms, updated_by, extra_ejson, extra_bson
    FROM (SELECT id,
                 ${MARKET_MATCH} IS TRUE AS matched,
                 (market IS NULL AND _extra IS NULL AND _extra_bson IS NOT NULL) AS bytes_market,
                 modules,
                 modules_state,
                 (extract(epoch FROM updated_at) * 1000)::bigint::text AS updated_at_ms,
                 updated_by,
                 _extra_ejson::text AS extra_ejson,
                 _extra_bson AS extra_bson
            FROM app_config.market_home_layout) AS candidate
   WHERE matched OR bytes_market
   ORDER BY id COLLATE "C" ASC`;

/** AuthProviderAvailabilityService.getMatrix's find(): every row in _id order, a BSON symbol promoted to its string. */
const PROVIDER_AVAILABILITY_ROWS_BODY = `
  SELECT COALESCE(platform, _extra -> 'platform' ->> '$symbol') AS platform,
         COALESCE(provider, _extra -> 'provider' ->> '$symbol') AS provider,
         COALESCE(market, _extra -> 'market' ->> '$symbol') AS market,
         enabled,
         _extra_ejson::text AS extra_ejson,
         _extra_bson
    FROM app_config.auth_provider_availability
   ORDER BY id COLLATE "C" ASC`;

/**
 * AppOpenPopupService's findOne({ [field]: $1 }), for one of two constant
 * field names (never input): the matches over the column and the jsonb
 * extras, plus the rows whose field may be held only in the bytes extras.
 */
function popupSetBody(field: "market" | "key"): string {
  return `
  SELECT id, popups_ejson, popups_state, extra_ejson, extra_bson, matched
    FROM (SELECT id, popups_ejson::text AS popups_ejson, popups_state,
                 _extra_ejson::text AS extra_ejson, _extra_bson AS extra_bson,
                 ("${field}" = $1
                  OR _extra -> '${field}' = jsonb_build_object('$symbol', $1::text)
                  OR (jsonb_typeof(_extra -> '${field}') = 'array'
                      AND EXISTS (SELECT 1 FROM jsonb_array_elements(_extra -> '${field}') AS element
                                   WHERE element = to_jsonb($1::text)
                                      OR element = jsonb_build_object('$symbol', $1::text)))) IS TRUE AS matched,
                 ("${field}" IS NULL AND _extra_ejson IS NULL AND _extra_bson IS NOT NULL) AS in_bytes
            FROM app_config.app_open_popup_sets) AS candidate
   WHERE matched OR in_bytes
   ORDER BY id COLLATE "C" ASC`;
}

/** FloatingWidgetService.findSet's findOne({ key }): the first row in _id order. */
const FLOATING_WIDGET_SET_BY_KEY_BODY = `
  SELECT widgets_state, widgets_ejson::text AS widgets_ejson,
         _extra_ejson::text AS extra_ejson, _extra_bson AS extra_bson
    FROM app_config.floating_widget_sets
   WHERE "key" = $1
   ORDER BY id COLLATE "C" ASC
   LIMIT 1`;

/** AppChromeService.getView's find().lean(): every market_app_chrome row in _id order (Nest has no sort). */
const APP_CHROME_ADMIN_ROWS_BODY = `
  SELECT market, slot, destination, badge, updated_at_ms, updated_by, _null_present, extra_ejson, extra_bson
    FROM (
  SELECT id, market, slot, destination, badge,
         (extract(epoch FROM updated_at) * 1000)::bigint::text AS updated_at_ms,
         updated_by, _null_present,
         _extra_ejson::text AS extra_ejson, _extra_bson AS extra_bson
    FROM app_config.market_app_chrome) AS stored
   ORDER BY id COLLATE "C" ASC`;

/** FlashSaleAdminService.list's limit(200) (ADMIN_LIST_LIMIT, admin-api src/w1/flash-sales-rows.ts). */
const FLASH_SALE_PAGE_LIMIT = 200;
/** Side rows read at most, plus one: one more than SIDE_SCAN_LIMIT answers 503 (admin-api src/w1/flash-sales-rows.ts). */
const FLASH_SALE_SIDE_LIMIT = 1001;

const FLASH_SALE_COLUMNS = `id, market, title, subtitle, enabled,
       (extract(epoch FROM starts_at) * 1000)::int8::text AS starts_at_ms,
       (extract(epoch FROM ends_at) * 1000)::int8::text AS ends_at_ms,
       (extract(epoch FROM "createdAt") * 1000)::int8::text AS created_at_ms,
       (extract(epoch FROM "updatedAt") * 1000)::int8::text AS updated_at_ms,
       appearance_ejson::text AS appearance_ejson, appearance_state,
       items_ejson::text AS items_ejson, items_state,
       _extra_ejson::text AS extra_ejson, _extra_bson AS extra_bson`;

/**
 * FlashSaleAdminService.list's find(filter).sort({ starts_at: -1, _id: -1 })
 * .limit(200), for one of three constant filters: 'page' is the first 200
 * rows whose start (and market) are typed columns, in Mongo's order; 'side' is
 * every other row the filter could match, for the reader to place.
 */
function flashSaleCampaignsBody(typedMarket: string, untypedMarket: string): string {
  return `(SELECT 'page' AS part, ${FLASH_SALE_COLUMNS}
     FROM app_config.flash_sale_campaigns
    WHERE ${typedMarket} AND starts_at IS NOT NULL
    ORDER BY starts_at DESC, id COLLATE "C" DESC
    LIMIT ${FLASH_SALE_PAGE_LIMIT})
UNION ALL
(SELECT 'side' AS part, ${FLASH_SALE_COLUMNS}
     FROM app_config.flash_sale_campaigns
    WHERE (starts_at IS NULL AND ${typedMarket}) OR ${untypedMarket}
    ORDER BY id COLLATE "C" DESC
    LIMIT ${FLASH_SALE_SIDE_LIMIT})`;
}

/** The flash_sale_campaigns cells the three list functions return, in order. */
const FLASH_SALE_COLUMN_TYPES: readonly (readonly [string, string])[] = [
  ["part", "text"],
  ["id", "text"],
  ["market", "text"],
  ["title", "text"],
  ["subtitle", "text"],
  ["enabled", "boolean"],
  ["starts_at_ms", "text"],
  ["ends_at_ms", "text"],
  ["created_at_ms", "text"],
  ["updated_at_ms", "text"],
  ["appearance_ejson", "text"],
  ["appearance_state", "text"],
  ["items_ejson", "text"],
  ["items_state", "text"],
  ["extra_ejson", "text"],
  ["extra_bson", "bytea"],
];

const FLASH_SALE_READS = {
  "app_config.flash_sale_campaigns": [
    "id",
    "market",
    "title",
    "subtitle",
    "enabled",
    "starts_at",
    "ends_at",
    "createdAt",
    "updatedAt",
    "appearance_ejson",
    "appearance_state",
    "items_ejson",
    "items_state",
    "_extra_ejson",
    "_extra_bson",
  ],
} as const;

const RAIL_COLUMNS = `id,
         "railId" AS rail_id, title, emoji, link, "cardVariant" AS card_variant,
         "position"::text AS position_text, "position__t" AS position_tag, enabled,
         brands_ejson::text AS brands_ejson, brands_state,
         "brandsDesktop_ejson"::text AS brands_desktop_ejson, "brandsDesktop_state" AS brands_desktop_state,
         "brandsMobile_ejson"::text AS brands_mobile_ejson, "brandsMobile_state" AS brands_mobile_state,
         _null_present, _extra_ejson::text AS extra_ejson, _extra_bson AS extra_bson`;

/** AdminMerchandisingService.getLandingRails' find().lean() (HQ, no market): every rail in _id order. */
const LANDING_RAILS_ALL_BODY = `SELECT ${RAIL_COLUMNS}, true AS matched
    FROM app_config.landingrailconfigs
   ORDER BY id COLLATE "C" ASC`;

/** getLandingRails' find({ market }).lean(): the matches, plus the rows whose market may be held only in the bytes extras, in _id order. */
const LANDING_RAILS_BY_MARKET_BODY = `SELECT * FROM (
  SELECT ${RAIL_COLUMNS},
         ${MARKET_MATCH} IS TRUE AS matched,
         (market IS NULL AND _extra IS NULL AND _extra_bson IS NOT NULL) AS bytes_market
    FROM app_config.landingrailconfigs) AS candidate
 WHERE matched OR bytes_market
 ORDER BY id COLLATE "C" ASC`;

/** The landingrailconfigs cells both rail functions return, in order (the market function adds bytes_market). */
const RAIL_COLUMN_TYPES: readonly (readonly [string, string])[] = [
  ["id", "text"],
  ["rail_id", "text"],
  ["title", "text"],
  ["emoji", "text"],
  ["link", "text"],
  ["card_variant", "text"],
  ["position_text", "text"],
  ["position_tag", "smallint"],
  ["enabled", "boolean"],
  ["brands_ejson", "text"],
  ["brands_state", "text"],
  ["brands_desktop_ejson", "text"],
  ["brands_desktop_state", "text"],
  ["brands_mobile_ejson", "text"],
  ["brands_mobile_state", "text"],
  ["_null_present", "text[]"],
  ["extra_ejson", "text"],
  ["extra_bson", "bytea"],
  ["matched", "boolean"],
];

const RAIL_READS = [
  "id",
  "railId",
  "title",
  "emoji",
  "link",
  "cardVariant",
  "position",
  "position__t",
  "enabled",
  "brands_ejson",
  "brands_state",
  "brandsDesktop_ejson",
  "brandsDesktop_state",
  "brandsMobile_ejson",
  "brandsMobile_state",
  "_null_present",
  "_extra_ejson",
  "_extra_bson",
] as const;

/** getLandingRails' offerModel.find({ _id: { $in } }) as far as W1 S2 answers it: whether any of the ids is an offer. */
const OFFERS_ANY_ID_BODY = `SELECT id FROM catalog.offers WHERE id = ANY($1::text[]) LIMIT 1`;

/** The registry's cells, as both registry readers select them. */
const REGISTRY_COLUMN_TYPES: readonly (readonly [string, string])[] = [
  ["iso2", "text"],
  ["name", "text"],
  ["timezone", "text"],
  ["_null_present", "text[]"],
  ["locale_ids_ejson", "text"],
  ["payout_rails_ejson", "text"],
  ["extra_ejson", "text"],
  ["extra_bson", "bytea"],
];

/** The popup set's cells, as both set functions return them. */
const POPUP_SET_COLUMN_TYPES: readonly (readonly [string, string])[] = [
  ["id", "text"],
  ["popups_ejson", "text"],
  ["popups_state", "text"],
  ["extra_ejson", "text"],
  ["extra_bson", "bytea"],
  ["matched", "boolean"],
];

/** The codec and fidelity cells a popup set read touches besides the matched field. */
const POPUP_SET_READS = ["popups_ejson", "popups_state", "_extra", "_extra_ejson", "_extra_bson"] as const;

/**
 * Every W1 admin read (W1 S4a, gap 12), keyed by what the admin-api Worker
 * calls it, in the order the draft creates them. Each statement the eight
 * routes ran is one entry; `reads` is its owner's exact column grant
 * (test/definer-reads.pglite.spec.ts proves each one exact).
 */
export const W1_READS = {
  countriesList: w1Read({
    name: "app_config.countries__list",
    args: [],
    columns: [
      ["iso2", "text"],
      ["name", "text"],
      ["timezone", "text"],
      ["locale_ids_ejson", "text"],
      ["payout_rails_ejson", "text"],
      ["fee_lane", "text"],
      ["updated_at", "timestamptz"],
      ["updated_by", "text"],
      ["_null_present", "text[]"],
      ["extra_ejson", "text"],
      ["extra_bson", "bytea"],
    ],
    body: COUNTRIES_LIST_BODY,
    source: "customer-api src/w1/countries.ts listCountries, for GET /admin/countries and GET /admin/app-chrome",
    reads: {
      "app_config.countries": [
        "id",
        "iso2",
        "name",
        "timezone",
        "locale_ids_ejson",
        "payout_rails_ejson",
        "fee_lane",
        "updated_at",
        "updated_by",
        "_null_present",
        "_extra_ejson",
        "_extra_bson",
      ],
    },
    probe: [],
  }),
  countriesRegistry: w1Read({
    name: "app_config.countries__registry",
    args: [],
    columns: REGISTRY_COLUMN_TYPES,
    body: COUNTRIES_REGISTRY_BODY,
    source: "customer-api src/w1/app-open-popups.ts listRegistry, for GET /admin/app-open-popups",
    reads: {
      "app_config.countries": [
        "id",
        "iso2",
        "name",
        "timezone",
        "_null_present",
        "locale_ids_ejson",
        "payout_rails_ejson",
        "_extra_ejson",
        "_extra_bson",
      ],
    },
    probe: [],
  }),
  countriesRegisteredCodes: w1Read({
    name: "app_config.countries__registered_codes",
    args: [],
    columns: REGISTRY_COLUMN_TYPES,
    body: COUNTRIES_REGISTERED_CODES_BODY,
    source: "customer-api src/w1/floating-widget.ts listRegisteredCodes, for GET /admin/floating-widget/{market}",
    reads: {
      "app_config.countries": [
        "iso2",
        "name",
        "timezone",
        "_null_present",
        "locale_ids_ejson",
        "payout_rails_ejson",
        "_extra_ejson",
        "_extra_bson",
      ],
    },
    probe: [],
  }),
  homeLayoutReadMarket: w1Read({
    name: "app_config.market_home_layout__read_market",
    args: ["text"],
    columns: [
      ["matched", "boolean"],
      ["modules", "jsonb"],
      ["modules_state", "text"],
      ["updated_at_ms", "text"],
      ["updated_by", "text"],
      ["extra_ejson", "text"],
      ["extra_bson", "bytea"],
    ],
    body: HOME_LAYOUT_READ_MARKET_BODY,
    source: "customer-api src/w1/home-layout.ts readMarket, for GET /admin/home-layout",
    reads: {
      "app_config.market_home_layout": [
        "id",
        "market",
        "_extra",
        "_extra_bson",
        "modules",
        "modules_state",
        "updated_at",
        "updated_by",
        "_extra_ejson",
      ],
    },
    probe: ["TH"],
  }),
  providerAvailabilityRows: w1Read({
    name: "app_config.auth_provider_availability__rows",
    args: [],
    columns: [
      ["platform", "text"],
      ["provider", "text"],
      ["market", "text"],
      ["enabled", "boolean"],
      ["extra_ejson", "text"],
      ["_extra_bson", "bytea"],
    ],
    body: PROVIDER_AVAILABILITY_ROWS_BODY,
    source: "customer-api src/w1/provider-availability.ts getProviderAvailability, for GET /admin/auth-provider-availability",
    reads: {
      "app_config.auth_provider_availability": [
        "id",
        "platform",
        "provider",
        "market",
        "enabled",
        "_extra",
        "_extra_ejson",
        "_extra_bson",
      ],
    },
    probe: [],
  }),
  popupSetByMarket: w1Read({
    name: "app_config.app_open_popup_sets__find_by_market",
    args: ["text"],
    columns: POPUP_SET_COLUMN_TYPES,
    body: popupSetBody("market"),
    source: "customer-api src/w1/app-open-popups.ts findSet by market, for GET /admin/app-open-popups",
    reads: { "app_config.app_open_popup_sets": ["id", "market", ...POPUP_SET_READS] },
    probe: ["TH"],
  }),
  popupSetByKey: w1Read({
    name: "app_config.app_open_popup_sets__find_by_key",
    args: ["text"],
    columns: POPUP_SET_COLUMN_TYPES,
    body: popupSetBody("key"),
    source: "customer-api src/w1/app-open-popups.ts findSet by key, for GET /admin/app-open-popups",
    reads: { "app_config.app_open_popup_sets": ["id", "key", ...POPUP_SET_READS] },
    probe: ["TH"],
  }),
  floatingWidgetSetByKey: w1Read({
    name: "app_config.floating_widget_sets__find_by_key",
    args: ["text"],
    columns: [
      ["widgets_state", "text"],
      ["widgets_ejson", "text"],
      ["extra_ejson", "text"],
      ["extra_bson", "bytea"],
    ],
    body: FLOATING_WIDGET_SET_BY_KEY_BODY,
    source: "customer-api src/w1/floating-widget.ts findFloatingWidgetSet, for GET /admin/floating-widget/{market}",
    reads: {
      "app_config.floating_widget_sets": ["id", "key", "widgets_state", "widgets_ejson", "_extra_ejson", "_extra_bson"],
    },
    probe: ["TH"],
  }),
  appChromeAdminRows: w1Read({
    name: "app_config.market_app_chrome__admin_rows",
    args: [],
    columns: [
      ["market", "text"],
      ["slot", "text"],
      ["destination", "text"],
      ["badge", "text"],
      ["updated_at_ms", "text"],
      ["updated_by", "text"],
      ["_null_present", "text[]"],
      ["extra_ejson", "text"],
      ["extra_bson", "bytea"],
    ],
    body: APP_CHROME_ADMIN_ROWS_BODY,
    source: "admin-api src/w1/app-chrome.ts readAdminAppChromeView, for GET /admin/app-chrome",
    reads: {
      "app_config.market_app_chrome": [
        "id",
        "market",
        "slot",
        "destination",
        "badge",
        "updated_at",
        "updated_by",
        "_null_present",
        "_extra_ejson",
        "_extra_bson",
      ],
    },
    probe: [],
  }),
  flashSaleCampaignsAll: w1Read({
    name: "app_config.flash_sale_campaigns__admin_list_all",
    args: [],
    columns: FLASH_SALE_COLUMN_TYPES,
    body: flashSaleCampaignsBody("TRUE", "FALSE"),
    source: "admin-api src/w1/flash-sales-rows.ts readCampaignRows, filter {}, for GET /admin/flash-sales",
    reads: FLASH_SALE_READS,
    probe: [],
  }),
  flashSaleCampaignsMarket: w1Read({
    name: "app_config.flash_sale_campaigns__admin_list_market",
    args: ["text"],
    columns: FLASH_SALE_COLUMN_TYPES,
    body: flashSaleCampaignsBody(`market COLLATE "C" = $1`, "market IS NULL"),
    source: "admin-api src/w1/flash-sales-rows.ts readCampaignRows, filter { market }, for GET /admin/flash-sales",
    reads: FLASH_SALE_READS,
    probe: ["TH"],
  }),
  flashSaleCampaignsMarkets: w1Read({
    name: "app_config.flash_sale_campaigns__admin_list_markets",
    args: ["text[]"],
    columns: FLASH_SALE_COLUMN_TYPES,
    body: flashSaleCampaignsBody(`market COLLATE "C" = ANY($1::text[])`, "market IS NULL"),
    source: "admin-api src/w1/flash-sales-rows.ts readCampaignRows, filter { market: { $in } }, for GET /admin/flash-sales",
    reads: FLASH_SALE_READS,
    probe: [["TH"]],
  }),
  landingRailsAll: w1Read({
    name: "app_config.landingrailconfigs__find_all",
    args: [],
    columns: RAIL_COLUMN_TYPES,
    body: LANDING_RAILS_ALL_BODY,
    source: "admin-api src/w1/landing-rails.ts readRails, HQ with no market, for GET /admin/landing-rails",
    reads: { "app_config.landingrailconfigs": RAIL_READS },
    probe: [],
  }),
  landingRailsByMarket: w1Read({
    name: "app_config.landingrailconfigs__find_by_market",
    args: ["text"],
    columns: [...RAIL_COLUMN_TYPES, ["bytes_market", "boolean"]],
    body: LANDING_RAILS_BY_MARKET_BODY,
    source: "admin-api src/w1/landing-rails.ts readRails, one market, for GET /admin/landing-rails",
    reads: { "app_config.landingrailconfigs": [...RAIL_READS, "market", "_extra"] },
    probe: ["TH"],
  }),
  offersAnyId: w1Read({
    name: "catalog.offers__any_id",
    args: ["text[]"],
    columns: [["id", "text"]],
    body: OFFERS_ANY_ID_BODY,
    source: "admin-api src/w1/landing-rails.ts OFFERS_NOT_PORTED, for GET /admin/landing-rails",
    reads: { "catalog.offers": ["id"] },
    probe: [["TH"]],
  }),
} as const;

/** Every W1 admin read, in the order the draft creates them. */
const W1_READS_LIST: readonly W1Read[] = Object.values(W1_READS);

/** The reads as owned functions, for the grant manifest and the exactness spec. */
export const W1_READ_DEFINERS: readonly DefinerFunction[] = W1_READS_LIST;

/** The body of ddl/draft/w1-reads.sql (generate-ddl.ts adds the header). */
export function w1ReadsSql(): string {
  return W1_READS_LIST.map(w1ReadSql).join("\n\n");
}
