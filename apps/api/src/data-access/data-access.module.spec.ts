import {
  Injectable,
  Module,
  type BeforeApplicationShutdown,
  type OnModuleDestroy,
} from '@nestjs/common';
import { EventEmitter } from 'node:events';

import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_ALERT_MONITOR,
  POSTGRES_POOL,
} from './data-access.module';
import { PostgresAlertMonitor } from './postgres/postgres-monitor';

/** Lets every pending microtask run, so a promise that is not awaited shows. */
const flush = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));

describe('DataAccessModule shutdown (#6696 review, L7)', () => {
  it('ends the pool after beforeApplicationShutdown, where the crons stop, and close() waits for it', async () => {
    const events: string[] = [];
    let endWasCalled!: () => void;
    const endCalled = new Promise<void>((resolve) => {
      endWasCalled = resolve;
    });
    let finishEnd!: () => void;
    const end = jest.fn((): Promise<void> => {
      events.push('pool.end');
      endWasCalled();
      return new Promise<void>((resolve) => {
        finishEnd = resolve;
      });
    });

    /**
     * Stands in for @nestjs/schedule, whose crons keep running until its
     * beforeApplicationShutdown has finished.
     */
    @Injectable()
    class CronStandIn implements OnModuleDestroy, BeforeApplicationShutdown {
      onModuleDestroy(): void {
        events.push('onModuleDestroy');
      }

      async beforeApplicationShutdown(): Promise<void> {
        events.push('beforeApplicationShutdown');
        await flush();
      }
    }
    @Module({ providers: [CronStandIn] })
    class CronModule {}

    const moduleRef = await Test.createTestingModule({
      imports: [DataAccessModule, CronModule],
    })
      .overrideProvider(POSTGRES_POOL)
      .useValue({ end } as unknown as Pool)
      .compile();

    let closed = false;
    const closing = moduleRef.close().then(() => {
      closed = true;
    });
    await endCalled;
    await flush();

    // No cron can reach the pool after it ended: every hook before the
    // shutdown phase, the crons' included, had finished when the pool ended.
    expect(events).toEqual([
      'onModuleDestroy',
      'beforeApplicationShutdown',
      'pool.end',
    ]);
    // close() has not resolved while the pool is still ending.
    expect(closed).toBe(false);

    finishEnd();
    await closing;
    expect(closed).toBe(true);
    expect(end).toHaveBeenCalledTimes(1);
  });

  it('ends nothing when the store is Mongo and the pool is null', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [DataAccessModule],
    })
      .overrideProvider(POSTGRES_POOL)
      .useValue(null)
      .compile();

    await expect(moduleRef.close()).resolves.toBeUndefined();
  });
});

describe('DataAccessModule Postgres alert monitor (#6431)', () => {
  it('attaches one monitor to the pool, exports it, and detaches it before the pool ends', async () => {
    const order: string[] = [];
    const pool = Object.assign(new EventEmitter(), {
      end: jest.fn((): Promise<void> => {
        // The listener count at the moment the pool ends: a monitor still
        // listening here would count the shutdown's own connect refusals.
        order.push(
          `pool.end with ${pool.listenerCount('error')} error listeners`,
        );
        return Promise.resolve();
      }),
    });

    const moduleRef = await Test.createTestingModule({
      imports: [DataAccessModule],
    })
      .overrideProvider(POSTGRES_POOL)
      .useValue(pool as unknown as Pool)
      .compile();

    const monitor = moduleRef.get<PostgresAlertMonitor | null>(
      POSTGRES_ALERT_MONITOR,
    );
    expect(monitor).toBeInstanceOf(PostgresAlertMonitor);
    expect(pool.listenerCount('error')).toBe(1);

    // A restart signal on the pool reaches the exported monitor.
    pool.emit(
      'error',
      Object.assign(new Error('terminated'), { code: '57P01' }),
    );
    expect(monitor?.getState('pg.compute_restart')).toBe('firing');

    await moduleRef.close();
    expect(order).toEqual(['pool.end with 0 error listeners']);
  });

  it('provides no monitor while the store is Mongo and the pool is null', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [DataAccessModule],
    })
      .overrideProvider(POSTGRES_POOL)
      .useValue(null)
      .compile();

    expect(moduleRef.get(POSTGRES_ALERT_MONITOR)).toBeNull();
    await moduleRef.close();
  });

  it('provides no monitor, and still boots, for a pool stand-in that cannot emit events', async () => {
    const end = jest.fn(() => Promise.resolve());
    const moduleRef = await Test.createTestingModule({
      imports: [DataAccessModule],
    })
      .overrideProvider(POSTGRES_POOL)
      .useValue({ end } as unknown as Pool)
      .compile();

    expect(moduleRef.get(POSTGRES_ALERT_MONITOR)).toBeNull();
    await moduleRef.close();
    expect(end).toHaveBeenCalledTimes(1);
  });
});
