// gogocash-customer-api Worker entry. Postgres is reached through Hyperdrive
// with one pg client per request (Hyperdrive pools behind it). Without the
// binding the Worker refuses with 503 rather than guessing a database.
import type { ExecutionContext } from "hono";
import { Client } from "pg";

import { createApp } from "./app.ts";
import type { SqlClient } from "./sql.ts";

export interface Env {
  HYPERDRIVE?: { connectionString: string };
}

const app = createApp();

function unavailable(): Response {
  return new Response(JSON.stringify({ statusCode: 503, message: "Service Unavailable" }), {
    status: 503,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (!env.HYPERDRIVE?.connectionString) return unavailable();
    const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
    await client.connect();
    const sql: SqlClient = {
      query: async (text, params) => {
        const result = await client.query(text, params === undefined ? [] : [...params]);
        return { rows: result.rows };
      },
    };
    try {
      return await app.fetch(request, { sql } as never, ctx);
    } finally {
      ctx.waitUntil(client.end());
    }
  },
};
