// The "cloudflare:workers" module for vitest (vitest.config.ts aliases it):
// workerd's WorkerEntrypoint keeps the ctx and env it is constructed with.
export class WorkerEntrypoint<Env = unknown> {
  protected readonly ctx: unknown;
  protected readonly env: Env;

  constructor(ctx: unknown, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }
}
