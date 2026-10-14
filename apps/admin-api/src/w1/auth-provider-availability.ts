// GET /admin/auth-provider-availability (W1 op 5, manifest index 282, sub-scope W1a-2): a port of
// AdminAuthProviderAvailabilityController.read (apps/api/src/auth-provider-availability/
// admin-auth-provider-availability.controller.ts:44-66). Same status, headers and body bytes for the same data.
//
// - Guards: the admin pipeline runs AuthAdminGuard and RolesGuard (@Roles('viewer'), no @RequirePermission,
//   no AdminRoleService, maintenance "allow") before this handler.
// - Scope is resolved first, always (AdminScopeService.resolveFromRequest, admin-scope.service.ts:99-110). It
//   reads the region catalog even for HQ, so a region row the catalog cannot spread is a 500 for any admin
//   who gets this far.
// - ?market: @Query('market') with no DTO and no pipe; the global ValidationPipe only runs String() on it, so a
//   repeated key reads "a,b". Nothing here answers 400.
// - A ?market outside the admin's countries is an empty object, never 403: the handler clamps
//   (clampRequestedMarket), it does not assert (assertInScope). Both {} answers read no matrix, as in Nest.
// - The matrix is customer-api's getProviderAvailability, the port of the very getMatrix both Nest
//   controllers call (one SQL, one mapping), over the SECURITY DEFINER function that runs its
//   statement (W1_READS.providerAvailabilityRows, packages/db src/ddl/w1-reads.ts; Gate-1 Q8).
import { W1_READS } from "../../../../packages/db/src/ddl/w1-reads.ts";
import { clampRequestedMarket, isEmptyCountryAssignment, isHqCountrySet } from "../../../../packages/workers-kernel/src/index.ts";
import { queryString } from "../../../../packages/workers-kernel/src/http/query.ts";
import { getProviderAvailability } from "../../../customer-api/src/w1/provider-availability.ts";
import { adminRoute } from "../admin/pipeline.ts";

const ROWS = W1_READS.providerAvailabilityRows.call;

export const adminAuthProviderAvailabilityReadRoute = adminRoute("GET /admin/auth-provider-availability", async ({ env, query, access }) => {
  const resolved = access();
  if (isEmptyCountryAssignment(resolved.countrySet)) return {};
  const requested = queryString(query, "market")?.trim();
  if (!requested && !isHqCountrySet(resolved.countrySet)) {
    return getProviderAvailability(env.sql, resolved.countrySet[0], ROWS);
  }
  const clamped = clampRequestedMarket(requested, resolved.countrySet);
  if (clamped.kind === "empty") return {};
  // ?market shows that market's RESOLVED matrix (base ⊕ overlay).
  return getProviderAvailability(env.sql, clamped.kind === "value" ? clamped.value : requested, ROWS);
});
