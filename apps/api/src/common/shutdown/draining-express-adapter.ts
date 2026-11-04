import { ExpressAdapter } from '@nestjs/platform-express';

/**
 * #4193: Nest awaits the HTTP adapter's beforeClose() in prepareClose(),
 * before every lifecycle hook (onModuleDestroy included). Waiting for running
 * handlers here lets them finish against the live app: analytics, FX
 * persistence, the rate-limit store and MongoDB are all still attached.
 * super.beforeClose() keeps return503OnClosing's 503 for late arrivals.
 */
export class DrainingExpressAdapter extends ExpressAdapter {
  /** Wired in main.ts once the app exists; a no-op until then. */
  waitForHandlers: () => Promise<void> = async () => undefined;

  override async beforeClose(): Promise<void> {
    super.beforeClose();
    await this.waitForHandlers();
  }
}
