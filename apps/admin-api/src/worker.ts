// gogocash-admin-api Worker entry (migration Route A, W1 S2). Only handlers
// are exported: workerd treats every named export of the main module as an
// entrypoint. The admin API has no route: the gateway's service binding calls
// AdminUpstream.forward (src/serve.ts); the default handler refuses anything
// else without touching the database.
import { WorkerEntrypoint } from "cloudflare:workers";

import type { AdminApiEnv } from "./env.ts";
import { serveAdminUpstream } from "./serve.ts";

export class AdminUpstream extends WorkerEntrypoint<AdminApiEnv> {
  forward(request: Request, clientIp: string): Promise<Response> {
    return serveAdminUpstream(request, clientIp, this.env, this.ctx);
  }
}

export default {
  fetch(): Response {
    return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  },
};
