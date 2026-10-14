// GET /admin/home-layout (W1 op 1, manifest 288). A port of
// AdminHomeLayoutController.read and HomeLayoutService.getAdminLayout
// (apps/api/src/home-layout/admin-home-layout.controller.ts:33-38,
// home-layout.service.ts:68-76), answering the same bytes:
//
// - Guards: the admin pipeline runs first (maintenance "allow", AuthAdminGuard
//   with assertOperationAllowed, RolesGuard floor viewer, no permission path),
//   so its refusals win over the 400 below; this handler runs only on allow.
// - Input: @Query('market') with no DTO: String() of what Express's query
//   parser made of it, then trim, toUpperCase and /^[A-Z]{2}$/ (parseIso2 is
//   the service's knownQueryMarket). Anything else is the 400 below, before any
//   data read.
// - No geo-scope: the handler takes no request and the service reads no scope,
//   so a country or region admin reads any market, as in Nest. GET /home-layout
//   serves the same document to anyone.
// - Read: the very readMarket the public port runs (customer-api
//   src/w1/home-layout.ts), over the SECURITY DEFINER function that runs its
//   statement (W1_READS.homeLayoutReadMarket, packages/db src/ddl/w1-reads.ts),
//   so admin_rw needs no grant on the codec and fidelity columns (Gate-1 Q8).
// - No Cache-Control, cache, transaction or audit: Nest has none.
import { parseIso2 } from "@gogocash/contracts";

import { W1_READS } from "../../../../packages/db/src/ddl/w1-reads.ts";
import { builtInException } from "../../../../packages/workers-kernel/src/index.ts";
import { queryString } from "../../../../packages/workers-kernel/src/http/query.ts";
import { readMarket } from "../../../customer-api/src/w1/home-layout.ts";
import { adminRoute } from "../admin/pipeline.ts";

/** HomeLayoutService.getAdminLayout's refusal (home-layout.service.ts:71-73), byte for byte. */
export const NAME_A_MARKET = "Name a market. An unscoped read would hide which country this layout belongs to.";

/** GET /admin/home-layout, role-gated (viewer). */
export const adminHomeLayoutReadRoute = adminRoute("GET /admin/home-layout", async ({ env, query }) => {
  const code = parseIso2(queryString(query, "market"));
  if (!code) throw builtInException(400, NAME_A_MARKET);
  return readMarket(env.sql, code, W1_READS.homeLayoutReadMarket.call);
});
