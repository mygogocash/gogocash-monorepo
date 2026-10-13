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
// - Arrays keep only the registry's known values; any other fee lane reads
//   as "USD"; updated_at and updated_by appear only when they are a date and
//   a string, as JSON.stringify drops an undefined key.
// - With no row at all, the compiled seed list answers, as in Nest.
// - The statement is a seam (W1 S4a): GET /countries runs LIST_SQL inline;
//   the admin-api Worker passes the call of the SECURITY DEFINER function
//   that runs the same statement (packages/db src/ddl/w1-reads.ts), whose
//   rows are the same, in the same order. The extras and the structured
//   cells' canonical EJSON text are selected for that one statement shape.
import {
  SEEDED_COUNTRIES,
  isCountryFeeLane,
  isCountryLocaleId,
  isCountryPayoutRail,
  type CountryRecord,
} from "@gogocash/contracts";

import type { AppBindings } from "../app.ts";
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

/** A structured cell's canonical EJSON parsed as JSON: the value its derived jsonb column holds. */
function ejsonCell(text: string | null): unknown {
  return text === null ? null : JSON.parse(text);
}

/** What Mongo held for a scalar field: the value, an explicit null, or nothing. */
function stored<K extends keyof CountryRow>(row: CountryRow, field: K): CountryRow[K] | undefined {
  if (row[field] !== null) return row[field];
  return row._null_present?.includes(field) ? null : undefined;
}

// Also serves GET /admin/countries and GET /admin/app-chrome (apps/admin-api): both call CountriesService.list().
// `statement` returns LIST_SQL's rows: LIST_SQL itself, or the admin read model's call of it.
export async function listCountries(sql: SqlClient, statement: string = LIST_SQL): Promise<{ countries: CountryView[] }> {
  const { rows } = await sql.query<CountryRow>(statement);
  if (rows.length === 0) {
    return { countries: SEEDED_COUNTRIES.map((country) => ({ ...country })) };
  }
  return {
    countries: rows.map((row) => {
      const updatedAt = stored(row, "updated_at");
      const updatedBy = stored(row, "updated_by");
      const feeLane = stored(row, "fee_lane");
      const localeIds = ejsonCell(row.locale_ids_ejson);
      const payoutRails = ejsonCell(row.payout_rails_ejson);
      return {
        iso2: String(stored(row, "iso2")),
        name: String(stored(row, "name")),
        timezone: String(stored(row, "timezone")),
        locale_ids: Array.isArray(localeIds) ? localeIds.filter(isCountryLocaleId) : [],
        payout_rails: Array.isArray(payoutRails) ? payoutRails.filter(isCountryPayoutRail) : [],
        fee_lane: isCountryFeeLane(feeLane) ? feeLane : "USD",
        updated_at: updatedAt instanceof Date ? updatedAt : undefined,
        updated_by: typeof updatedBy === "string" ? updatedBy : undefined,
      } as CountryView;
    }),
  };
}

/** GET /countries (W1): the registered markets, or the compiled seed list. */
export const countriesRoute: Route<AppBindings> = {
  op: "GET /countries",
  handle: ({ env }) => listCountries(env.sql),
};
