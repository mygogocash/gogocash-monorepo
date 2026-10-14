// GET /app-open-popups (W1, app_config). A port of AppOpenPopupController
// .listActive → AppOpenPopupService.getActive(new Date(), country)
// (apps/api/src/app-open-popup/), which must answer with the same JSON for
// the same data:
//
// - Input: @Query('country') with no DTO, so the ValidationPipe only runs
//   String() on what Express's query parser made of it: ?country=a&country=b
//   is "a,b". Other query keys are ignored: there is no DTO to forbid them.
// - Market: parsePublicCountryQuery against the registry's iso2 codes, read
//   the way CountriesService.list() reads app_config.countries: String() of
//   the driver's value, wherever the bridge keeps it (the text column, an
//   explicit null, or the extras). A read that fails, a document the driver
//   refuses, or a String() that throws falls back to the compiled seed, as
//   Nest's publicRegisteredCodes and timezoneForPublicCountry do.
// - Set: findOne({ market }) then, for TH, the legacy findOne({ key:
//   'default' }). Mongo's equality also matches a BSON symbol or an array
//   holding the value; the bridge keeps those in the extras (jsonb, or bytes
//   when the extras are irregular), so both are searched. findOne has no
//   sort: the lowest id stands in for natural order.
// - Document: findOne().lean() deserializes the whole document (src/bson/),
//   so a value the driver refuses anywhere in it answers 500, as Nest does.
// - Popups: read from popups_ejson, the canonical EJSON text the bridge keeps
//   in stored order (the jsonb copy reorders keys), and mapped by Nest's own
//   toContract over the values the driver decodes. lean() applies no schema
//   default.
// - Gaps kept on purpose (test/app-open-popups.spec.ts pins each 500, so
//   lifting one changes that spec): popups held only as BSON bytes, a
//   registry iso2, name or timezone held only as bytes that is not a string,
//   and a repeated market or key where only some occurrences match.
import {
  APP_OPEN_POPUP_DURATIONS,
  APP_OPEN_POPUP_TIMEZONE,
  SEEDED_COUNTRIES,
  SEEDED_COUNTRY_CODES,
  countryTimezone,
  selectActiveAppOpenPopups,
  shouldAppendPublicCmsCountryQuery,
  type AppOpenPopup,
  type AppOpenPopupDuration,
  type AppOpenPopupSetResponse,
} from "@gogocash/contracts";

import type { AppBindings } from "../app.ts";
import { W1_PUBLIC_READS } from "../../../../packages/db/src/ddl/w1-public-reads.ts";
import { fromCanonicalEjson } from "../../../../packages/workers-kernel/src/bson/decode.ts";
import { bsonEqualsText, elementsNamed, envelopeExtras, leanExtras, readExtras } from "../../../../packages/workers-kernel/src/bson/extras.ts";
import { queryString } from "../../../../packages/workers-kernel/src/http/query.ts";
import type { Route } from "../../../../packages/workers-kernel/src/http/router.ts";
import type { SqlClient } from "../../../../packages/workers-kernel/src/sql.ts";
import { sqlstateOf } from "./sqlstate.ts";
import { parsePublicCountryQuery, type StrictCmsRead } from "./strict-cms-market.ts";

/** APP_OPEN_POPUP_SET_KEY in apps/api/src/app-open-popup/schemas/app-open-popup.schema.ts. */
const APP_OPEN_POPUP_SET_KEY = "default";

type MatchField = "market" | "key";

// One statement per field, built from the two constant names above, so no
// identifier ever comes from input. `matched` is Mongo's equality on what
// the columns and the jsonb extras hold: the string, a symbol of it, or an
// array holding either at top level (a nested array does not count). A row
// whose extras the bridge kept only as bytes, with the field not in its
// column, is returned too, for findSet to check in the bytes.
function findStatement(field: MatchField): string {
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

/**
 * The statements findSet runs, one per field: FIND_SQL itself, or a read model's calls of the SECURITY
 * DEFINER functions that run them, whose rows are the same, in the same order: the public read model's
 * (PUBLIC_FIND, for GET /app-open-popups; packages/db src/ddl/w1-public-reads.ts) or the admin read
 * model's (apps/admin-api; packages/db src/ddl/w1-reads.ts).
 */
export type FindSetStatements = Readonly<Record<MatchField, string>>;

const FIND_SQL: FindSetStatements = {
  market: findStatement("market"),
  key: findStatement("key"),
};

/**
 * The calls GET /app-open-popups sends instead of FIND_SQL: those of
 * app_config.app_open_popup_sets__public_find_by_market(text) and __public_find_by_key(text).
 */
const PUBLIC_FIND: FindSetStatements = {
  market: W1_PUBLIC_READS.popupSetByMarket.call,
  key: W1_PUBLIC_READS.popupSetByKey.call,
};

type SetRow = {
  id: string;
  /** Canonical EJSON v2 text of `popups`, or NULL when missing, null or kept as bytes. */
  popups_ejson: string | null;
  popups_state: "missing" | "null" | "empty" | "value" | null;
  /** The extras as canonical EJSON text, or NULL when there are none or they are bytes. */
  extra_ejson: string | null;
  /** The _extra_bson envelope; its "x" field holds irregular extras verbatim. */
  extra_bson: Uint8Array | null;
  matched: boolean;
};

// CountriesService.list(): find().sort({ iso2: 1 }), then String() of iso2,
// name and timezone. A non-string value sits in the extras, not the column.
const REGISTRY_SQL = `
  SELECT iso2, name, timezone, _null_present,
         locale_ids_ejson::text AS locale_ids_ejson, payout_rails_ejson::text AS payout_rails_ejson,
         _extra_ejson::text AS extra_ejson, _extra_bson AS extra_bson
    FROM app_config.countries
   ORDER BY iso2 COLLATE "C" ASC NULLS FIRST, id COLLATE "C" ASC`;

type RegistryRow = {
  iso2: string | null;
  name: string | null;
  timezone: string | null;
  _null_present: string[] | null;
  locale_ids_ejson: string | null;
  payout_rails_ejson: string | null;
  extra_ejson: string | null;
  extra_bson: Uint8Array | null;
};

/** The two registry fields this op reads, as list() maps them. */
type RegistryEntry = { readonly iso2: string; readonly timezone: string };

/** Raised for a stored value the port does not answer from yet; answers 500 (see the header). */
class AppOpenPopupsGapError extends Error {
  /** Value-free by construction (field names and codes), so the 500 log line may carry it. */
  readonly logDetail: string;
  constructor(message: string) {
    super(message);
    this.name = "AppOpenPopupsGapError";
    this.logDetail = this.message;
  }
}

// --- AppOpenPopupService's storage → wire mapping (app-open-popup.service.ts) ---

/** The persisted row shape, as lean() hands it over. */
type StoredPopupRow = {
  popup_id?: unknown;
  order?: unknown;
  image_desktop?: unknown;
  image_mobile?: unknown;
  link?: unknown;
  duration?: unknown;
  start_date?: unknown;
  end_forever?: unknown;
  end_date?: unknown;
  enabled?: unknown;
};

function asTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asDuration(value: unknown): AppOpenPopupDuration {
  return (APP_OPEN_POPUP_DURATIONS as readonly unknown[]).includes(value) ? (value as AppOpenPopupDuration) : "5";
}

/** toContract, verbatim: a null entry throws Nest's TypeError (a 500). */
function toContract(row: StoredPopupRow, index: number): AppOpenPopup {
  const order = Number(row.order);
  return {
    id: asTrimmedString(row.popup_id) || `pop-${index + 1}`,
    order: Number.isFinite(order) && order > 0 ? order : index + 1,
    imageDesktop: asTrimmedString(row.image_desktop),
    imageMobile: asTrimmedString(row.image_mobile),
    link: asTrimmedString(row.link),
    duration: asDuration(row.duration),
    startDate: asTrimmedString(row.start_date),
    endForever: row.end_forever !== false,
    endDate: asTrimmedString(row.end_date),
    enabled: row.enabled !== false,
  };
}

/** The stored `popups` value as lean() hands it over: undefined when missing, null when null. */
function storedPopups(doc: SetRow): unknown {
  // The driver decodes the whole document before lean() returns it.
  const popups = doc.popups_ejson === null ? undefined : fromCanonicalEjson(JSON.parse(doc.popups_ejson));
  const extras = leanExtras(readExtras(doc.extra_ejson, doc.extra_bson));
  if (doc.popups_ejson !== null) return popups;
  if (doc.popups_state === "null") return null;
  if (doc.popups_state === "value" || doc.popups_state === "empty") {
    throw new AppOpenPopupsGapError("popups is kept only as BSON bytes, which this port does not answer from yet");
  }
  // 'missing' leaves one case: a repeated name goes to the extras with every
  // occurrence, as bytes. The driver assigns each in turn, so the last wins.
  const last = extras.get("popups");
  if (!Array.isArray(last)) return undefined;
  if (last.length === 0) return [];
  throw new AppOpenPopupsGapError("popups repeats and its last occurrence is kept only as BSON bytes, which this port does not answer from yet");
}

/** rowsFromDoc: every stored row, ordered; not capped (getActive caps after filtering). */
export function rowsFromDoc(doc: SetRow | null): AppOpenPopup[] {
  if (doc === null) return [];
  const popups = storedPopups(doc);
  const rows = Array.isArray(popups) ? (popups as StoredPopupRow[]) : [];
  return rows.map(toContract).sort((a, b) => a.order - b.order);
}

/** Mongo's equality on a field the bridge kept only in the bytes extras. */
function bytesMatch(envelope: Uint8Array | null, name: MatchField, value: string): boolean {
  const extras = envelopeExtras(envelope);
  if (extras === null) return false;
  const occurrences = elementsNamed(extras, name);
  const hits = occurrences.filter((el) => bsonEqualsText(extras, el, value)).length;
  if (hits === occurrences.length) return hits > 0;
  if (hits === 0) return false;
  throw new AppOpenPopupsGapError(`${name} repeats and only some occurrences match; the server's pick is not modelled`);
}

/** findOne({ [name]: value }): the first matching row in id order. GET /admin/app-open-popups (apps/admin-api) shares it. */
export async function findSet(
  sql: SqlClient,
  name: MatchField,
  value: string,
  statements: FindSetStatements = FIND_SQL,
): Promise<SetRow | null> {
  const { rows } = await sql.query<SetRow>(statements[name], [value]);
  return rows.find((row) => row.matched || bytesMatch(row.extra_bson, name, value)) ?? null;
}

export async function readThSet(sql: SqlClient, statements: FindSetStatements = FIND_SQL): Promise<AppOpenPopup[]> {
  const namedTh = await findSet(sql, "market", "TH", statements);
  if (namedTh) return rowsFromDoc(namedTh);
  return rowsFromDoc(await findSet(sql, "key", APP_OPEN_POPUP_SET_KEY, statements));
}

async function readSetForPublic(sql: SqlClient, parsed: StrictCmsRead): Promise<AppOpenPopup[]> {
  if (parsed.kind === "empty") return [];
  if (parsed.kind === "market") {
    const doc = await findSet(sql, "market", parsed.code, PUBLIC_FIND);
    if (doc) return rowsFromDoc(doc);
    // CMS tenants stay empty; ISO-seed picker chrome keeps the Thai read.
    if (shouldAppendPublicCmsCountryQuery(parsed.code)) return [];
  }
  return readThSet(sql, PUBLIC_FIND);
}

// --- The registry (CountriesService.list), as far as this op reads it ---

const UNDECODED = Symbol("undecoded");

/** String(row[name]) of the driver's value, or UNDECODED for a non-string held only as bytes. */
function registryText(row: RegistryRow, extras: ReadonlyMap<string, unknown>, name: "iso2" | "name" | "timezone"): string | typeof UNDECODED {
  const typed = row[name];
  if (typed !== null) return typed;
  if (row._null_present?.includes(name)) return "null";
  if (!extras.has(name)) return "undefined";
  const value = extras.get(name);
  // The extras are either text or bytes, never both.
  if (row.extra_ejson !== null) return String(value);
  return typeof value === "string" ? value : UNDECODED;
}

/**
 * list(): the rows' iso2 and timezone, or the compiled seed when there is no row. `statement` returns
 * REGISTRY_SQL's rows: GET /app-open-popups passes the call of app_config.countries__public_registry()
 * (packages/db src/ddl/w1-public-reads.ts), and the admin read (apps/admin-api) calls it with no
 * fallback, passing the admin read model's call of the SECURITY DEFINER function that runs
 * REGISTRY_SQL (packages/db src/ddl/w1-reads.ts).
 */
export async function listRegistry(sql: SqlClient, statement: string = REGISTRY_SQL): Promise<readonly RegistryEntry[]> {
  const { rows } = await sql.query<RegistryRow>(statement);
  if (rows.length === 0) return SEEDED_COUNTRIES;
  // find() deserializes every document, then list() calls String() on iso2,
  // name and timezone of each row; a throw anywhere fails the read.
  let undecoded = false;
  const entries = rows.map((row) => {
    for (const text of [row.locale_ids_ejson, row.payout_rails_ejson]) {
      if (text !== null) fromCanonicalEjson(JSON.parse(text));
    }
    const extras = leanExtras(readExtras(row.extra_ejson, row.extra_bson));
    const [iso2, name, timezone] = (["iso2", "name", "timezone"] as const).map((key) => registryText(row, extras, key));
    if (iso2 === UNDECODED || name === UNDECODED || timezone === UNDECODED) undecoded = true;
    return { iso2, timezone };
  });
  if (undecoded) {
    throw new AppOpenPopupsGapError("a registry iso2, name or timezone is kept only as BSON bytes, which this port does not answer from yet");
  }
  return entries as RegistryEntry[];
}

/**
 * The registry, or null when Nest's list() would fail (Nest swallows that). customer_rw may only
 * EXECUTE the public function, so an inline REGISTRY_SQL would be refused and swallowed here as a
 * failed read: test/definer-calls.spec.ts pins the call.
 */
async function readRegistry(sql: SqlClient): Promise<readonly RegistryEntry[] | null> {
  try {
    return await listRegistry(sql, W1_PUBLIC_READS.countriesRegistry.call);
  } catch (error) {
    // A value the port does not answer from is not a failed read: say so.
    if (error instanceof AppOpenPopupsGapError) throw error;
    console.warn(`app_open_popups_registry_fallback sqlstate=${sqlstateOf(error)}`);
    return null;
  }
}

function timezoneFor(parsed: StrictCmsRead, countries: readonly RegistryEntry[] | null): string {
  if (parsed.kind === "empty") return APP_OPEN_POPUP_TIMEZONE;
  const iso2 = parsed.kind === "market" ? parsed.code : "TH";
  if (countries === null) return countryTimezone(iso2);
  // countryByIso2: the first entry with that code.
  return countries.find((entry) => entry.iso2 === iso2)?.timezone ?? countryTimezone(iso2);
}

/** AppOpenPopupService.getActive(now, country). */
async function listActiveAppOpenPopups(
  sql: SqlClient,
  country: string | undefined,
  now: Date,
): Promise<AppOpenPopupSetResponse> {
  const countries = await readRegistry(sql);
  const registered = countries === null ? SEEDED_COUNTRY_CODES : countries.map((entry) => entry.iso2);
  const parsed = parsePublicCountryQuery(country, registered);
  const popups = await readSetForPublic(sql, parsed);
  return { popups: selectActiveAppOpenPopups(popups, now, timezoneFor(parsed, countries)) };
}

/**
 * GET /app-open-popups: the request clock is Nest's getActive(new Date()). It
 * sends only calls: app_config.countries__public_registry()'s, then
 * app_config.app_open_popup_sets__public_find_by_market(text)'s and, for TH's
 * legacy set, __public_find_by_key(text)'s. customer_rw holds EXECUTE on those
 * functions and no table privilege.
 */
export const appOpenPopupsRoute: Route<AppBindings> = {
  op: "GET /app-open-popups",
  handle: ({ env, query, now }) => listActiveAppOpenPopups(env.sql, queryString(query, "country"), now),
};
