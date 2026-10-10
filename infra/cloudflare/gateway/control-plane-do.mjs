// ControlPlaneDO: the single store of the gateway's edge brake state. Kept
// apart from control-plane.mjs because it needs the Workers runtime module;
// worker.mjs exports it, and the handler code stays loadable under Node.
import { DurableObject } from "cloudflare:workers";

import { BRAKE_NAMES, parseBrakeState, RELEASED } from "./brakes.mjs";

export class ControlPlaneDO extends DurableObject {
  async getBrakes() {
    return parseBrakeState(await this.ctx.storage.get("brakes")) ?? { ...RELEASED };
  }

  /** Applies a partial change and records who made it. */
  async setBrakes(change, actor) {
    const next = { ...(await this.getBrakes()) };
    for (const name of BRAKE_NAMES) {
      if (typeof change?.[name] === "boolean") next[name] = change[name];
    }
    await this.ctx.storage.put("brakes", next);
    await this.ctx.storage.put("last_change", { at: new Date().toISOString(), actor, change });
    return next;
  }

  async lastChange() {
    return (await this.ctx.storage.get("last_change")) ?? null;
  }
}
