// Worker entry for gogocash-gateway. Only handlers are exported: the Workers
// runtime treats every named export of the main module as an entrypoint and
// refuses to start on a plain value. Helpers live in gateway.mjs.
import { WorkerEntrypoint } from "cloudflare:workers";

import { forwardForAdmin, handleRequest } from "./gateway.mjs";

// Durable Object classes must be exported by the main module.
export { ControlPlaneDO } from "./control-plane-do.mjs";

export default {
  async fetch(request, env) {
    return handleRequest(request, env);
  },
};

/**
 * Service-binding-only entrypoint for the admin Worker's real-data upstream
 * (preview runbook D2, phase 2). Public traffic on the gateway's route reaches
 * only the default fetch handler; only a Worker bound with
 * `entrypoint: "AdminUpstream"` can call `forward`.
 */
export class AdminUpstream extends WorkerEntrypoint {
  forward(request, clientIp) {
    return forwardForAdmin(request, clientIp, this.env);
  }
}
