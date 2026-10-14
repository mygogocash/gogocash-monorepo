// ddl/draft/w1-public-reads.sql: the W1 public reads as SECURITY DEFINER
// functions (W1 S4b; W1 Gate-1 Q8). customer_rw holds no table or column
// privilege, so each statement the customer-api Worker's seven W1 public
// routes send becomes one function that runs that statement, verbatim, and
// returns exactly its rows, in its order. customer_rw may EXECUTE these
// functions and nothing else, and public_fn_owner, a NOLOGIN role with
// SELECT on exactly the columns they read, owns them (roles/roles.sql and
// the ownership hand-off roles/admin-definer-owner.sql).
//
// - Each is built by w1Read (./w1-reads.ts): LANGUAGE sql, STABLE, SECURITY
//   DEFINER, SET search_path = pg_catalog, pg_temp, RETURNS TABLE with the
//   statement's own output columns and types, PUBLIC's EXECUTE revoked, and
//   the call the Worker sends (FROM ... WITH ORDINALITY, ORDER BY the
//   ordinality). Arguments are bare text values bound by position.
// - Eight statements are the ones the shared readers send for the admin-api
//   Worker too. Each still gets its own function here, a twin of the admin
//   read (the same statement, columns and column list), never EXECUTE on the
//   admin function: admin_fn_owner reads the admin sign-in tables and sync.*,
//   while public_fn_owner reads only these statements' columns, so an admin
//   function's body can never widen what customer_rw reaches.
// - Two are the public routes' own: GET /app-chrome's rows (no updated_at or
//   updated_by, which the admin read returns) and GET /flash-sale/current's
//   candidate scan.
//
// The customer-api readers keep each statement as their seam's default, and
// the public routes pass these calls through the seams. Name: the table the
// read serves, two underscores, "public_", what it reads. Apply after
// w1-reads.sql. Source of the definitions: W1_PUBLIC_READS.

import type { DefinerFunction } from "../roles/definers.ts";
import { W1_READS, w1Read, w1ReadSql, type W1Read } from "./w1-reads.ts";

/** A public read: w1Read's function, called by customer_rw instead of admin_rw. */
function w1PublicRead(spec: Parameters<typeof w1Read>[0]): W1Read {
  return { ...w1Read(spec), callers: ["customer_rw"] };
}

/** The public twin of an admin read both Workers' shared reader sends: the same statement, columns and column list, in its own function. */
function publicTwin(read: W1Read, name: string, source: string): W1Read {
  return w1PublicRead({ name, args: read.args, columns: read.columns, body: read.body, source, reads: read.reads, probe: read.probe ?? [] });
}

// ------------------------------------------------------------------ the public-only statements
//
// Byte for byte the statements customer-api's routes sent inline before W1
// S4b (src/w1/app-chrome.ts ROWS_SQL, src/w1/flash-sale.ts CAMPAIGN_SQL).
// test/w1-public-reads.pglite.spec.ts holds each equal to the reader's
// default statement.

/** AppChromeService.getPublicChrome's find().lean(): every row in _id order, the four fields resolveAppChrome reads and the codec cells. */
const APP_CHROME_PUBLIC_ROWS_BODY = `
  SELECT market, slot, destination, badge, _null_present,
         _extra_ejson::text AS extra_ejson, _extra_bson AS extra_bson
    FROM app_config.market_app_chrome
   ORDER BY id COLLATE "C" ASC`;

/** A filter field the typed column does not carry but the extras may (customer-api src/w1/flash-sale.ts mayHold). */
const mayHold = (column: string) =>
  `(${column} IS NULL AND (_extra ? '${column}' OR (_extra IS NULL AND _extra_bson IS NOT NULL)))`;

/** Rows read at most (customer-api src/w1/flash-sale.ts SCAN_LIMIT). */
const FLASH_SALE_SCAN_LIMIT = 25;

/**
 * FlashSaleService.getCurrent's findOne({ market, enabled: true, ends_at >
 * now, starts_at <= now + 12h }).sort({ starts_at: 1, _id: 1 }): the typed
 * matches and the rows whose filter fields may be held in the extras, in
 * typed-start order. $1 is the market, $2 and $3 the window's ends as ISO
 * text.
 */
const FLASH_SALE_CURRENT_BODY = `
  SELECT id, market IS NULL AS market_untyped, enabled IS NULL AS enabled_untyped,
         title, subtitle, starts_at, ends_at,
         appearance_ejson::text AS appearance_ejson, appearance_state,
         items_ejson::text AS items_ejson, items_state,
         _extra_ejson::text AS extra_ejson, _extra_bson AS extra_bson
    FROM app_config.flash_sale_campaigns
   WHERE (market COLLATE "C" = $1 OR ${mayHold("market")})
     AND (enabled IS TRUE OR ${mayHold("enabled")})
     AND (ends_at > $2::timestamptz OR ${mayHold("ends_at")})
     AND (starts_at <= $3::timestamptz OR ${mayHold("starts_at")})
   ORDER BY starts_at ASC NULLS FIRST, id COLLATE "C" ASC
   LIMIT ${FLASH_SALE_SCAN_LIMIT}`;

/**
 * Every W1 public read (W1 S4b), keyed by what the customer-api Worker calls
 * it, in the order the draft creates them: the eight twins in W1_READS'
 * order, then the two public-only reads. `reads` is public_fn_owner's exact
 * column grant (test/definer-reads.pglite.spec.ts proves each one exact under
 * this read model's own owner).
 */
export const W1_PUBLIC_READS = {
  countriesList: publicTwin(
    W1_READS.countriesList,
    "app_config.countries__public_list",
    "customer-api src/w1/countries.ts listCountries, for GET /countries",
  ),
  countriesRegistry: publicTwin(
    W1_READS.countriesRegistry,
    "app_config.countries__public_registry",
    "customer-api src/w1/app-open-popups.ts listRegistry, for GET /app-open-popups",
  ),
  countriesRegisteredCodes: publicTwin(
    W1_READS.countriesRegisteredCodes,
    "app_config.countries__public_registered_codes",
    "customer-api src/w1/floating-widget.ts listRegisteredCodes, for GET /floating-widget",
  ),
  homeLayoutReadMarket: publicTwin(
    W1_READS.homeLayoutReadMarket,
    "app_config.market_home_layout__public_read_market",
    "customer-api src/w1/home-layout.ts readMarket, for GET /home-layout",
  ),
  providerAvailabilityRows: publicTwin(
    W1_READS.providerAvailabilityRows,
    "app_config.auth_provider_availability__public_rows",
    "customer-api src/w1/provider-availability.ts getProviderAvailability, for GET /auth/provider-availability",
  ),
  popupSetByMarket: publicTwin(
    W1_READS.popupSetByMarket,
    "app_config.app_open_popup_sets__public_find_by_market",
    "customer-api src/w1/app-open-popups.ts findSet by market, for GET /app-open-popups",
  ),
  popupSetByKey: publicTwin(
    W1_READS.popupSetByKey,
    "app_config.app_open_popup_sets__public_find_by_key",
    "customer-api src/w1/app-open-popups.ts findSet by key, for GET /app-open-popups",
  ),
  floatingWidgetSetByKey: publicTwin(
    W1_READS.floatingWidgetSetByKey,
    "app_config.floating_widget_sets__public_find_by_key",
    "customer-api src/w1/floating-widget.ts findFloatingWidgetSet, for GET /floating-widget",
  ),
  appChromePublicRows: w1PublicRead({
    name: "app_config.market_app_chrome__public_rows",
    args: [],
    columns: [
      ["market", "text"],
      ["slot", "text"],
      ["destination", "text"],
      ["badge", "text"],
      ["_null_present", "text[]"],
      ["extra_ejson", "text"],
      ["extra_bson", "bytea"],
    ],
    body: APP_CHROME_PUBLIC_ROWS_BODY,
    source: "customer-api src/w1/app-chrome.ts readPublicAppChrome, for GET /app-chrome",
    reads: {
      "app_config.market_app_chrome": ["id", "market", "slot", "destination", "badge", "_null_present", "_extra_ejson", "_extra_bson"],
    },
    probe: [],
  }),
  flashSaleCurrent: w1PublicRead({
    name: "app_config.flash_sale_campaigns__public_current",
    args: ["text", "text", "text"],
    columns: [
      ["id", "text"],
      ["market_untyped", "boolean"],
      ["enabled_untyped", "boolean"],
      ["title", "text"],
      ["subtitle", "text"],
      ["starts_at", "timestamptz"],
      ["ends_at", "timestamptz"],
      ["appearance_ejson", "text"],
      ["appearance_state", "text"],
      ["items_ejson", "text"],
      ["items_state", "text"],
      ["extra_ejson", "text"],
      ["extra_bson", "bytea"],
    ],
    body: FLASH_SALE_CURRENT_BODY,
    source: "customer-api src/w1/flash-sale.ts getFlashSaleCurrent, for GET /flash-sale/current",
    reads: {
      "app_config.flash_sale_campaigns": [
        "id",
        "market",
        "enabled",
        "title",
        "subtitle",
        "starts_at",
        "ends_at",
        "appearance_ejson",
        "appearance_state",
        "items_ejson",
        "items_state",
        "_extra",
        "_extra_ejson",
        "_extra_bson",
      ],
    },
    probe: ["TH", "2026-11-01T00:00:00.000Z", "2026-11-01T12:00:00.000Z"],
  }),
} as const;

/** Every W1 public read, in the order the draft creates them. */
const W1_PUBLIC_READS_LIST: readonly W1Read[] = Object.values(W1_PUBLIC_READS);

/** The public reads as owned functions, for the grant manifest and the exactness spec. */
export const W1_PUBLIC_READ_DEFINERS: readonly DefinerFunction[] = W1_PUBLIC_READS_LIST;

/** The body of ddl/draft/w1-public-reads.sql (generate-ddl.ts adds the header). */
export function w1PublicReadsSql(): string {
  return W1_PUBLIC_READS_LIST.map(w1ReadSql).join("\n\n");
}
