// The customer API's routes. Each one answers with the same status, body and
// content type as the Nest handler it replaces, so the gateway can move an
// op between the two stacks without a client noticing.
//
// Plain Hono for now: @hono/zod-openapi needs zod 4, and this monorepo's
// root zod is 3 (pinned by @expo/cli), so its OpenAPI layer resolves the
// wrong zod. zod returns with the first route that validates input.
import { Hono } from "hono";

import type { SqlClient } from "./sql.ts";
import { listCountries } from "./w1/countries.ts";

/** Express's res.json content type, byte for byte. */
const JSON_TYPE = "application/json; charset=utf-8";

export type AppEnv = { Bindings: { sql: SqlClient } };

/** Plain JSON.stringify, as Express's res.json writes it. */
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": JSON_TYPE } });
}

export function createApp() {
  const app = new Hono<AppEnv>();
  // GET /countries (W1): the registered markets, or the compiled seed list.
  app.get("/countries", async (c) => json(await listCountries(c.env.sql)));
  return app;
}
