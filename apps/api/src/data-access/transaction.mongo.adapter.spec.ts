import mongoose, { type ClientSession, type Connection } from 'mongoose';

import { DuplicateKeyError } from './duplicate-key.error';
import {
  MongoTransactionAdapter,
  duplicateIn,
  hasOpenMongoTransaction,
  isMongoDuplicateKey,
  isMongoTransactionToken,
  mongoSessionOf,
  mongoTokenFor,
} from './transaction.mongo.adapter';
import type { TransactionToken } from './transaction.port';

/**
 * #6395 Part 4 review: the token keeps its session to itself, so
 * `mongoSessionOf` is the only way to reach it (and the model-injection lint
 * can watch that one name). The real-MongoDB contract is in
 * `transaction.contract.mongo.spec.ts`.
 */
describe('MongoTransactionAdapter token', () => {
  function adapterWithSession() {
    const session = {
      withTransaction: jest.fn(async (work: () => Promise<unknown>) => work()),
      endSession: jest.fn(async () => undefined),
    } as unknown as ClientSession;
    const connection = {
      startSession: jest.fn(async () => session),
    } as unknown as Connection;
    return { adapter: new MongoTransactionAdapter(connection), session };
  }

  it('exposes no session: no property, key, symbol or serialised field holds it', async () => {
    const { adapter, session } = adapterWithSession();
    await adapter.run(async (tx) => {
      expect(Reflect.ownKeys(tx)).toEqual(['kind']);
      expect(
        (tx as unknown as Record<string, unknown>).session,
      ).toBeUndefined();
      expect(Object.values(tx)).not.toContain(session);
      expect(JSON.parse(JSON.stringify(tx))).toEqual({
        kind: 'transaction-token',
      });
    });
  });

  it('refuses the token of an attempt the driver retried, inside the next attempt and after the run', async () => {
    const session = {
      // A transient error on the first attempt: the driver runs the work again.
      withTransaction: jest.fn(async (work: () => Promise<unknown>) => {
        await work().catch(() => undefined);
        return work();
      }),
      endSession: jest.fn(async () => undefined),
    } as unknown as ClientSession;
    const adapter = new MongoTransactionAdapter({
      startSession: jest.fn(async () => session),
    } as unknown as Connection);
    const tokens: TransactionToken[] = [];
    let secondAttempt: { first: unknown; own: unknown } | undefined;
    await adapter.run(async (tx) => {
      tokens.push(tx);
      if (tokens.length === 1) throw new Error('planned transient failure');
      secondAttempt = {
        first: (() => {
          try {
            return mongoSessionOf(tokens[0]);
          } catch (error) {
            return (error as Error).message;
          }
        })(),
        own: mongoSessionOf(tx),
      };
    });
    expect(secondAttempt).toEqual({
      first: 'not a MongoDB transaction token',
      own: session,
    });
    expect(() => mongoSessionOf(tokens[1])).toThrow(
      'not a MongoDB transaction token',
    );
  });

  it('gives the transaction’s own session through mongoSessionOf, and only for its own tokens', async () => {
    const { adapter, session } = adapterWithSession();
    let seen: TransactionToken | undefined;
    await adapter.run(async (tx) => {
      seen = tx;
      expect(mongoSessionOf(tx)).toBe(session);
    });
    // #6395 Part 4 review 2: a token kept after its run is refused.
    expect(() => mongoSessionOf(seen!)).toThrow(
      'not a MongoDB transaction token',
    );
    expect(() => mongoSessionOf({ kind: 'transaction-token' })).toThrow(
      'not a MongoDB transaction token',
    );
    const lookalike = Object.assign(
      Object.create(Object.getPrototypeOf(seen)),
      {
        kind: 'transaction-token',
        session,
      },
    ) as TransactionToken;
    expect(() => mongoSessionOf(lookalike)).toThrow(
      'not a MongoDB transaction token',
    );
  });
});

/**
 * #6557 Q2: a duplicate key ends a run at once. The real-MongoDB contract is
 * in `transaction.contract.mongo.spec.ts`; these pin the same rules where CI
 * runs them, with a session that runs the work once and reports its throw.
 */
describe('MongoTransactionAdapter and a duplicate key (#6557)', () => {
  const duplicate = () =>
    Object.assign(new Error('E11000 duplicate key error'), { code: 11000 });

  function adapterWithSession(
    withTransaction: (work: () => Promise<unknown>) => Promise<unknown> = (
      work,
    ) => work(),
  ) {
    const session = {
      withTransaction: jest.fn(withTransaction),
      endSession: jest.fn(async () => undefined),
    } as unknown as ClientSession;
    const connection = {
      startSession: jest.fn(async () => session),
    } as unknown as Connection;
    return { adapter: new MongoTransactionAdapter(connection), session };
  }

  it('reads 11000 and 11001, at the top or in writeErrors (the driver’s and Mongoose’s shapes), and nothing else', () => {
    const yes = [
      { code: 11000 },
      { code: 11001 },
      duplicate(),
      // The driver's MongoBulkWriteError: its WriteError has a code getter.
      { code: 65, writeErrors: [{ code: 121 }, { code: 11000 }] },
      // Mongoose's insertMany: plain { err, index } entries.
      {
        code: 65,
        writeErrors: [{ err: { code: 121 } }, { err: { code: 11001 } }],
      },
      // One write error, not in an array.
      { writeErrors: { code: 11000 } },
    ];
    const no = [
      undefined,
      null,
      'E11000 duplicate key error',
      11000,
      new Error('E11000 duplicate key error'),
      { code: '11000' },
      { code: 112, errorLabels: ['TransientTransactionError'] },
      { code: 251 },
      { writeErrors: [{ code: 121 }] },
      { writeErrors: [{ err: { code: 112 } }] },
      { cause: { code: 11000 } },
      new DuplicateKeyError(),
    ];
    expect(yes.map(isMongoDuplicateKey)).toEqual(yes.map(() => true));
    expect(no.map(isMongoDuplicateKey)).toEqual(no.map(() => false));
  });

  it('is a plain Error with a fixed message, its cause kept, and no store code', () => {
    const cause = duplicate();
    const error = new DuplicateKeyError(undefined, { cause });
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('DuplicateKeyError');
    expect(error.message).toBe(
      'A unique key refused the write, so the transaction is over.',
    );
    expect(error.cause).toBe(cause);
    // As a native cause: kept, but not serialised with the error.
    expect(Object.keys(error)).not.toContain('cause');
    expect(JSON.stringify(error)).not.toContain('E11000');
    expect('cause' in new DuplicateKeyError()).toBe(false);
    expect(error).not.toHaveProperty('code');
    expect(String(error)).not.toContain('11000');
  });

  it('poisons the token: duplicateIn answers DuplicateKeyError, and any later use of the token throws it at once', async () => {
    const { adapter } = adapterWithSession();
    const cause = duplicate();
    let thrown: DuplicateKeyError | undefined;
    let later: unknown;
    const rejected = await adapter
      .run(async (tx) => {
        thrown = duplicateIn(tx, cause);
        try {
          mongoSessionOf(tx);
        } catch (error) {
          later = error;
        }
        throw thrown;
      })
      .catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(DuplicateKeyError);
    expect(rejected).toBe(thrown);
    expect(thrown!.cause).toBe(cause);
    expect(later).toBe(thrown);
  });

  it('keeps the first duplicate when a token meets a second one', async () => {
    const { adapter } = adapterWithSession();
    let first: DuplicateKeyError | undefined;
    let second: DuplicateKeyError | undefined;
    await adapter
      .run(async (tx) => {
        first = duplicateIn(tx, duplicate());
        second = duplicateIn(tx, duplicate());
      })
      .catch(() => undefined);
    expect(first).toBeInstanceOf(DuplicateKeyError);
    expect(second).toBe(first);
  });

  it('rejects with the duplicate when fn swallowed it and returned, so it never commits', async () => {
    let committed = false;
    const { adapter } = adapterWithSession(async (work) => {
      await work();
      committed = true;
    });
    let thrown: DuplicateKeyError | undefined;
    const rejected = await adapter
      .run(async (tx) => {
        thrown = duplicateIn(tx, duplicate());
        return 'swallowed';
      })
      .catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(DuplicateKeyError);
    expect(rejected).toBe(thrown);
    expect(committed).toBe(false);
  });

  // #6557 Q2 review L1: fn swallowed the duplicate, then a write through a
  // session it took earlier failed as transient. The driver retries a
  // transient error, so without this rule fn ran again.
  // Retries the work on a MongoError labelled transient, as withTransaction
  // does (and only on one: any other error is rethrown).
  const retryingSession = () =>
    adapterWithSession(async (work) => {
      for (;;) {
        try {
          return await work();
        } catch (error) {
          if (
            error instanceof mongoose.mongo.MongoError &&
            error.hasErrorLabel('TransientTransactionError')
          ) {
            continue;
          }
          throw error;
        }
      }
    });
  const storeError = (code: number, transient: boolean) => {
    const error = new mongoose.mongo.MongoServerError({
      message: `planned store error ${code}`,
      code,
    });
    if (transient) error.addErrorLabel('TransientTransactionError');
    return error;
  };

  it('rejects with the duplicate when a store error follows it, even a transient one, so fn never runs again', async () => {
    const { adapter } = retryingSession();
    // 251 is what a write through a session fn took earlier answers on the
    // aborted transaction; 121 a store error the driver would not retry.
    for (const after of [
      () => storeError(251, true),
      () => storeError(121, false),
    ]) {
      let runs = 0;
      let thrown: DuplicateKeyError | undefined;
      const rejected = await adapter
        .run(async (tx) => {
          runs += 1;
          if (runs > 1) throw new Error('the function ran again');
          thrown = duplicateIn(tx, duplicate());
          throw after();
        })
        .catch((error: unknown) => error);
      expect(thrown).toBeInstanceOf(DuplicateKeyError);
      expect(rejected).toBe(thrown);
      expect(runs).toBe(1);
    }
  });

  // #6569 review L-a: fn's own error after a duplicate (a bug, a refused
  // input) is the more important failure; the caller must see and log it,
  // not turn it into its "duplicate" answer.
  it('lets fn’s own error after a duplicate reach the caller unchanged, after one attempt', async () => {
    const { adapter } = retryingSession();
    for (const own of [
      new Error('fn’s own error'),
      new TypeError('cannot read properties of undefined'),
    ]) {
      let runs = 0;
      const rejected = await adapter
        .run(async (tx) => {
          runs += 1;
          if (runs > 1) throw new Error('the function ran again');
          duplicateIn(tx, duplicate());
          throw own;
        })
        .catch((error: unknown) => error);
      expect(rejected).toBe(own);
      expect(runs).toBe(1);
    }
  });

  it('turns a raw duplicate that leaves the transaction into DuplicateKeyError, with the raw error as its cause', async () => {
    const raw = duplicate();
    const { adapter, session } = adapterWithSession(async () => {
      throw raw;
    });
    const error = await adapter.run(async () => 'never').catch((e) => e);
    expect(error).toBeInstanceOf(DuplicateKeyError);
    expect((error as DuplicateKeyError).cause).toBe(raw);
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('leaves every other error unchanged', async () => {
    for (const other of [
      Object.assign(new Error('write conflict'), { code: 112 }),
      new Error('planned'),
      new DuplicateKeyError(),
    ]) {
      const { adapter } = adapterWithSession(async () => {
        throw other;
      });
      await expect(adapter.run(async () => 'never')).rejects.toBe(other);
    }
  });

  it('refuses a poisoned token after its run like any other spent token, and starts the next run clean', async () => {
    const { adapter } = adapterWithSession();
    let spent: TransactionToken | undefined;
    await adapter
      .run(async (tx) => {
        spent = tx;
        throw duplicateIn(tx, duplicate());
      })
      .catch(() => undefined);
    expect(() => mongoSessionOf(spent!)).toThrow(
      'not a MongoDB transaction token',
    );
    await expect(
      adapter.run(async (tx) => {
        mongoSessionOf(tx);
        return 'next';
      }),
    ).resolves.toBe('next');
  });
});

/**
 * #6402: a caller that already opened a MongoDB transaction bridges that
 * session to a token. The real commit and abort are in
 * `transaction.contract.mongo.spec.ts`.
 */
describe('mongoTokenFor (#6402)', () => {
  function openCallerSession() {
    let attempt: { isActive: boolean } = { isActive: true };
    const session = {
      get transaction() {
        return attempt;
      },
    };
    return {
      session: session as unknown as ClientSession,
      stop() {
        attempt.isActive = false;
      },
      next() {
        attempt = { isActive: true };
      },
    };
  }

  it('returns the caller session while its transaction is open, and the token carries no session', () => {
    const opened = openCallerSession();
    const tx = mongoTokenFor(opened.session);
    expect(Reflect.ownKeys(tx)).toEqual(['kind']);
    expect(JSON.parse(JSON.stringify(tx))).toEqual({
      kind: 'transaction-token',
    });
    expect(Object.values(tx)).not.toContain(opened.session);
    expect(mongoSessionOf(tx)).toBe(opened.session);
    const again = mongoTokenFor(opened.session);
    expect(again).not.toBe(tx);
    expect(mongoSessionOf(again)).toBe(opened.session);
  });

  it('refuses the token once that transaction ends, and a later one does not revive it', () => {
    const opened = openCallerSession();
    const first = mongoTokenFor(opened.session);
    opened.stop();
    expect(() => mongoSessionOf(first)).toThrow(TypeError);
    expect(() => mongoSessionOf(first)).toThrow(
      'not a MongoDB transaction token',
    );
    opened.next();
    const second = mongoTokenFor(opened.session);
    expect(() => mongoSessionOf(first)).toThrow(
      'not a MongoDB transaction token',
    );
    expect(mongoSessionOf(second)).toBe(opened.session);
  });

  it('refuses a session that is not in a transaction, including one with no transaction attempt', () => {
    const opened = openCallerSession();
    opened.stop();
    expect(() => mongoTokenFor(opened.session)).toThrow(TypeError);
    expect(() => mongoTokenFor(opened.session)).toThrow(
      'not a MongoDB transaction token',
    );
    const unmarked = { inTransaction: () => true } as ClientSession;
    expect(() => mongoTokenFor(unmarked)).toThrow(TypeError);
    expect(() => mongoTokenFor(unmarked)).toThrow(
      'not a MongoDB transaction token',
    );
  });

  it('tells an open transaction from an idle session before any token is asked for (#6402 Part 3)', () => {
    const opened = openCallerSession();
    expect(hasOpenMongoTransaction(opened.session)).toBe(true);
    opened.stop();
    expect(hasOpenMongoTransaction(opened.session)).toBe(false);
    opened.next();
    expect(hasOpenMongoTransaction(opened.session)).toBe(true);
    const unmarked = { inTransaction: () => true } as ClientSession;
    expect(hasOpenMongoTransaction(unmarked)).toBe(false);
  });

  it('poisons a bridged token, and the duplicate still wins after the transaction ends', () => {
    const opened = openCallerSession();
    const tx = mongoTokenFor(opened.session);
    const cause = Object.assign(new Error('E11000 duplicate key error'), {
      code: 11000,
    });
    const poisoned = duplicateIn(tx, cause);
    expect(() => mongoSessionOf(tx)).toThrow(poisoned);
    opened.stop();
    expect(() => mongoSessionOf(tx)).toThrow(poisoned);
    expect(poisoned).toBeInstanceOf(DuplicateKeyError);
    expect(poisoned.cause).toBe(cause);
  });

  it('identifies Mongo tokens via isMongoTransactionToken and preserves non-Mongo tokens in mongoTokenFor', () => {
    const opened = openCallerSession();
    const mongoTx = mongoTokenFor(opened.session);
    expect(isMongoTransactionToken(mongoTx)).toBe(true);

    const pgLikeToken: TransactionToken = { kind: 'transaction-token' };
    expect(isMongoTransactionToken(pgLikeToken)).toBe(false);
    expect(mongoTokenFor(pgLikeToken as unknown as ClientSession)).toBe(
      pgLikeToken,
    );
  });
});
