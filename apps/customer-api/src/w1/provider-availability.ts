// GET /auth/provider-availability (W1, app_config). A port of
// AuthProviderAvailabilityController.read and AuthProviderAvailabilityService
// .getMatrix (apps/api/src/auth-provider-availability/), which must answer
// with the same JSON for the same data:
//
// - Public, as in Nest: no guard, no rate limit, nothing private in the body.
// - ?market: @Query('market') with no DTO, so the ValidationPipe only runs
//   String() on what Express's query parser made of it: a repeated key
//   arrives as "a,b". normalizeMarketCode (parseIso2) then trims, upper-cases
//   and wants exactly two A-Z letters; anything else reads the base matrix.
//   No registry check and no 400: an unrecognised market must never block
//   the sign-in screen.
// - Rows come back in Mongo's natural order, which is insertion order. The
//   closest stored proxy is the ObjectId, so the query orders by id
//   COLLATE "C" (the hex text sorts as the ObjectId bytes do). The order is
//   visible: a platform or provider key sits where its first row put it, and
//   a later duplicate only changes the value.
// - lean() hands back what Mongo stored. Only a string platform, provider or
//   market counts, and the driver promotes a BSON symbol to a string, which
//   the bridge keeps in _extra as {"$symbol": ...}; every other type, null or
//   absence fails the same checks. enabled is true only for BSON true.
// - A row whose market is not a two-letter code after normalising (missing,
//   null, a number, "VNM") is a BASE row, exactly as rowMarketCode reads it.
// - What no column holds sits in the extras (src/bson/): a duplicated name
//   has no column and all its occurrences there, and lean() keeps the LAST.
//   The driver decodes every document whole, so a value it refuses anywhere
//   (invalid UTF-8, a regex JS cannot compile, a malformed subtype-2 binary)
//   makes Nest's find() reject and the whole read answer 500, and a document
//   shaped like a DBRef at its root reads as a DBRef, which has no fields.
// - Hyperdrive: this is an auth path that must reflect an admin's save at
//   once, as Nest's live find() does, so it needs the caching-DISABLED
//   Hyperdrive config (approved program: "caching off for money, auth and
//   read-after-write paths"). A cached config would serve an old matrix for
//   up to max_age + stale_while_revalidate.
import {
  isAuthPlatform,
  isAuthProviderId,
  parseIso2,
  type AuthPlatform,
  type AuthProviderAvailability,
} from "@gogocash/contracts";

import type { AppBindings } from "../app.ts";
import { W1_PUBLIC_READS } from "../../../../packages/db/src/ddl/w1-public-reads.ts";
import { isRootDbRef, leanExtras, readExtras } from "../../../../packages/workers-kernel/src/bson/extras.ts";
import { queryString } from "../../../../packages/workers-kernel/src/http/query.ts";
import type { Route } from "../../../../packages/workers-kernel/src/http/router.ts";
import type { SqlClient } from "../../../../packages/workers-kernel/src/sql.ts";

const ROWS_SQL = `
  SELECT COALESCE(platform, _extra -> 'platform' ->> '$symbol') AS platform,
         COALESCE(provider, _extra -> 'provider' ->> '$symbol') AS provider,
         COALESCE(market, _extra -> 'market' ->> '$symbol') AS market,
         enabled,
         _extra_ejson::text AS extra_ejson,
         _extra_bson
    FROM app_config.auth_provider_availability
   ORDER BY id COLLATE "C" ASC`;

type AvailabilityRow = {
  platform: string | null;
  provider: string | null;
  market: string | null;
  enabled: boolean | null;
  extra_ejson: string | null;
  _extra_bson: Uint8Array | null;
};

/** The fields buildMatrix reads, as lean() hands them over (Nest's AvailabilityRow). */
type LeanRow = { platform?: unknown; provider?: unknown; market?: unknown; enabled?: unknown };

/** A row as lean() would hand it over: the typed column (or its promoted symbol), else what the extras hold. */
function leanRow(row: AvailabilityRow): LeanRow {
  const fields = readExtras(row.extra_ejson, row._extra_bson);
  if (isRootDbRef(fields)) return {};
  const extras = leanExtras(fields);
  return {
    platform: row.platform ?? extras.get("platform"),
    provider: row.provider ?? extras.get("provider"),
    market: row.market ?? extras.get("market"),
    enabled: row.enabled ?? extras.get("enabled"),
  };
}

/** Matrix from rows of ONE scope: base (undefined) or one market's overlay. */
function buildMatrix(rows: readonly LeanRow[], market: string | undefined): AuthProviderAvailability {
  const matrix: AuthProviderAvailability = {};
  for (const row of rows) {
    if (!isAuthPlatform(row.platform) || !isAuthProviderId(row.provider)) continue;
    if (parseIso2(row.market) !== market) continue;
    matrix[row.platform] = { ...matrix[row.platform], [row.provider]: row.enabled === true };
  }
  return matrix;
}

/** Per-platform shallow merge: an absent provider keeps its recorded opinion. */
function mergeAvailability(
  current: AuthProviderAvailability,
  patch: AuthProviderAvailability,
): AuthProviderAvailability {
  const merged: AuthProviderAvailability = { ...current };
  for (const platform of Object.keys(patch) as AuthPlatform[]) {
    merged[platform] = { ...current[platform], ...patch[platform] };
  }
  return merged;
}

/** The base matrix, with ?market's overlay merged on top when it names a market. */
// Also serves GET /admin/auth-provider-availability (apps/admin-api): both controllers call getMatrix.
// `statement` returns ROWS_SQL's rows: ROWS_SQL itself, or a read model's call of the SECURITY DEFINER
// function that runs it: the public one for GET /auth/provider-availability (packages/db
// src/ddl/w1-public-reads.ts), the admin one for apps/admin-api (packages/db src/ddl/w1-reads.ts).
export async function getProviderAvailability(
  sql: SqlClient,
  market: string | undefined,
  statement: string = ROWS_SQL,
): Promise<AuthProviderAvailability> {
  const rows = (await sql.query<AvailabilityRow>(statement)).rows.map(leanRow);
  const marketCode = parseIso2(market);
  const base = buildMatrix(rows, undefined);
  if (!marketCode) return base;
  return mergeAvailability(base, buildMatrix(rows, marketCode));
}

/**
 * GET /auth/provider-availability (W1): which login buttons to draw, read
 * before anyone signs in. Deliberately unauthenticated, as in Nest. It sends
 * only app_config.auth_provider_availability__public_rows()'s call:
 * customer_rw holds EXECUTE on that function and no table privilege.
 */
export const providerAvailabilityRoute: Route<AppBindings> = {
  op: "GET /auth/provider-availability",
  handle: ({ env, query }) => getProviderAvailability(env.sql, queryString(query, "market"), W1_PUBLIC_READS.providerAvailabilityRows.call),
};
