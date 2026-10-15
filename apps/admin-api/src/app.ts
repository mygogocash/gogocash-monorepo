// The admin API's routes: the role-gated admin ops moved off Nest. Each one
// answers with the same status, body and headers as the Nest handler it
// replaces. The HTTP behaviour every route shares (matching, res.json, the
// exception filter, helmet and CORS) is packages/workers-kernel/src/http;
// the guard pipeline is src/admin/pipeline.ts. Every route must be built by
// adminRoute: createAdminApp refuses any other route when it is built.
import type { Hono } from "hono";

import { readNestBody } from "../../../packages/workers-kernel/src/http/body.ts";
import { createExpressApp, type Route } from "../../../packages/workers-kernel/src/http/router.ts";
import { isAdminRoute } from "./admin/pipeline.ts";
import type { AdminBindings } from "./env.ts";
import { adminAppChromeReadRoute } from "./w1/app-chrome.ts";
import { adminAppOpenPopupsRoute } from "./w1/app-open-popups.ts";
import { adminAuthProviderAvailabilityReadRoute } from "./w1/auth-provider-availability.ts";
import { adminCountriesRoute } from "./w1/countries.ts";
import { adminFlashSalesListRoute } from "./w1/flash-sales.ts";
import { adminFloatingWidgetRoute } from "./w1/floating-widget.ts";
import { adminHomeLayoutReadRoute } from "./w1/home-layout.ts";
import { landingRailsRoute, OFFER_JSON } from "./w1/landing-rails.ts";

/** The ops this Worker serves, in Nest's registration order: the eight W1a reads (W1 S2). test/routes.spec.ts pins the list. */
export const ROUTES: readonly Route<AdminBindings>[] = [
  adminCountriesRoute, // 78
  adminAppOpenPopupsRoute, // 279
  adminAuthProviderAvailabilityReadRoute, // 282
  adminAppChromeReadRoute, // 285
  adminHomeLayoutReadRoute, // 288
  // Found Offers print through the hydrated-Offer serializer (W1 S2b); a value it cannot reproduce answers 503.
  landingRailsRoute(OFFER_JSON), // 307
  adminFlashSalesListRoute, // 583
  adminFloatingWidgetRoute, // 589
];

export type AdminAppOptions = {
  /** The clock for routes, tokens and error timestamps; new Date() by default. */
  readonly now?: () => Date;
  /** The served routes, each built by adminRoute; the Worker's own list by default. Specs pass their own. */
  readonly routes?: readonly Route<AdminBindings>[];
};

export function createAdminApp(options: AdminAppOptions = {}): Hono<{ Bindings: AdminBindings }> {
  const routes = options.routes ?? ROUTES;
  for (const route of routes) {
    // The kernel's router serves any route it is given, guarded or not.
    if (!isAdminRoute(route)) throw new Error(`${route.op} was not built by adminRoute, so it would be served without the guard pipeline`);
  }
  // Nest's body parsers run before routing and the guards (W1 S3): a malformed body is refused here, before any guard or query.
  return createExpressApp<AdminBindings>(routes, { now: options.now, readBody: readNestBody });
}
