// The admin API's routes: the role-gated admin ops moved off Nest. Each one
// answers with the same status, body and headers as the Nest handler it
// replaces. The HTTP behaviour every route shares (matching, res.json, the
// exception filter, helmet and CORS) is packages/workers-kernel/src/http;
// the guard pipeline is src/admin/pipeline.ts.
import type { Hono } from "hono";

import { createExpressApp, type Route } from "../../../packages/workers-kernel/src/http/router.ts";
import type { AdminBindings } from "./env.ts";

/** The ops this Worker serves, in Nest's registration order. W1 S2's read lanes add the eight W1a reads. */
const ROUTES: readonly Route<AdminBindings>[] = [];

export type AdminAppOptions = {
  /** The clock for routes, tokens and error timestamps; new Date() by default. */
  readonly now?: () => Date;
  /** The served routes; the Worker's own list by default. Specs pass their own. */
  readonly routes?: readonly Route<AdminBindings>[];
};

export function createAdminApp(options: AdminAppOptions = {}): Hono<{ Bindings: AdminBindings }> {
  return createExpressApp<AdminBindings>(options.routes ?? ROUTES, { now: options.now });
}
