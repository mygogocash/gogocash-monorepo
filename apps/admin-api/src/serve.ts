// What the AdminUpstream entrypoint does with a call (src/worker.ts). Kept out
// of the main module, whose every named export workerd treats as an entrypoint.
//
// The gateway's contract (infra/cloudflare/gateway/worker.mjs AdminUpstream,
// gateway.mjs forwardForAdmin): forward(request, clientIp), where clientIp is
// the staff member's cf-connecting-ip. A call without a literal IP is refused
// as the gateway refuses it. Without its Hyperdrive binding or
// JWT_ADMIN_SECRET the Worker answers every call with 503 and opens no
// connection. Postgres is reached with one pg client per request, opened on
// the first query (Hyperdrive pools behind it).
import type { ExecutionContext } from "hono";
import { Client } from "pg";

import { corsAllowSet, withAppHeaders } from "../../../packages/workers-kernel/src/http/app-headers.ts";
import { HttpError } from "../../../packages/workers-kernel/src/http/errors.ts";
import { exceptionResponse } from "../../../packages/workers-kernel/src/http/response.ts";
import { requestTarget, targetPathname } from "../../../packages/workers-kernel/src/http/url.ts";
import { lazySqlClient } from "../../../packages/workers-kernel/src/sql.ts";
import { createAdminApp } from "./app.ts";
import { isClientIp } from "./client-ip.ts";
import type { AdminApiEnv } from "./env.ts";

/** Mongoose's bufferTimeoutMS default (10 s): the bound on a read waiting for its connection. */
const CONNECT_TIMEOUT_MS = 10_000;

const app = createAdminApp();

/** The gateway's own refusal (gateway.mjs refuse()). */
function refuse(message: string): Response {
  return new Response(message, { status: 503, headers: { "Cache-Control": "no-store" } });
}

async function unavailable(request: Request, env: AdminApiEnv, detail: string): Promise<Response> {
  const response = await exceptionResponse(request, new HttpError(503, "Service Unavailable", detail), new Date(), {
    "Cache-Control": "no-store",
  });
  return withAppHeaders(response, request, targetPathname(requestTarget(request.url)), corsAllowSet(env.CORS_EXTRA_ORIGINS));
}

/** The request without the headers no admin call forwards (gateway.mjs isAdminPrivateHeader). */
function withoutPrivateHeaders(request: Request): Request {
  const headers = new Headers();
  for (const [name, value] of request.headers) {
    const lower = name.toLowerCase();
    if (lower === "cookie" || lower.startsWith("cf-") || lower.startsWith("x-middleware-")) continue;
    headers.append(name, value);
  }
  return new Request(request, { headers });
}

export async function serveAdminUpstream(
  request: Request,
  clientIp: unknown,
  env: AdminApiEnv,
  ctx: ExecutionContext,
): Promise<Response> {
  const ip = typeof clientIp === "string" ? clientIp.trim() : "";
  if (!isClientIp(ip)) return refuse("Admin upstream refused: no client IP");
  if (!env.HYPERDRIVE?.connectionString) return unavailable(request, env, "no HYPERDRIVE binding");
  if (!env.JWT_ADMIN_SECRET) return unavailable(request, env, "no JWT_ADMIN_SECRET");
  const { HYPERDRIVE: hyperdrive, ...settings } = env;
  const sql = lazySqlClient(new Client({ connectionString: hyperdrive.connectionString, connectionTimeoutMillis: CONNECT_TIMEOUT_MS }));
  try {
    return await app.fetch(withoutPrivateHeaders(request), { ...settings, sql, clientIp: ip }, ctx);
  } finally {
    ctx.waitUntil(sql.end().catch(() => undefined));
  }
}
