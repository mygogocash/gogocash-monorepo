// The customer API's routes. Each one answers with the same status, body and
// headers as the Nest handler it replaces, so the gateway can move an op
// between the two stacks without a client noticing. src/http/ is the Express
// and Nest behaviour every route shares (matching, res.json, the exception
// filter, helmet and CORS); src/w1/ holds the W1 ops.
//
// Plain Hono for now: @hono/zod-openapi needs zod 4, and this monorepo's
// root zod is 3 (pinned by @expo/cli), so its OpenAPI layer resolves the
// wrong zod. zod returns with the first route that validates input.
import type { Hono } from "hono";

import { createExpressApp, type HttpBindings } from "../../../packages/workers-kernel/src/http/router.ts";
import type { SqlClient } from "../../../packages/workers-kernel/src/sql.ts";
import { appChromeRoute } from "./w1/app-chrome.ts";
import { appOpenPopupsRoute } from "./w1/app-open-popups.ts";
import { countriesRoute } from "./w1/countries.ts";
import { CATALOG_NOT_PORTED, flashSaleRoute, type FlashSaleCatalog } from "./w1/flash-sale.ts";
import { floatingWidgetRoute } from "./w1/floating-widget.ts";
import { homeLayoutRoute } from "./w1/home-layout.ts";
import { providerAvailabilityRoute } from "./w1/provider-availability.ts";

/** What a route reads from the Worker: the database and Nest's env settings, as wrangler vars. */
export type AppBindings = HttpBindings & {
  sql: SqlClient;
  /** Flash Sale's kill switch: only "1" serves a campaign. */
  FLASH_SALE_ENABLED?: string;
  /** The floating widget's kill switch: only "1" (or a numeric 1 var) serves a widget. */
  FLOATING_WIDGET_ENABLED?: string | number | boolean;
  /** The public media origin and base path the widget's images must sit under. */
  R2_PUBLIC_BASE_URL?: string;
  /** The widget's upload folder, before slugging. */
  GCS_MEDIA_PREFIX_FLOATING_WIDGET?: string;
};

export type AppEnv = { Bindings: AppBindings };

export type AppOptions = {
  /** The clock for routes and error timestamps; new Date() by default. */
  readonly now?: () => Date;
  /** Flash Sale's live-item re-check (catalog.*, a later wave); refuses with 503 until then. */
  readonly flashSaleCatalog?: FlashSaleCatalog;
};

export function createApp(options: AppOptions = {}): Hono<AppEnv> {
  // Nest's registration order (packages/api-contract/route-manifest.json).
  return createExpressApp<AppBindings>(
    [
      countriesRoute,
      appOpenPopupsRoute,
      providerAvailabilityRoute,
      appChromeRoute,
      homeLayoutRoute,
      flashSaleRoute(options.flashSaleCatalog ?? CATALOG_NOT_PORTED),
      floatingWidgetRoute,
    ],
    { now: options.now },
  );
}
