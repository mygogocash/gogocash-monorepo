// GET /app-chrome (W1, app_config). A port of AppChromeController.read and
// AppChromeService.getPublicChrome (apps/api/src/app-chrome/), which must
// answer with the same status, bytes and headers for the same data:
//
// - Input: the route reads @Query('market') with no DTO, so the global
//   ValidationPipe only runs String() on what Express's query parser made of
//   it (src/http/query.ts). A repeated ?market= is an array, which String()
//   joins with commas, so it never names a market. No input answers 400.
// - Rows: find().lean() with no filter and no sort, then resolveAppChrome from
//   @gogocash/contracts, the function Nest calls, so every default, every
//   coercion and the key order come from one place. The last row for a
//   (market, slot) wins; Mongo's natural order is approximated by _id order.
// - Each field reads as lean() hands it over: the typed column, an explicit
//   null (_null_present), or the value the bridge kept in the extras because
//   its BSON type did not fit the column (an Int32 density, a symbol market),
//   decoded as the Node driver decodes it (src/bson/). A document the driver
//   cannot deserialize fails the whole read, as Nest's find() does. A
//   document shaped like a DBRef at its root comes back as a DBRef, which
//   hides all four fields, so the row counts for nothing.
import { parseIso2, resolveAppChrome, type AppChromeRowLike, type ResolvedAppChrome } from "@gogocash/contracts";

import type { AppBindings } from "../app.ts";
import { W1_PUBLIC_READS } from "../../../../packages/db/src/ddl/w1-public-reads.ts";
import { isRootDbRef, leanExtras, readExtras } from "../../../../packages/workers-kernel/src/bson/extras.ts";
import { queryString } from "../../../../packages/workers-kernel/src/http/query.ts";
import type { Route } from "../../../../packages/workers-kernel/src/http/router.ts";
import type { SqlClient } from "../../../../packages/workers-kernel/src/sql.ts";

type PublicAppChrome = ResolvedAppChrome & {
  /** Uppercase ISO-2, or null when the query did not name a market. */
  market: string | null;
};

// No ORDER BY in Nest: Mongo returns natural (insertion) order, which Postgres
// does not keep and the bridge does not record. _id order equals insertion
// order only while every _id is server-generated or comes from a client whose
// clock is in sync, and only to the second. Two documents that normalise to
// one (market, slot) can resolve differently when one has an explicit or
// client-generated _id (mongosh, mongoimport, a skewed clock), or when both
// were inserted within the same second by different processes.
//
// Freshness: Nest reads Mongo live on every request. This SELECT must not be
// served from Hyperdrive's query cache, so the binding needs caching off.
const ROWS_SQL = `
  SELECT market, slot, destination, badge, _null_present,
         _extra_ejson::text AS extra_ejson, _extra_bson AS extra_bson
    FROM app_config.market_app_chrome
   ORDER BY id COLLATE "C" ASC`;

type ChromeRow = {
  market: string | null;
  slot: string | null;
  destination: string | null;
  badge: string | null;
  _null_present: string[] | null;
  extra_ejson: string | null;
  extra_bson: Uint8Array | null;
};

/** The only fields resolveAppChrome reads. */
const FIELDS = ["market", "slot", "destination", "badge"] as const;
type Field = (typeof FIELDS)[number];

/**
 * AppChromeService.getPublicChrome. `statement` returns ROWS_SQL's rows:
 * ROWS_SQL itself, or the call of app_config.market_app_chrome__public_rows(),
 * the SECURITY DEFINER function that runs it (packages/db
 * src/ddl/w1-public-reads.ts).
 */
export async function readPublicAppChrome(sql: SqlClient, market: string | undefined, statement: string = ROWS_SQL): Promise<PublicAppChrome> {
  const { rows } = await sql.query<ChromeRow>(statement);
  const lean = rows.map(leanRow);
  // AppChromeService's knownQueryMarket is parseIso2 (trim, upper-case, two letters).
  const code = parseIso2(market) ?? null;
  return { ...resolveAppChrome(lean, code), market: code };
}

/** One row as find().lean() returns it, limited to the fields read. */
function leanRow(row: ChromeRow): AppChromeRowLike {
  const fields = readExtras(row.extra_ejson, row.extra_bson);
  if (isRootDbRef(fields)) return {};
  const extras = leanExtras(fields);
  const lean: Partial<Record<Field, unknown>> = {};
  for (const field of FIELDS) {
    const column = row[field];
    if (column !== null) lean[field] = column;
    else if (row._null_present?.includes(field)) lean[field] = null;
    else if (extras.has(field)) lean[field] = extras.get(field);
  }
  return lean;
}

/**
 * GET /app-chrome (W1): the chrome a signed-out device reads at startup. It
 * sends only app_config.market_app_chrome__public_rows()'s call: customer_rw
 * holds EXECUTE on that function and no table privilege.
 */
export const appChromeRoute: Route<AppBindings> = {
  op: "GET /app-chrome",
  handle: ({ env, query }) => readPublicAppChrome(env.sql, queryString(query, "market"), W1_PUBLIC_READS.appChromePublicRows.call),
};
