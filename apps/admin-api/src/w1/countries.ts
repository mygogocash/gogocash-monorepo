// GET /admin/countries (W1 op 15; AdminCountriesController.list, route
// manifest registration_index 78). Nest runs AuthAdminGuard and RolesGuard
// (@Roles('viewer'), no @RequirePermission, no AdminRoleService), then
// CountriesService.list(): the same call as public GET /countries, so the
// body comes from customer-api's port of it (one SQL, one mapping):
// - no query DTO, no params, no body: every query string is ignored, never a 400;
// - no geo scope: a scoped or empty-scope admin sees every country, as in Nest;
// - no @Header, no audit, no write.
// The rows come from the SECURITY DEFINER function that runs customer-api's
// statement (W1_READS.countriesList, packages/db src/ddl/w1-reads.ts): admin_rw
// holds EXECUTE on it and no grant on the table (W1 Gate-1 Q8).
import { W1_READS } from "../../../../packages/db/src/ddl/w1-reads.ts";
import { listCountries } from "../../../customer-api/src/w1/countries.ts";
import { adminRoute } from "../admin/pipeline.ts";

export const adminCountriesRoute = adminRoute("GET /admin/countries", async ({ env }) => listCountries(env.sql, W1_READS.countriesList.call));
