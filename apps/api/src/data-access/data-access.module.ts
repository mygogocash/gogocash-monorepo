import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from '../config/data-store.config';
import {
  attachPostgresPoolMonitor,
  PostgresAlertMonitor,
} from './postgres/postgres-monitor';

/**
 * The process's one Postgres pool. Null while the store is Mongo, which
 * opens no Postgres connection.
 */
export const POSTGRES_POOL = Symbol('POSTGRES_POOL');

/**
 * The process's one Postgres alert monitor (#6431), watching that pool. Null
 * while the store is Mongo, and null for a pool stand-in that cannot emit
 * events. `OpsAlertModule` subscribes to it and sends each state change as an
 * ops alert; the monitor itself knows nothing about email.
 */
export const POSTGRES_ALERT_MONITOR = Symbol('POSTGRES_ALERT_MONITOR');

/** The monitor with the function that stops it watching. Not exported. */
interface PostgresAlertMonitorHandle {
  readonly monitor: PostgresAlertMonitor;
  readonly detach: () => void;
}

const POSTGRES_ALERT_MONITOR_HANDLE = Symbol('POSTGRES_ALERT_MONITOR_HANDLE');

/**
 * Many specs put a bare object where the pool goes (`{ end }`, `{ query }`).
 * Only a pool that emits events can be watched, so anything else gets no
 * monitor and boots as before.
 */
function canEmitEvents(pool: unknown): pool is Pool {
  return (
    typeof pool === 'object' &&
    pool !== null &&
    typeof (pool as { on?: unknown }).on === 'function'
  );
}

function attachAlertMonitor(
  pool: Pool | null,
): PostgresAlertMonitorHandle | null {
  if (!canEmitEvents(pool)) return null;
  const monitor = new PostgresAlertMonitor();
  return { monitor, detach: attachPostgresPoolMonitor(pool, monitor) };
}

/**
 * Owns that pool for one Nest process (#6408 Part 3b-2). The modules that
 * register the transaction port import it explicitly, not as a global
 * module, so a spec that builds one of those modules gets the same pool.
 * Both the API and the worker boot one AppModule, so each process opens
 * one pool, and runs one monitor on it.
 *
 * The pool ends in `onApplicationShutdown`, where Mongoose closes its
 * connection, and not in `onModuleDestroy`. `close()` runs every
 * `onModuleDestroy` first, then every `beforeApplicationShutdown`, where
 * `@nestjs/schedule` stops the crons, and `onApplicationShutdown` last. A
 * worker cron that began a transaction in the gap would find the pool ended
 * (#6696 review, L7).
 *
 * The monitor stops watching just before the pool ends: `end()` refuses new
 * connects and closes every client, and that is a shutdown, not an outage.
 */
@Module({
  providers: [
    {
      provide: POSTGRES_POOL,
      useFactory: (): Pool | null => {
        if (resolveDataStoreConfig(process.env).store !== 'postgres') {
          return null;
        }
        // Lazy require keeps `pg` unloaded on a Mongo boot (#6696 review, L1).
        const { createPostgresPool } =
          require('./postgres/postgres-pool') as typeof import('./postgres/postgres-pool');
        return createPostgresPool(process.env);
      },
    },
    {
      provide: POSTGRES_ALERT_MONITOR_HANDLE,
      inject: [POSTGRES_POOL],
      useFactory: attachAlertMonitor,
    },
    {
      provide: POSTGRES_ALERT_MONITOR,
      inject: [POSTGRES_ALERT_MONITOR_HANDLE],
      useFactory: (
        handle: PostgresAlertMonitorHandle | null,
      ): PostgresAlertMonitor | null => handle?.monitor ?? null,
    },
  ],
  exports: [POSTGRES_POOL, POSTGRES_ALERT_MONITOR],
})
export class DataAccessModule implements OnApplicationShutdown {
  constructor(
    @Inject(POSTGRES_POOL) private readonly pool: Pool | null,
    @Inject(POSTGRES_ALERT_MONITOR_HANDLE)
    private readonly alertMonitor: PostgresAlertMonitorHandle | null,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    this.alertMonitor?.detach();
    if (this.pool) await this.pool.end();
  }
}
