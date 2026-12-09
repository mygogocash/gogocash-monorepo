import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken, MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { restoreProcessEnv } from 'src/test-support/restore-process-env';

import { NOTIFICATION_SKIP_COUNT_PORT_PROVIDER } from './notification-skip-count.mongo.adapter';
import { NotificationSkipCountPort } from './notification-skip-count.port';
import { PostgresNotificationSkipCountAdapter } from './notification-skip-count.postgres.adapter';
import { NotificationSkipCounterModule } from './notification-skip-counter.module';
import { NotificationSkipCounterService } from './notification-skip-counter.service';
import { NotificationSkipCount } from './schemas/notification-skip-count.schema';

/**
 * #5813: the one place the skip counter is provided. `NotificationModule` and
 * `OpsAlertModule` import it, so both services share one instance (and one
 * index-readiness cache), and neither gains a model it does not need. The
 * counter is an `@Optional()` dependency of both services, so a missing
 * import would not crash bootstrap: it would silently count nothing. The
 * assertions here and in the two modules' specs are the only thing that
 * would say so.
 */
describe('NotificationSkipCounterModule wiring (#5813)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, NotificationSkipCounterModule) as unknown[]) ??
    [];

  it('provides the counter and exports it, so every importer gets the one instance', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toEqual([
      NOTIFICATION_SKIP_COUNT_PORT_PROVIDER,
      NotificationSkipCounterService,
    ]);
    expect(metadata(MODULE_METADATA.EXPORTS)).toEqual([
      NotificationSkipCounterService,
    ]);
  });

  it('registers its own model and no other: it cannot reach a member, a ledger or a preference', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS)
      .filter(
        (entry): entry is { module: unknown; providers?: unknown[] } =>
          !!entry &&
          typeof entry === 'object' &&
          (entry as { module?: unknown }).module === MongooseModule,
      )
      .flatMap((dynamic) => dynamic.providers ?? [])
      .map((provider) => (provider as { provide?: unknown }).provide);
    expect(tokens).toEqual([getModelToken(NotificationSkipCount.name)]);
    expect(metadata(MODULE_METADATA.IMPORTS)).toHaveLength(2);
    expect(metadata(MODULE_METADATA.IMPORTS)).toContain(DataAccessModule);
  });

  it('switches NotificationSkipCountPort to Postgres on DATA_STORE=postgres and fails closed without POSTGRES_POOL', async () => {
    const envSnapshot = { ...process.env };
    try {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgres://user:pass@localhost:5432/db?sslmode=require';
      const moduleRef = await Test.createTestingModule({
        imports: [NotificationSkipCounterModule],
      })
        .overrideProvider(getModelToken(NotificationSkipCount.name))
        .useValue(undefined)
        .overrideProvider(POSTGRES_POOL)
        .useValue({ query: jest.fn() })
        .compile();

      expect(moduleRef.get(NotificationSkipCountPort)).toBeInstanceOf(
        PostgresNotificationSkipCountAdapter,
      );

      await expect(
        Test.createTestingModule({
          imports: [NotificationSkipCounterModule],
        })
          .overrideProvider(getModelToken(NotificationSkipCount.name))
          .useValue(undefined)
          .overrideProvider(POSTGRES_POOL)
          .useValue(null)
          .compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      restoreProcessEnv(envSnapshot);
    }
  });

  it('resolves the counter with its model stubbed, and the counter writes through that model', async () => {
    const updateOne = jest.fn(() => ({
      exec: jest.fn().mockResolvedValue({}),
    }));
    const moduleRef = await Test.createTestingModule({
      imports: [NotificationSkipCounterModule],
    })
      .overrideProvider(getModelToken(NotificationSkipCount.name))
      .useValue({
        updateOne,
        collection: {
          indexes: jest.fn().mockResolvedValue([
            { name: '_id_', key: { _id: 1 } },
            {
              name: 'notification_skip_count_unique_v1',
              key: { day: 1, event_key: 1, channel: 1, reason: 1 },
              unique: true,
            },
          ]),
        },
      })
      .compile();

    const counter = moduleRef.get(NotificationSkipCounterService);
    expect(counter).toBeInstanceOf(NotificationSkipCounterService);
    counter.record({
      event_key: 'withdrawal.paid',
      channel: 'email',
      reason: 'opted_out',
    });
    await counter.idle();
    expect(updateOne).toHaveBeenCalledTimes(1);
  });
});
