// GET /admin/app-chrome (W1 op 3, manifest registration_index 285, app_config).
// A port of AdminAppChromeController.read → AppChromeService.getView
// (apps/api/src/app-chrome/admin-app-chrome.controller.ts:33-37,
// apps/api/src/app-chrome/app-chrome.service.ts:139-172 and 245-247), which must
// answer with the same status, bytes and headers for the same data:
//
// - Auth is the admin pipeline's (AuthAdminGuard, then RolesGuard with
//   @Roles('viewer')). The handler reads no request input and no admin scope:
//   read() takes no @Query, @Param, @Body or @Req, and getView() applies no
//   geo-scope, so every admin the guards admit gets the same answer.
// - Rows: find().lean() with no filter and no sort, Mongo's natural order,
//   stood in for by _id order (as customer-api's GET /app-chrome does). Each
//   field reads as lean() hands it over: the typed column, an explicit null
//   (_null_present), or the value the bridge kept in the extras, decoded as the
//   Node driver decodes it. A document the driver refuses fails the read (500);
//   one shaped like a DBRef at its root has none of its fields. updated_at is
//   read as epoch milliseconds, so no driver's timestamp parser can move it.
// - Countries: getView calls CountriesService.list(), so this calls customer-api's
//   port of it (listCountries; one SQL, one mapping, shared with GET /countries
//   and GET /admin/countries) and keeps its documented gaps (README gap 8).
// - Body: { chrome, recorded } from the contracts functions getView calls and
//   getView's own mapping, so every default, coercion and key order is Nest's.
import {
  isKnownChromeDestination,
  resolveAppChromeMatrix,
  resolveFeatureBadge,
  type AppChromeFeatureBadge,
  type AppChromeMatrix,
  type AppChromeRowLike,
} from "@gogocash/contracts";

import { isRootDbRef, leanExtras, readExtras } from "../../../../packages/workers-kernel/src/bson/extras.ts";
import type { SqlClient } from "../../../../packages/workers-kernel/src/sql.ts";
import { listCountries } from "../../../customer-api/src/w1/countries.ts";
import { adminRoute } from "../admin/pipeline.ts";

/** AppChromeRecord (app-chrome.service.ts:39-46): a recorded row as the admin panel shows it. */
type AppChromeRecord = {
  market: string;
  slot: string;
  destination: string;
  badge?: AppChromeFeatureBadge;
  updated_at?: Date;
  updated_by?: string;
};

/** AppChromeView (app-chrome.service.ts:48-53). */
type AppChromeView = { chrome: AppChromeMatrix; recorded: AppChromeRecord[] };

/** Every market_app_chrome row with the cells getView reads, unordered. */
const APP_CHROME_ADMIN_ROWS_BODY = `
  SELECT id, market, slot, destination, badge,
         (extract(epoch FROM updated_at) * 1000)::bigint::text AS updated_at_ms,
         updated_by, _null_present,
         _extra_ejson::text AS extra_ejson, _extra_bson AS extra_bson
    FROM app_config.market_app_chrome`;

// No ORDER BY in Nest: natural order, which Postgres does not keep and the
// bridge does not record. _id order equals insertion order while every _id is
// server-generated or comes from one process in clock order (README gap).
// W1 Gate-1 Q8: this inline read needs SELECT on _extra_ejson and _extra_bson;
// S4 swaps it for a SECURITY DEFINER call with the same columns.
const APP_CHROME_ADMIN_ROWS_SQL = `
  SELECT market, slot, destination, badge, updated_at_ms, updated_by, _null_present, extra_ejson, extra_bson
    FROM (${APP_CHROME_ADMIN_ROWS_BODY}) AS stored
   ORDER BY id COLLATE "C" ASC`;

type ChromeRow = {
  market: string | null;
  slot: string | null;
  destination: string | null;
  badge: string | null;
  updated_at_ms: string | null;
  updated_by: string | null;
  _null_present: string[] | null;
  extra_ejson: string | null;
  extra_bson: Uint8Array | null;
};

/** The fields getView reads. */
const FIELDS = ["market", "slot", "destination", "badge", "updated_at", "updated_by"] as const;
type Field = (typeof FIELDS)[number];
type LeanChromeRow = AppChromeRowLike & { updated_at?: unknown; updated_by?: unknown };

function typedCell(row: ChromeRow, field: Field): unknown {
  if (field === "updated_at") return row.updated_at_ms === null ? null : new Date(Number(row.updated_at_ms));
  return row[field];
}

/** One row as find().lean() returns it, limited to the fields getView reads. */
function leanRow(row: ChromeRow): LeanChromeRow {
  const fields = readExtras(row.extra_ejson, row.extra_bson);
  if (isRootDbRef(fields)) return {};
  const extras = leanExtras(fields);
  const lean: Partial<Record<Field, unknown>> = {};
  for (const field of FIELDS) {
    const column = typedCell(row, field);
    if (column !== null) lean[field] = column;
    else if (row._null_present?.includes(field)) lean[field] = null;
    else if (extras.has(field)) lean[field] = extras.get(field);
  }
  return lean;
}

/** AppChromeService.getView(): resolved chrome of every known market plus the recorded rows. */
export async function readAdminAppChromeView(sql: SqlClient): Promise<AppChromeView> {
  const { rows } = await sql.query<ChromeRow>(APP_CHROME_ADMIN_ROWS_SQL);
  // The driver decodes every document before find() resolves, so a refusal fails the read here.
  const lean = rows.map(leanRow);
  const { countries } = await listCountries(sql);
  return {
    chrome: resolveAppChromeMatrix(
      lean,
      countries.map((country) => country.iso2),
    ),
    // getView's mapping, verbatim (app-chrome.service.ts:147-170).
    recorded: lean.flatMap((row): AppChromeRecord[] => {
      if (typeof row.market !== "string" || !isKnownChromeDestination(row.slot, row.destination)) {
        return [];
      }
      const badge = typeof row.badge === "string" ? resolveFeatureBadge(String(row.destination), row.badge) : undefined;
      return [
        {
          market: row.market,
          slot: String(row.slot),
          destination: String(row.destination),
          ...(badge && badge !== "none" ? { badge } : {}),
          updated_at: row.updated_at instanceof Date ? row.updated_at : undefined,
          updated_by: typeof row.updated_by === "string" ? row.updated_by : undefined,
        },
      ];
    }),
  };
}

/** GET /admin/app-chrome (W1 op 3): viewer and up, any scope, no input. */
export const adminAppChromeReadRoute = adminRoute("GET /admin/app-chrome", async ({ env }) => readAdminAppChromeView(env.sql));
