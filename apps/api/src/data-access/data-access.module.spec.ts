import {
  Injectable,
  Module,
  type BeforeApplicationShutdown,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import { DataAccessModule, POSTGRES_POOL } from './data-access.module';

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
