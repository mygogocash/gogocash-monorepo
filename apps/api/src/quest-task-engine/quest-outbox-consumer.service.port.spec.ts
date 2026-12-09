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

/**
 * #6403 Part 3c-1, fix round 1: on main `startSession` ran after the claim and
 * outside the retry `try`, so a session that would not open left the lease to
 * expire and `drainOne` rejected. `run` opens the session as its first step,
 * so the drain tells that failure from a failure of the event itself.
 */
describe('QuestOutboxConsumerService when the transaction cannot open', () => {
  const leased = {
    _id: new Types.ObjectId('0000000000000000000000c2'),
    source_type: 'account_registration',
    source_event_id: 'account:user-2:created:v1',
    attempts: 1,
  };

  function build(options: { startSession?: Error; commit?: Error }) {
    const session = {
      withTransaction: jest.fn(async (operation: () => Promise<void>) => {
        await operation();
        if (options.commit) throw options.commit;
      }),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    const connection = {
      startSession: options.startSession
        ? jest.fn().mockRejectedValue(options.startSession)
        : jest.fn().mockResolvedValue(session),
    };
    const drain = {
      claimNext: jest.fn().mockResolvedValue(leased),
      findOwned: jest.fn().mockResolvedValue(leased),
      complete: jest.fn().mockResolvedValue(true),
      release: jest.fn().mockResolvedValue(undefined),
      findIngestion: jest.fn().mockResolvedValue(null),
      insertIngestionRetryableIfAbsent: jest.fn().mockResolvedValue('applied'),
      markIngestionRetryableById: jest.fn(),
      markIngestionRetryableByKey: jest.fn(),
      reverseAdDoubleIfAwardReversed: jest.fn(),
    };
    const progress = {
      prefetchOutboxFx: jest.fn().mockResolvedValue({}),
      applyOutboxInSession: jest.fn().mockResolvedValue({ effect_count: 0 }),
    };
    const consumer = new QuestOutboxConsumerService(
      new MongoTransactionAdapter(connection as never),
      drain as unknown as QuestOutboxDrainPort,
      progress as never,
      { enabled: true, assertReady: jest.fn() } as never,
      { capture: jest.fn() } as never,
    );
    return { consumer, drain, progress, connection };
  }

  it('rejects with the session error and writes no retry state', async () => {
    const refusal = new Error('the session pool is closed');
    const { consumer, drain, progress, connection } = build({
      startSession: refusal,
    });
    await expect(consumer.drainOne()).rejects.toBe(refusal);
    // The quote is still fetched before the session opens.
    expect(progress.prefetchOutboxFx).toHaveBeenCalledTimes(1);
    expect(connection.startSession).toHaveBeenCalledTimes(1);
    expect(drain.findOwned).not.toHaveBeenCalled();
    expect(progress.applyOutboxInSession).not.toHaveBeenCalled();
    expect(drain.complete).not.toHaveBeenCalled();
    expect(drain.release).not.toHaveBeenCalled();
    expect(drain.findIngestion).not.toHaveBeenCalled();
    expect(drain.insertIngestionRetryableIfAbsent).not.toHaveBeenCalled();
    expect(drain.markIngestionRetryableById).not.toHaveBeenCalled();
    expect(drain.markIngestionRetryableByKey).not.toHaveBeenCalled();
  });

  it('stops the drain loop instead of claiming more events', async () => {
    const refusal = new Error('the session pool is closed');
    const { consumer, drain } = build({ startSession: refusal });
    await expect(consumer.scheduledDrain()).rejects.toBe(refusal);
    expect(drain.claimNext).toHaveBeenCalledTimes(1);
  });

  it('still retries the event when the commit fails after the callback ran', async () => {
    const refusal = new Error('the commit was refused');
    const { consumer, drain } = build({ commit: refusal });
    await expect(consumer.drainOne()).resolves.toBe(true);
    expect(drain.complete).toHaveBeenCalledTimes(1);
    expect(drain.release).toHaveBeenCalledTimes(1);
    expect(drain.release.mock.calls[0]?.[3]).toBe(refusal.message);
    expect(drain.insertIngestionRetryableIfAbsent).toHaveBeenCalledWith(
      leased.source_type,
      leased.source_event_id,
      refusal.message,
    );
  });

  it('still retries the event when its prefetch fails before the session opens', async () => {
    const refusal = new Error('the quote service is down');
    const { consumer, drain, progress, connection } = build({});
    progress.prefetchOutboxFx.mockRejectedValueOnce(refusal);
    await expect(consumer.drainOne()).resolves.toBe(true);
    expect(connection.startSession).not.toHaveBeenCalled();
    expect(drain.release).toHaveBeenCalledTimes(1);
    expect(drain.release.mock.calls[0]?.[3]).toBe(refusal.message);
  });

  it('passes a non-Mongo TransactionToken straight to applyOutboxInSession without mongoSessionOf (#6403)', async () => {
    const pgToken = { kind: 'transaction-token' as const };
    const { drain, progress } = build({});
    const consumer = new QuestOutboxConsumerService(
      {
        run: async (fn: (tx: typeof pgToken) => Promise<unknown>) =>
          fn(pgToken),
      } as never,
      drain as unknown as QuestOutboxDrainPort,
      progress as never,
      { enabled: true, assertReady: jest.fn() } as never,
      { capture: jest.fn() } as never,
    );
    await expect(consumer.drainOne()).resolves.toBe(true);
    expect(progress.applyOutboxInSession).toHaveBeenCalledWith(
      leased,
      pgToken,
      {},
    );
    expect(drain.complete).toHaveBeenCalledWith(
      leased._id,
      expect.any(String),
      expect.any(Date),
      pgToken,
    );
  });
});
