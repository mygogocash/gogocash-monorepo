// gogocash-customer-api Worker entry. Postgres is reached through Hyperdrive
// with one pg client per request (Hyperdrive pools behind it), opened on the
// first query: an answer that needs no database never connects, and a failed
// connect is the route's 500 envelope, as Nest answers when Mongo is down,
// not Cloudflare's error page. A connect that takes longer than Nest's buffer
// timeout is that 500 too. Without the binding the Worker refuses every
// request with 503 rather than guess a database.
import type { ExecutionContext } from "hono";
import { Client } from "pg";

import { createApp, type AppBindings } from "./app.ts";
import { corsAllowSet, withAppHeaders } from "../../../packages/workers-kernel/src/http/app-headers.ts";
import { HttpError } from "../../../packages/workers-kernel/src/http/errors.ts";
import { exceptionResponse } from "../../../packages/workers-kernel/src/http/response.ts";
import { requestTarget, targetPathname } from "../../../packages/workers-kernel/src/http/url.ts";
import { lazySqlClient } from "../../../packages/workers-kernel/src/sql.ts";

export interface Env extends Omit<AppBindings, "sql"> {
  HYPERDRIVE?: { connectionString: string };
}

/** Mongoose's bufferTimeoutMS default (10 s, mongoose/lib/connection.js:884): the bound on a read waiting for its connection. */
const CONNECT_TIMEOUT_MS = 10_000;

const app = createApp();

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (!env.HYPERDRIVE?.connectionString) {
      const error = new HttpError(503, "Service Unavailable", "no HYPERDRIVE binding");
      const response = await exceptionResponse(request, error, new Date(), { "Cache-Control": "no-store" });
      return withAppHeaders(response, request, targetPathname(requestTarget(request.url)), corsAllowSet(env.CORS_EXTRA_ORIGINS));
    }
    const sql = lazySqlClient(
      new Client({ connectionString: env.HYPERDRIVE.connectionString, connectionTimeoutMillis: CONNECT_TIMEOUT_MS }),
    );
    try {
      return await app.fetch(request, { ...env, sql }, ctx);
    } finally {
      ctx.waitUntil(sql.end().catch(() => undefined));
    }
  },
};
