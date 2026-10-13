// What the admin-api Worker is configured with, and what its routes read.
// env-parity.json lists every setting with the Nest source that reads the
// same name (test/env-parity.spec.ts reads the declarations below); set each
// to Nest's value for the environment before an op flips.
import type { HttpBindings } from "../../../packages/workers-kernel/src/http/router.ts";
import type { AdminAuthzEnv } from "../../../packages/workers-kernel/src/index.ts";
import type { SqlClient } from "../../../packages/workers-kernel/src/sql.ts";

/** A Hyperdrive binding, as far as this Worker reads one. */
export type HyperdriveBinding = { readonly connectionString: string };

export interface AdminApiEnv extends HttpBindings, AdminAuthzEnv {
  /** The admin_rw Hyperdrive config, caching disabled. Without it every call is a 503. */
  HYPERDRIVE?: HyperdriveBinding;
  /** Nest's JWT_ADMIN_SECRET, a Worker secret. Without it every call is a 503. */
  JWT_ADMIN_SECRET?: string;
}

/** A route's bindings: the Worker's settings, the request's database client and the staff member's IP the gateway passed. */
export type AdminBindings = Omit<AdminApiEnv, "HYPERDRIVE"> & {
  readonly sql: SqlClient;
  readonly clientIp: string;
};
