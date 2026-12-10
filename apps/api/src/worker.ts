import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { runBootstrapPreflight } from './common/bootstrap-preflight';
import {
  resolveWorkerHealthPort,
  startWorkerHealthServer,
} from './worker-health';

/**
 * Worker entry point (gogocash-worker Railway service).
 *
 * Boots the SAME AppModule as dist/main as an application context: no HTTP
 * listener and no route mapping — but Nest still eagerly instantiates every
 * provider AND controller in the graph, and every lifecycle hook
 * (onModuleInit/onApplicationBootstrap) runs here too. Anything registered on
 * module lifecycle therefore runs in this process: @nestjs/schedule crons, the
 * outbox/lease consumers, boot-time index creation, and the Telegram
 * getUpdates poller when this service owns it. Do not assume "worker-only" or
 * "web-only" from the entry point — full-graph boot is the deliberate
 * tradeoff for sharing one image with zero module changes (a trimmed
 * WorkerModule importing only the scheduled-work modules is the cheaper-RAM
 * alternative if it ever matters).
 *
 * Which single-owner resources this service holds is decided entirely by env
 * (CRON_ENABLED, TELEGRAM_BOT_TOKEN + TELEGRAM_POLLER_ENABLED, QUEST_*,
 * WITHDRAWAL_*) — the entry point itself takes no position. Both entry points
 * log the same greppable scheduler-ownership line so a mis-split is a
 * one-line audit.
 *
 * The process stays alive on scheduler timers and driver sockets; on
 * SIGTERM/SIGINT enableShutdownHooks() drains via app.close() exactly like the
 * HTTP entry point (PostHog flush, GA4 buffer, Mongo disconnect).
 */
async function bootstrap() {
  // Safety prologue shared with src/main.ts — see common/bootstrap-preflight.
  const bootstrapOptions = runBootstrapPreflight();
  const app = await NestFactory.createApplicationContext(
    AppModule,
    bootstrapOptions,
  );
  app.enableShutdownHooks();
  const healthPort = resolveWorkerHealthPort(process.env);
  if (healthPort !== null) {
    const healthServer = await startWorkerHealthServer(healthPort);
    const closeHealth = () => {
      healthServer.close();
    };
    process.once('SIGTERM', closeHealth);
    process.once('SIGINT', closeHealth);
    Logger.log(
      `Worker application context started (health endpoint on port ${healthPort})`,
      'Bootstrap',
    );
    return;
  }
  Logger.log(
    'Worker application context started (no HTTP listener)',
    'Bootstrap',
  );
}
bootstrap().catch((error) => {
  console.error('Fatal worker bootstrap error:', error);
  process.exit(1);
});
