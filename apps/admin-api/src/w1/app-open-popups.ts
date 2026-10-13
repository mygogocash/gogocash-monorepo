// GET /admin/app-open-popups (W1 op 7; route-manifest registration_index 279).
// A port of AppOpenPopupAdminController.list → AppOpenPopupService.getAll
// (apps/api/src/app-open-popup/app-open-popup-admin.controller.ts:65-73,
// app-open-popup.service.ts:187-203), which must answer with the same JSON
// for the same data:
//
// - Guards: the admin pipeline runs AuthAdminGuard and RolesGuard
//   (@Roles('viewer'), no @RequirePermission) before this handler.
// - No market scope: list() never resolves the admin's scope, so a country or
//   region admin, or one with an empty assignment, reads every market's set.
//   Adding clampRequestedMarket or assertInScope here would break parity.
// - Input: @Query('market') with no DTO, so the ValidationPipe only runs
//   String() on what Express's query parser made of it. Other keys are ignored.
// - Registry first: listIso2Codes() runs before the market is parsed, on every
//   request, and fails loud. A failed or refused registry read is the 500; only
//   the public read falls back to the compiled seed.
// - Market: requireAdminCmsMarket. Blank is TH; anything that is not a
//   registered ISO-2 is 400.
// - Set: a named market reads findOne({ market }) only, with no Thai fallback;
//   TH reads the named TH set, then the legacy key 'default' set.
// - Popups: every stored entry, unfiltered and uncapped, sorted by order
//   (stable), through Nest's toContract, shared with GET /app-open-popups
//   (customer-api src/w1/app-open-popups.ts).
import { parseIso2, SEEDED_COUNTRY_CODES, type AppOpenPopupSetResponse } from "@gogocash/contracts";

import { builtInException } from "../../../../packages/workers-kernel/src/index.ts";
import { queryString } from "../../../../packages/workers-kernel/src/http/query.ts";
import type { SqlClient } from "../../../../packages/workers-kernel/src/sql.ts";
import { findSet, listRegistry, readThSet, rowsFromDoc } from "../../../customer-api/src/w1/app-open-popups.ts";
import { adminRoute } from "../admin/pipeline.ts";

/** ADMIN_CMS_MARKET_REQUIRED_MESSAGE in apps/api/src/utils/strict-cms-market.ts:27-28. */
export const ADMIN_CMS_MARKET_REQUIRED_MESSAGE = "market must be TH or a registered country";

export type AdminCmsMarket = { kind: "th" } | { kind: "market"; code: string };

/** parseAdminCmsMarketQuery + requireAdminCmsMarket (strict-cms-market.ts:50-72), verbatim in behaviour. */
export function requireAdminCmsMarket(
  market: string | undefined,
  registered: readonly string[] = SEEDED_COUNTRY_CODES,
): AdminCmsMarket {
  if (market === undefined || market.trim() === "") return { kind: "th" };
  const code = parseIso2(market);
  if (!code || !registered.includes(code)) throw builtInException(400, ADMIN_CMS_MARKET_REQUIRED_MESSAGE);
  if (code === "TH") return { kind: "th" };
  return { kind: "market", code };
}

/** AppOpenPopupService.getAll(market) → readSetForAdmin(market). */
export async function listAdminAppOpenPopups(sql: SqlClient, market: string | undefined): Promise<AppOpenPopupSetResponse> {
  const registered = (await listRegistry(sql)).map((entry) => entry.iso2);
  const parsed = requireAdminCmsMarket(market, registered);
  if (parsed.kind === "market") return { popups: rowsFromDoc(await findSet(sql, "market", parsed.code)) };
  return { popups: await readThSet(sql) };
}

export const adminAppOpenPopupsRoute = adminRoute("GET /admin/app-open-popups", async ({ env, query }) =>
  listAdminAppOpenPopups(env.sql, queryString(query, "market")),
);
