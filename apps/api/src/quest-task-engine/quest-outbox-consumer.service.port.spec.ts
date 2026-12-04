import { mongo, Types } from 'mongoose';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  duplicateIn,
  MongoTransactionAdapter,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { QuestOutboxConsumerService } from './quest-outbox-consumer.service';
import type { QuestOutboxDrainPort } from './quest-outbox-drain.port';

/**
 * #6403 Part 3c-1: the drain's run gives the retry the error the drain's own
 * `withTransaction` gave it on main, so `last_error` and the ingestion row's
 * `error_code` keep their text. The award's own error is kept as it was
 * thrown; any other duplicate key reaches the retry as the store's error.
 */
describe('QuestOutboxConsumerService duplicate keys in the drain run', () => {
  const leased = {
    _id: new Types.ObjectId('0000000000000000000000c1'),
    source_type: 'account_registration',
    source_event_id: 'account:user-1:created:v1',
    attempts: 1,
  };

  function storeDuplicate() {
    return new mongo.MongoServerError({
      message: 'E11000 duplicate key error collection: points',
      code: 11000,
    });
  }

  function service(options: {
    apply?: (tx: TransactionToken) => Promise<never>;
    complete?: (tx: TransactionToken) => Promise<boolean>;
  }) {
    const session = {
      withTransaction: jest.fn(async (operation: () => Promise<void>) =>
        operation(),
      ),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    const connection = { startSession: jest.fn().mockResolvedValue(session) };
    let current: TransactionToken | undefined;
    const drain = {
      claimNext: jest.fn().mockResolvedValue(leased),
      findOwned: jest.fn(async (_id, _token, tx: TransactionToken) => {
        current = tx;
        return leased;
      }),
      complete: jest.fn(async (_id, _token, _at, tx: TransactionToken) =>
        options.complete ? options.complete(tx) : true,
      ),
      release: jest.fn().mockResolvedValue(undefined),
      findIngestion: jest.fn().mockResolvedValue(null),
      insertIngestionRetryableIfAbsent: jest.fn().mockResolvedValue('applied'),
      markIngestionRetryableById: jest.fn(),
      markIngestionRetryableByKey: jest.fn(),
      reverseAdDoubleIfAwardReversed: jest.fn(),
    };
    const progress = {
      prefetchOutboxFx: jest.fn().mockResolvedValue({}),
      applyOutboxInSession: jest.fn(async () =>
        options.apply ? options.apply(current!) : { effect_count: 0 },
      ),
    };
    const consumer = new QuestOutboxConsumerService(
      new MongoTransactionAdapter(connection as never),
      drain as unknown as QuestOutboxDrainPort,
      progress as never,
      { enabled: true, assertReady: jest.fn() } as never,
      { capture: jest.fn() } as never,
    );
    return { consumer, drain };
  }

  function lastErrors(drain: ReturnType<typeof service>['drain']) {
    return {
      last_error: drain.release.mock.calls[0]?.[3],
      error_code: drain.insertIngestionRetryableIfAbsent.mock.calls[0]?.[2],
    };
  }

  it('records the store’s text for a raw duplicate the award threw', async () => {
    const raw = storeDuplicate();
    const { consumer, drain } = service({
      apply: async () => {
        throw raw;
      },
    });
    await expect(consumer.drainOne()).resolves.toBe(true);
    expect(drain.complete).not.toHaveBeenCalled();
    expect(lastErrors(drain)).toStrictEqual({
      last_error: raw.message,
      error_code: raw.message,
    });
  });

  it('records the store’s text for a duplicate on the completion', async () => {
    const raw = storeDuplicate();
    const { consumer, drain } = service({
      complete: async (tx) => {
        throw duplicateIn(tx, raw);
      },
    });
    await expect(consumer.drainOne()).resolves.toBe(true);
    expect(drain.complete).toHaveBeenCalledTimes(1);
    expect(lastErrors(drain)).toStrictEqual({
      last_error: raw.message,
      error_code: raw.message,
    });
  });

  it('keeps a DuplicateKeyError the award threw itself', async () => {
    const own = new DuplicateKeyError(undefined, { cause: storeDuplicate() });
    const { consumer, drain } = service({
      apply: async () => {
        throw own;
      },
    });
    await expect(consumer.drainOne()).resolves.toBe(true);
    expect(lastErrors(drain)).toStrictEqual({
      last_error: own.message,
      error_code: own.message,
    });
  });
});
