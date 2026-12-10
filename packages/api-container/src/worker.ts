import {
  DurableObject,
  type DurableObjectNamespace,
  type DurableObjectState,
  type ExecutionContext,
  type ScheduledController,
} from "cloudflare:workers";

import {
  DEFAULT_INSTANCE_NAME,
  LOCATION_HINT,
  isKeepWarmEnabled,
  selectInstanceName,
  type WorkerEnv,
} from "./config.ts";
import { ApiContainerController } from "./container-controller.ts";

export interface ApiWorkerEnv extends WorkerEnv {
  API_CONTAINER: DurableObjectNamespace;
}

export class ApiContainer extends DurableObject<ApiWorkerEnv> {
  readonly #controller: ApiContainerController;

  constructor(ctx: DurableObjectState, env: ApiWorkerEnv) {
    super(ctx, env);
    this.#controller = new ApiContainerController(ctx, env);
  }

  async fetch(request: Request): Promise<Response> {
    return this.#controller.fetch(request);
  }

  async keepWarm(): Promise<{ running: boolean; bootedNow: boolean }> {
    return this.#controller.keepWarm();
  }
}

export default {
  async fetch(request: Request, env: ApiWorkerEnv): Promise<Response> {
    const instanceName = selectInstanceName(request, env);
    const id = env.API_CONTAINER.idFromName(instanceName);
    const stub = env.API_CONTAINER.get(id, { locationHint: LOCATION_HINT });
    return stub.fetch(request);
  },

  async scheduled(
    _controller: ScheduledController,
    env: ApiWorkerEnv,
    ctx: ExecutionContext,
  ): Promise<void> {
    if (!isKeepWarmEnabled(env)) {
      return;
    }
    const id = env.API_CONTAINER.idFromName(DEFAULT_INSTANCE_NAME);
    const stub = env.API_CONTAINER.get(id, { locationHint: LOCATION_HINT });
    if (typeof stub.keepWarm === "function") {
      ctx.waitUntil(stub.keepWarm());
    }
  },
};
