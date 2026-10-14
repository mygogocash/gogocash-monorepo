// GET /countries (W1, app_config). A port of CountriesService.list
// (apps/api/src/countries/countries.service.ts), which must answer with the
// same JSON for the same data:
//
// - Order: Mongo's find().sort({ iso2: 1 }) compares strings byte by byte
//   and puts a null or missing iso2 first, so the query orders by
//   iso2 COLLATE "C" NULLS FIRST (Postgres' default is NULLS LAST).
// - String(row.x) of a field Mongo did not store is "undefined", and of an
//   explicit null is "null". The column is NULL either way; _null_present
//   lists the fields that were an explicit null, which tells them apart.
// - A value the bridge keeps in the row's extras (a symbol, a number or a
//   boolean where a text column stands) is read as the driver hands it to
//   lean(), as listRegisteredCodes reads it (./floating-widget.ts), and the
//   structured cells' canonical EJSON as the driver decodes it, so a symbol
//   reads as its string. Every row is decoded before any is mapped, so a
//   document the driver refuses fails the read, as Nest's find() does (500).
// - Where the port cannot place or print a value exactly, it answers 503,
//   never a guess (W1 S4a): an iso2 held in the extras (Mongo sorts it by
//   BSON type, which ORDER BY on the text column cannot reproduce), a
//   document shaped like a DBRef at its root (the driver hands lean() a
//   DBRef), and a name or timezone whose String() is not reproduced here (a
//   document, an array, a date, whose String() depends on the process time
//   zone, or a value the decoder keeps opaque).
// - Arrays keep only the registry's known values; any other fee lane reads
//   as "USD"; updated_at and updated_by appear only when they are a date and
//   a string, as JSON.stringify drops an undefined key.
// - With no row at all, the compiled seed list answers, as in Nest.
// - The statement is a seam (W1 S4a, S4b): GET /countries passes the call
//   of app_config.countries__public_list(), the SECURITY DEFINER function
//   that runs LIST_SQL (packages/db src/ddl/w1-public-reads.ts), and the
//   admin-api Worker passes the call of its admin twin,
//   app_config.countries__list() (src/ddl/w1-reads.ts). Both answer
//   LIST_SQL's rows, in its order. customer_rw holds EXECUTE on
//   the public function and no table privilege. LIST_SQL stays the seam's
//   default, and packages/db test/w1-public-reads.pglite.spec.ts fails if it
//   and the function's body drift. The extras and the structured cells'
//   canonical EJSON text are selected for that one statement shape.
import {
  SEEDED_COUNTRIES,
  isCountryFeeLane,
  isCountryLocaleId,
  isCountryPayoutRail,
  type CountryRecord,
} from "@gogocash/contracts";

import type { AppBindings } from "../app.ts";
import { W1_PUBLIC_READS } from "../../../../packages/db/src/ddl/w1-public-reads.ts";
import { fromCanonicalEjson } from "../../../../packages/workers-kernel/src/bson/decode.ts";
import { isRootDbRef, leanExtras, readExtras } from "../../../../packages/workers-kernel/src/bson/extras.ts";
import { HttpError } from "../../../../packages/workers-kernel/src/http/errors.ts";
import type { Route } from "../../../../packages/workers-kernel/src/http/router.ts";
import type { SqlClient } from "../../../../packages/workers-kernel/src/sql.ts";

export type CountryView = CountryRecord & { updated_at?: Date; updated_by?: string };

const LIST_SQL = `
  SELECT iso2, name, timezone,
         locale_ids_ejson::text AS locale_ids_ejson, payout_rails_ejson::text AS payout_rails_ejson,
         fee_lane, updated_at, updated_by, _null_present,
         _extra_ejson::text AS extra_ejson, _extra_bson AS extra_bson
    FROM app_config.countries
   ORDER BY iso2 COLLATE "C" ASC NULLS FIRST, id COLLATE "C" ASC`;

type CountryRow = {
  iso2: string | null;
  name: string | null;
  timezone: string | null;
  /** Canonical EJSON text of locale_ids, or NULL when missing, null or held in the extras. */
  locale_ids_ejson: string | null;
  payout_rails_ejson: string | null;
  fee_lane: string | null;
  updated_at: Date | null;
  updated_by: string | null;
  _null_present: string[] | null;
  /** The extras as canonical EJSON text, or NULL when there are none or they are bytes. */
  extra_ejson: string | null;
  /** The _extra_bson envelope. */
  extra_bson: Uint8Array | null;
};

/** The scalar fields list() reads. */
type ScalarField = "iso2" | "name" | "timezone" | "fee_lane" | "updated_at" | "updated_by";

/** One document as find().lean() hands it to list(), limited to the fields list() reads. */
type StoredCountry = {
  /** The driver hands lean() a DBRef for this document. */
  readonly rootDbRef: boolean;
  /** iso2 is held in the extras: it was not a string Postgres text can hold. */
  readonly iso2Held: boolean;
  /** A scalar field's stored value: an extra, its typed cell, an explicit null, or missing. */
  readonly field: (name: ScalarField) => unknown;
  readonly localeIds: unknown;
  readonly payoutRails: unknown;
};

/** A value the port cannot place or print exactly: the route answers 503 and logs the reason, never a guess. */
class CountriesUnportable extends HttpError {
  constructor(reason: string) {
    super(503, "Service Unavailable", `countries_unportable ${reason}`);
    this.name = "CountriesUnportable";
  }
}

/**
 * Decodes one row as the driver deserializes its document: every extra
 * (readExtras) and each structured cell's canonical EJSON. A value the driver
 * refuses throws here.
 */
function storedCountry(row: CountryRow): StoredCountry {
  const fields = readExtras(row.extra_ejson, row.extra_bson);
  const extras = leanExtras(fields);
  const structured = (name: "locale_ids" | "payout_rails", ejson: string | null): unknown =>
    extras.has(name) ? extras.get(name) : ejson === null ? null : fromCanonicalEjson(JSON.parse(ejson));
  return {
    rootDbRef: isRootDbRef(fields),
    iso2Held: extras.has("iso2"),
    field: (name) => (extras.has(name) ? extras.get(name) : row[name] !== null ? row[name] : row._null_present?.includes(name) ? null : undefined),
    localeIds: structured("locale_ids", row.locale_ids_ejson),
    payoutRails: structured("payout_rails", row.payout_rails_ejson),
  };
}

/** String(value) as list() prints it, for the values whose String() this port reproduces exactly. */
function printed(value: unknown, name: "name" | "timezone"): string {
  if (value === undefined || value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  throw new CountriesUnportable(`${name}-not-printable`);
}

/** list()'s map over one decoded document. */
function countryView(stored: StoredCountry): CountryView {
  if (stored.rootDbRef) throw new CountriesUnportable("root-dbref");
  if (stored.iso2Held) throw new CountriesUnportable("iso2-held");
  const { field, localeIds, payoutRails } = stored;
  const updatedAt = field("updated_at");
  const updatedBy = field("updated_by");
  const feeLane = field("fee_lane");
  return {
    iso2: String(field("iso2")),
    name: printed(field("name"), "name"),
    timezone: printed(field("timezone"), "timezone"),
    locale_ids: Array.isArray(localeIds) ? localeIds.filter(isCountryLocaleId) : [],
    payout_rails: Array.isArray(payoutRails) ? payoutRails.filter(isCountryPayoutRail) : [],
    fee_lane: isCountryFeeLane(feeLane) ? feeLane : "USD",
    updated_at: updatedAt instanceof Date ? updatedAt : undefined,
    updated_by: typeof updatedBy === "string" ? updatedBy : undefined,
  } as CountryView;
}

// Also serves GET /admin/countries and GET /admin/app-chrome (apps/admin-api): both call CountriesService.list().
// `statement` returns LIST_SQL's rows: LIST_SQL itself, or a read model's call of it (the public
// read model's for GET /countries, the admin read model's for apps/admin-api).
export async function listCountries(sql: SqlClient, statement: string = LIST_SQL): Promise<{ countries: CountryView[] }> {
  const { rows } = await sql.query<CountryRow>(statement);
  if (rows.length === 0) {
    return { countries: SEEDED_COUNTRIES.map((country) => ({ ...country })) };
  }
  // find() deserializes every document before list() maps one: a refusal anywhere comes before any 503.
  const documents = rows.map(storedCountry);
  return { countries: documents.map(countryView) };
}

/**
 * GET /countries (W1): the registered markets, or the compiled seed list. It
 * sends only app_config.countries__public_list()'s call: customer_rw holds
 * EXECUTE on that function and no table privilege.
 */
export const countriesRoute: Route<AppBindings> = {
  op: "GET /countries",
  handle: ({ env }) => listCountries(env.sql, W1_PUBLIC_READS.countriesList.call),
};
