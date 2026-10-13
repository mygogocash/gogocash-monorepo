// The part of workerd's "cloudflare:workers" module this Worker uses. A local
// declaration rather than @cloudflare/workers-types: no new dependency.
declare module "cloudflare:workers" {
  /** A named RPC entrypoint: workerd constructs it per call with the caller's ctx and this Worker's env. */
  export abstract class WorkerEntrypoint<Env = unknown> {
    protected readonly ctx: import("hono").ExecutionContext;
    protected readonly env: Env;
    constructor(ctx: import("hono").ExecutionContext, env: Env);
  }
}
