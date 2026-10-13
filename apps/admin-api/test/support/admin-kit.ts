// What the W1 S2 read lanes' HTTP specs share: the bindings a route sees in a
// test, a token signed as AdminSessionService.issueTokens signs it, and one
// request through createAdminApp with the op's own route. Every value is
// synthetic, and the secret is the fixed public test secret the S1 matrix and
// the golden fixtures sign with (packages/api-contract-golden src/tokens.ts).
import { GOLDEN_ADMIN_SECRET, mintAdminToken, type GoldenAdminAuth } from "../../../../packages/api-contract-golden/src/index.ts";
import type { Route } from "../../../../packages/workers-kernel/src/http/router.ts";
import type { SqlClient } from "../../../../packages/workers-kernel/src/sql.ts";
import { createAdminApp } from "../../src/app.ts";
import type { AdminBindings } from "../../src/env.ts";

export { SESSION_AND_MAINTENANCE_ENV } from "../golden/kit.ts";

/** The staff member's IP the gateway passes (a documentation address). */
export const TEST_CLIENT_IP = "203.0.113.7";

/** The bindings a route sees: `sql`, the test secret, the client IP, and the Nest settings in `env`. */
export function adminBindings(sql: SqlClient, env: Readonly<Record<string, string>> = {}): AdminBindings {
  return { ...env, JWT_ADMIN_SECRET: GOLDEN_ADMIN_SECRET, sql, clientIp: TEST_CLIENT_IP };
}

/** The Authorization header of an admin access token for `auth`, issued at the clock `nowMs`. */
export function bearer(auth: GoldenAdminAuth, nowMs: number): Record<string, string> {
  return { authorization: `Bearer ${mintAdminToken(auth, nowMs)}` };
}

export type AdminCall = { readonly status: number; readonly headers: Headers; readonly text: string };

/** One request through createAdminApp({ now, routes }) with the test bindings. */
export async function callAdmin(options: {
  readonly routes: readonly Route<AdminBindings>[];
  readonly sql: SqlClient;
  readonly nowMs: number;
  readonly path: string;
  readonly init?: RequestInit;
  readonly env?: Readonly<Record<string, string>>;
}): Promise<AdminCall> {
  const app = createAdminApp({ now: () => new Date(options.nowMs), routes: options.routes });
  const response = await app.request(options.path, options.init, adminBindings(options.sql, options.env));
  return { status: response.status, headers: response.headers, text: await response.text() };
}
