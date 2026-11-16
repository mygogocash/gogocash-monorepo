import mongoose, { type ClientSession, type Connection } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { DuplicateKeyError } from './duplicate-key.error';
import { describeTransactionContract } from './transaction.contract';
import {
  MongoTransactionAdapter,
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
  mongoTokenFor,
} from './transaction.mongo.adapter';
import type { TransactionToken } from './transaction.port';

/**
 * #6395 Part 1: the transaction port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('MongoTransactionAdapter on a real MongoDB (#6395)', () => {
  jest.setTimeout(60_000);
  const database = `data_access_tx_${process.pid}_${Date.now()}`;
  let connection: Connection;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database))
      .asPromise();
    // A collection must exist before a transaction writes to it on older servers.
    await connection.createCollection('tx_contract_rows');
    // The contract's table has a unique key (#6557): the server's own fence.
    await connection
      .collection('tx_contract_rows')
      .createIndex({ key: 1 }, { unique: true, name: 'uniq_key' });
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const rows = () => connection.collection('tx_contract_rows');

  // The driver copy Mongoose uses: withTransaction checks the class.
  const serverError = (message: string, code: number, transient: boolean) => {
    const error = new mongoose.mongo.MongoServerError({ message, code });
    if (transient) error.addErrorLabel('TransientTransactionError');
    return error;
  };

  // Every session the adapter opens is wrapped: failNextCommit() makes its
  // next commit fail once with a transient error, as a write conflict at
  // commit would, and ended counts endSession calls.
  let commitFailures = 0;
  let ended = 0;
  beforeEach(() => {
    commitFailures = 0;
    ended = 0;
    const realStart = Object.getPrototypeOf(connection).startSession.bind(
      connection,
    ) as (...args: never[]) => Promise<ClientSession>;
    jest.spyOn(connection, 'startSession').mockImplementation((async (
      ...args: never[]
    ) => {
      const session = await realStart(...args);
      const realCommit = session.commitTransaction.bind(session);
      session.commitTransaction = (async () => {
        if (commitFailures > 0) {
          commitFailures -= 1;
          // A failed commit leaves the transaction aborted, as the server does.
          await session.abortTransaction();
          // NoSuchTransaction, not 112: only the label may decide a retry.
          throw serverError('planned commit conflict', 251, true);
        }
        return realCommit();
      }) as typeof session.commitTransaction;
      const realEnd = session.endSession.bind(session);
      session.endSession = (async () => {
        ended += 1;
        return realEnd();
      }) as typeof session.endSession;
      return session;
    }) as never);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  // An adapter method's insert (#6557): a duplicate ends the run.
  const insertGuarded = async (tx: TransactionToken, key: string) => {
    try {
      await rows().insertOne({ key }, { session: mongoSessionOf(tx) });
    } catch (error) {
      if (isMongoDuplicateKey(error)) throw duplicateIn(tx, error);
      throw error;
    }
  };

  describeTransactionContract('MongoDB', () => ({
    port: () => new MongoTransactionAdapter(connection),
    insert: async (tx: TransactionToken, key: string) => {
      await rows().insertOne(
        { key, value: 0 },
        { session: mongoSessionOf(tx) },
      );
    },
    insertGuarded,
    insertIfAbsent: async (tx: TransactionToken, key: string) => {
      // An upsert whose filter is exactly the unique key, with $setOnInsert:
      // an existing key matches and raises nothing.
      const result = await rows().updateOne(
        { key },
        { $setOnInsert: { key } },
        { upsert: true, session: mongoSessionOf(tx) },
      );
      return result.upsertedCount === 1 ? 'inserted' : 'exists';
    },
    readForUpdate: async (tx: TransactionToken, key: string) => {
      const doc = await rows().findOne(
        { key },
        { session: mongoSessionOf(tx) },
      );
      if (!doc) throw new Error(`missing tx contract row for ${key}`);
      return (doc as { value?: number }).value ?? 0;
    },
    writeValue: async (tx: TransactionToken, key: string, value: number) => {
      await rows().updateOne(
        { key },
        { $set: { value } },
        { session: mongoSessionOf(tx) },
      );
    },
    committed: (key: string) => rows().countDocuments({ key }),
    committedValue: async (key: string) => {
      const doc = await rows().findOne({ key });
      return doc ? ((doc as { value?: number }).value ?? null) : null;
    },
    transientError: () => serverError('planned write conflict', 112, true),
    nonTransientError: () =>
      serverError('planned validation failure', 121, false),
    failNextCommit: () => {
      commitFailures = 1;
    },
  }));

  it('still retries a real write conflict on a unique key, and the loser then meets the duplicate (#6557)', async () => {
    const port = new MongoTransactionAdapter(connection);
    let aWrote!: () => void;
    const aHasWritten = new Promise<void>((resolve) => (aWrote = resolve));
    let bTried!: () => void;
    const bHasTried = new Promise<void>((resolve) => (bTried = resolve));
    // A inserts the key and holds its transaction open until B has tried.
    const a = port.run(async (tx) => {
      await insertGuarded(tx, 'conflict-race');
      aWrote();
      await bHasTried;
      return 'a';
    });
    let bRuns = 0;
    let firstBError: unknown;
    const b = port.run(async (tx) => {
      bRuns += 1;
      if (bRuns === 1) {
        await aHasWritten;
        try {
          // A holds the key uncommitted: a WriteConflict, labelled transient.
          await insertGuarded(tx, 'conflict-race');
        } catch (error) {
          firstBError = error;
          throw error;
        } finally {
          bTried();
        }
        return 'b';
      }
      await a;
      // A has committed: now the duplicate.
      await insertGuarded(tx, 'conflict-race');
      return 'b';
    });
    expect(await a).toBe('a');
    await expect(b).rejects.toThrow(DuplicateKeyError);
    expect(firstBError).toBeInstanceOf(mongoose.mongo.MongoServerError);
    expect((firstBError as { code?: number }).code).toBe(112);
    expect(
      (
        firstBError as InstanceType<typeof mongoose.mongo.MongoServerError>
      ).hasErrorLabel('TransientTransactionError'),
    ).toBe(true);
    expect(bRuns).toBe(2);
    expect(await rows().countDocuments({ key: 'conflict-race' })).toBe(1);
  });

  // #6557 Q2 review L1 (the reviewer's PROBE1 answered { runs: 2 }): fn
  // swallows the duplicate, then writes through a session it took before
  // it. The server has aborted the transaction, so that write fails with
  // 251 NoSuchTransaction, labelled transient, and the driver would run fn
  // again.
  it('runs fn once when it swallows a duplicate and then writes through a session it took earlier (#6557 review)', async () => {
    const port = new MongoTransactionAdapter(connection);
    await port.run((tx) => insertGuarded(tx, 'dup-earlier-session'));
    let runs = 0;
    let after: unknown;
    const started = Date.now();
    const outcome = port.run(async (tx) => {
      runs += 1;
      if (runs > 1)
        throw new Error('the function ran again after a duplicate key');
      const session = mongoSessionOf(tx);
      await insertGuarded(tx, 'dup-earlier-session').catch(() => undefined);
      try {
        await rows().insertOne({ key: 'dup-earlier-after' }, { session });
      } catch (error) {
        after = error;
        throw error;
      }
    });
    await expect(outcome).rejects.toThrow(DuplicateKeyError);
    expect(runs).toBe(1);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect((after as { code?: number }).code).toBe(251);
    expect(
      (
        after as InstanceType<typeof mongoose.mongo.MongoServerError>
      ).hasErrorLabel('TransientTransactionError'),
    ).toBe(true);
    expect(await rows().countDocuments({ key: 'dup-earlier-after' })).toBe(0);
  });

  it('reads the duplicates MongoDB and Mongoose actually raise, and nothing else (#6557)', async () => {
    const Row = connection.model(
      'TxContractRow',
      new mongoose.Schema({ key: String }, { autoIndex: false }),
      'tx_contract_rows',
    );
    await rows().insertOne({ key: 'shape' });
    const errorOf = (work: () => Promise<unknown>) =>
      work().then(
        () => undefined,
        (error: unknown) => error,
      );
    const duplicates = {
      'driver insertOne': await errorOf(() =>
        rows().insertOne({ key: 'shape' }),
      ),
      'mongoose create([doc])': await errorOf(() =>
        Row.create([{ key: 'shape' }]),
      ),
      'mongoose insertMany, unordered': await errorOf(() =>
        Row.insertMany([{ key: 'shape-new' }, { key: 'shape' }], {
          ordered: false,
        }),
      ),
      'driver bulkWrite': await errorOf(() =>
        rows().bulkWrite([{ insertOne: { document: { key: 'shape' } } }]),
      ),
      'updateOne onto a key that exists': await errorOf(async () => {
        await rows().insertOne({ key: 'shape-other' });
        await rows().updateOne(
          { key: 'shape-other' },
          { $set: { key: 'shape' } },
        );
      }),
    };
    for (const [shape, error] of Object.entries(duplicates)) {
      expect([shape, isMongoDuplicateKey(error)]).toEqual([shape, true]);
    }
    const others = {
      'a write conflict': serverError('planned write conflict', 112, true),
      'a failed validation': serverError('planned validation', 121, false),
      'DuplicateKeyError itself': new DuplicateKeyError(),
    };
    for (const [shape, error] of Object.entries(others)) {
      expect([shape, isMongoDuplicateKey(error)]).toEqual([shape, false]);
    }
  });

  it('refuses a token that did not come from this adapter, even one that carries a session', async () => {
    expect(() => mongoSessionOf({ kind: 'transaction-token' })).toThrow(
      'not a MongoDB transaction token',
    );
    const session = await connection.startSession();
    try {
      const lookalike = {
        kind: 'transaction-token',
        session,
      } as TransactionToken;
      expect(() => mongoSessionOf(lookalike)).toThrow(
        'not a MongoDB transaction token',
      );
    } finally {
      await session.endSession();
    }
  });

  describe('mongoTokenFor joins the caller transaction (#6402)', () => {
    async function end(session: ClientSession) {
      if (session.inTransaction()) await session.abortTransaction();
      await session.endSession();
    }

    it('commits a write with the caller and aborts one with the caller', async () => {
      const session = await connection.startSession();
      try {
        session.startTransaction();
        const committed = mongoTokenFor(session);
        await rows().insertOne(
          { key: 'bridge-commit' },
          { session: mongoSessionOf(committed) },
        );
        await session.commitTransaction();
        expect(await rows().countDocuments({ key: 'bridge-commit' })).toBe(1);
        expect(() => mongoSessionOf(committed)).toThrow(TypeError);
        expect(() => mongoSessionOf(committed)).toThrow(
          'not a MongoDB transaction token',
        );

        session.startTransaction();
        const aborted = mongoTokenFor(session);
        await rows().insertOne(
          { key: 'bridge-abort' },
          { session: mongoSessionOf(aborted) },
        );
        await session.abortTransaction();
        expect(await rows().countDocuments({ key: 'bridge-abort' })).toBe(0);
        expect(await rows().countDocuments({ key: 'bridge-commit' })).toBe(1);
        expect(() => mongoSessionOf(aborted)).toThrow(
          'not a MongoDB transaction token',
        );
        expect(() => mongoSessionOf(committed)).toThrow(
          'not a MongoDB transaction token',
        );
      } finally {
        await end(session);
      }
    });

    it('does not let a token from the previous transaction write the next one', async () => {
      const session = await connection.startSession();
      try {
        session.startTransaction();
        const first = mongoTokenFor(session);
        await session.abortTransaction();
        session.startTransaction();
        const second = mongoTokenFor(session);
        expect(() => mongoSessionOf(first)).toThrow(
          'not a MongoDB transaction token',
        );
        await rows().insertOne(
          { key: 'bridge-second' },
          { session: mongoSessionOf(second) },
        );
        await session.commitTransaction();
        expect(await rows().countDocuments({ key: 'bridge-second' })).toBe(1);
        expect(() => mongoSessionOf(second)).toThrow(
          'not a MongoDB transaction token',
        );
      } finally {
        await end(session);
      }
    });

    it('a duplicate through the token leaves the committed row and poisons the token', async () => {
      await rows().insertOne({ key: 'bridge-dup' });
      const session = await connection.startSession();
      try {
        session.startTransaction();
        const tx = mongoTokenFor(session);
        const error = await rows()
          .insertOne({ key: 'bridge-dup' }, { session: mongoSessionOf(tx) })
          .then(
            () => undefined,
            (caught: unknown) => caught,
          );
        expect(isMongoDuplicateKey(error)).toBe(true);
        const poisoned = duplicateIn(tx, error);
        expect(() => mongoSessionOf(tx)).toThrow(poisoned);
        if (session.inTransaction()) await session.abortTransaction();
        expect(await rows().countDocuments({ key: 'bridge-dup' })).toBe(1);
        expect(() => mongoSessionOf(tx)).toThrow(poisoned);
      } finally {
        await end(session);
      }
    });
  });

  it('ends the session after a commit and after a throw', async () => {
    const port = new MongoTransactionAdapter(connection);
    await port.run(async (tx) => {
      await rows().insertOne(
        { key: 'ends-after-commit' },
        { session: mongoSessionOf(tx) },
      );
    });
    expect(ended).toBe(1);
    await expect(
      port.run(async () => {
        throw new Error('planned');
      }),
    ).rejects.toThrow('planned');
    expect(ended).toBe(2);
  });
});
