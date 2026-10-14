// GET /home-layout (W1, app_config). A port of HomeLayoutController.read and
// HomeLayoutService.getPublicLayout (apps/api/src/home-layout/), which must
// answer with the same JSON for the same data:
//
// - Input: @Query('market') with no DTO, so the ValidationPipe only runs
//   String() on what Express's query parser made of it: ["th", "sg"] reads
//   as "th,sg". Nothing is validated, so nothing answers 400.
// - Market: trim, toUpperCase, then /^[A-Z]{2}$/ only (parseIso2). There is
//   no registry check: any two letters read that market's document. Anything
//   else is the compiled default with market null, and no database read.
// - Read: findOne({ market }).lean(). Mongo's equality also matches an array
//   holding the code, and a BSON symbol equal to it. The bridge keeps a
//   non-string market in _extra (canonical EJSON) or, when the extras need
//   bytes, in the _extra_bson envelope; both are searched. A duplicate name is
//   matched on its first occurrence (BSONObj::getField, which both the
//   matcher and the uniq_market_home_layout index key read). Ties go to the
//   lowest _id, Mongo's insertion order for ObjectIds.
// - The driver deserialises the WHOLE matched document before lean() returns
//   it (src/bson/), so whatever makes bson throw answers 500, whichever field
//   it sits in. lean() keeps the LAST occurrence of a duplicate name, and
//   returns a document shaped like a DBRef as a DBRef, which has no modules,
//   id or state.
// - lean() applies no schema default, and every check Nest makes
//   (Array.isArray, instanceof Date, typeof "string") reads an explicit null
//   and a missing field the same way, so _null_present is not needed here.
// - modules: resolveHomeLayout (the very function Nest calls) runs over the
//   items as the driver decodes them. A null or undefined item makes it throw
//   a TypeError, which answers 500, as in Nest. source is "recorded" when the
//   stored array is non-empty, even if no element is a known module.
// - updated_at is read as epoch milliseconds, so no driver's timestamp parser
//   (PGlite turns a BC date into an Invalid Date) can change the instant. A
//   BSON date outside the JS range is an Invalid Date in bson, which passes
//   instanceof Date and prints as null; the port builds the same Date.
// - A row the bridge could not have written (a modules state with no value
//   anywhere, an envelope that is not the bridge's) answers 500 rather than a
//   guessed layout.
import { parseIso2, resolveHomeLayout, type HomeLayoutModule, type HomeLayoutModuleLike } from "@gogocash/contracts";

import type { AppBindings } from "../app.ts";
import { W1_PUBLIC_READS } from "../../../../packages/db/src/ddl/w1-public-reads.ts";
import { fromCanonicalEjson } from "../../../../packages/workers-kernel/src/bson/decode.ts";
import {
  StoredValueError,
  bsonEqualsText,
  elementsNamed,
  envelopeExtras,
  isRootDbRef,
  leanExtras,
  readExtras,
} from "../../../../packages/workers-kernel/src/bson/extras.ts";
import { queryString } from "../../../../packages/workers-kernel/src/http/query.ts";
import type { Route } from "../../../../packages/workers-kernel/src/http/router.ts";
import type { SqlClient } from "../../../../packages/workers-kernel/src/sql.ts";

type HomeLayoutView = {
  market: string | null;
  modules: HomeLayoutModule[];
  source: "compiled" | "recorded";
  updated_at?: Date;
  updated_by?: string;
};

/** The Mongo equality { market: $1 } over the typed column and the canonical EJSON extras. */
const MARKET_MATCH = `(market COLLATE "C" = $1
      OR (market IS NULL AND (
            _extra -> 'market' = jsonb_build_object('$symbol', $1::text)
         OR (jsonb_typeof(_extra -> 'market') = 'array'
             AND (_extra -> 'market' @> jsonb_build_array($1::text)
               OR _extra -> 'market' @> jsonb_build_array(jsonb_build_object('$symbol', $1::text)))))))`;

/**
 * The rows that match, plus the rows whose market may be held only in the
 * bytes extras (the typed column NULL, the extras not text, an envelope
 * present), which readMarket decides on, in _id order.
 */
const READ_SQL = `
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

type LayoutRow = {
  matched: boolean;
  modules: unknown;
  modules_state: string | null;
  updated_at_ms: string | null;
  updated_by: string | null;
  extra_ejson: string | null;
  extra_bson: unknown;
};

/** HomeLayoutService.readMarket on the document findOne returned. */
function storedLayout(market: string, row: LayoutRow): HomeLayoutView {
  // The driver decodes every field before lean() returns, so its refusals come first.
  const fields = readExtras(row.extra_ejson, row.extra_bson);
  const modules = row.modules === null ? null : fromCanonicalEjson(row.modules);
  if (isRootDbRef(fields)) {
    return { market, modules: resolveHomeLayout([]), source: "compiled" };
  }
  const extras = leanExtras(fields);
  let stored: unknown;
  if (extras.has("modules")) stored = extras.get("modules");
  else if (modules === null && (row.modules_state === "value" || row.modules_state === "empty")) {
    throw new StoredValueError("market_home_layout.modules");
  } else stored = modules;
  // Array.isArray decides in Nest; anything else is the compiled layout.
  const items = Array.isArray(stored) ? (stored as HomeLayoutModuleLike[]) : [];
  const updatedAt = extras.has("updated_at")
    ? extras.get("updated_at")
    : row.updated_at_ms === null
      ? undefined
      : new Date(Number(row.updated_at_ms));
  const updatedBy = extras.has("updated_by") ? extras.get("updated_by") : row.updated_by;
  return {
    market,
    modules: resolveHomeLayout(items),
    source: items.length > 0 ? "recorded" : "compiled",
    updated_at: updatedAt instanceof Date ? updatedAt : undefined,
    updated_by: typeof updatedBy === "string" ? updatedBy : undefined,
  };
}

// Also serves GET /admin/home-layout (apps/admin-api): getAdminLayout calls the same readMarket.
// `statement` returns READ_SQL's rows for [market]: READ_SQL itself, or a read model's call of the
// SECURITY DEFINER function that runs it: the public one for GET /home-layout (packages/db
// src/ddl/w1-public-reads.ts), the admin one for apps/admin-api (packages/db src/ddl/w1-reads.ts).
export async function readMarket(sql: SqlClient, market: string, statement: string = READ_SQL): Promise<HomeLayoutView> {
  const { rows } = await sql.query<LayoutRow>(statement, [market]);
  for (const row of rows) {
    // Every candidate's envelope is checked, so a row the bridge did not write fails closed.
    const bytes = envelopeExtras(row.extra_bson);
    if (row.matched === true) return storedLayout(market, row);
    // Mongo reads the first occurrence of a duplicate name (BSONObj::getField).
    const held = bytes === null ? undefined : elementsNamed(bytes, "market")[0];
    if (bytes !== null && held !== undefined && bsonEqualsText(bytes, held, market)) return storedLayout(market, row);
  }
  return { market, modules: resolveHomeLayout([]), source: "compiled" };
}

/** HomeLayoutService.getPublicLayout: `market` is the controller's argument after the ValidationPipe. */
async function getPublicLayout(sql: SqlClient, market: string | undefined): Promise<HomeLayoutView> {
  const code = parseIso2(market);
  if (!code) return { market: null, modules: resolveHomeLayout([]), source: "compiled" };
  return readMarket(sql, code, W1_PUBLIC_READS.homeLayoutReadMarket.call);
}

/**
 * GET /home-layout: unauthenticated, as in Nest. It sends only
 * app_config.market_home_layout__public_read_market(text)'s call, and none for
 * a query that names no market: customer_rw holds EXECUTE on that function
 * and no table privilege.
 */
export const homeLayoutRoute: Route<AppBindings> = {
  op: "GET /home-layout",
  handle: ({ env, query }) => getPublicLayout(env.sql, queryString(query, "market")),
};
