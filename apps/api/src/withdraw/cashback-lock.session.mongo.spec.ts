import mongoose, {
  type ClientSession,
  type Connection,
  type Model,
  Types,
} from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import {
  lockConfirmedCashback,
  lockConfirmedCashbackAndLog,
} from './cashback-lock';
import { Conversion, ConversionSchema } from './schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from './schemas/feeRate.schema';

/**
 * #6358 Part 2 A2 on a REAL replica set: the cashback lock can run in a
 * caller's session, so a later step (A3) can lock inside the lifecycle
 * transaction. With a session, the lock reads the order as the transaction
 * sees it, commits or aborts with it, and a database error escapes
 * `lockConfirmedCashbackAndLog` (inside a transaction it cannot be skipped),
 * while `raced`, `payout_zero` and `no_terms` still return quietly. Without a
 * session nothing changes: the error is warned and swallowed, as today.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback replica set URI:
 * `npm run test:mongo -w gogocash-api -- src/withdraw/cashback-lock.session.mongo.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** Untyped on purpose: tsc stays fast and the cases assert plain values. */
type AnyModel = Model<any>;
type Doc = Record<string, unknown>;
type Deps = Parameters<typeof lockConfirmedCashback>[0];
type Seen = { op: string; inTransaction: boolean };

const ROW_ID = new Types.ObjectId('64b000000000000000063582');
const CONVERSION_ID = 635802;
const NOTICE = { conversion_id: CONVERSION_ID };
const NOW = new Date('2026-11-15T03:00:00.000Z');
const ON = { CASHBACK_LOCK_ENABLED: '1' };
const WATCHED = new Set([
  'find',
  'insert',
  'update',
  'delete',
  'findAndModify',
  'aggregate',
]);

class Abort extends Error {}

/** A Pending order with saved terms: 40 payout, 30% fee, no cap (28 cashback). */
function order(over: Doc = {}): Doc {
  return {
    _id: ROW_ID,
    conversion_id: CONVERSION_ID,
    source: 'involve',
    conversion_status: 'pending',
    currency: 'THB',
    payout: 40,
    terms_fee_percent: 30,
    datetime_conversion: new Date('2026-10-25T00:00:00.000Z'),
    ...over,
  };
}

function lsidHex(lsid: unknown): string {
  const id = (lsid as { id?: { toString(encoding: 'hex'): string } } | null)
    ?.id;
  return id ? id.toString('hex') : '';
}

describeLocalMongo(
  'the cashback lock in a session (real replica set, #6358 Part 2 A2)',
  () => {
    jest.setTimeout(60_000);
    const database = `cashback_lock_session_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let conversions: AnyModel;
    let fees: AnyModel;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      const hello = await connection.db.admin().command({ hello: 1 });
      if (connection.db.databaseName !== database || !hello.setName) {
        throw new Error('This suite needs a loopback replica set.');
      }
      conversions = connection.model(
        Conversion.name,
        ConversionSchema,
      ) as AnyModel;
      fees = connection.model(FeeRate.name, FeeRateSchema) as AnyModel;
      await Promise.allSettled(
        Object.values(connection.models).map((model) => model.init()),
      );
      for (const model of Object.values(connection.models)) {
        await model.createCollection();
      }
      await fees.collection.insertOne({ system: 20, max_cap: 100 });
    });

    afterAll(async () => {
      if (connection) {
        await connection.dropDatabase();
        await connection.close();
      }
    });

    beforeEach(async () => {
      await conversions.collection.deleteMany({});
    });

    function depsWith(
      session?: ClientSession,
      conversionModel: unknown = conversions,
    ): Deps {
      return {
        conversionModel,
        feeRateModel: fees,
        env: ON,
        now: () => NOW,
        ...(session ? { session } : {}),
      } as unknown as Deps;
    }

    async function inTransaction(
      work: (session: ClientSession) => Promise<void>,
    ): Promise<void> {
      const session = await connection.startSession();
      try {
        await session.withTransaction(() => work(session));
      } finally {
        await session.endSession();
      }
    }

    async function commandsOf(
      session: ClientSession,
      work: () => Promise<unknown>,
    ): Promise<Seen[]> {
      const seen: Seen[] = [];
      const listener = (event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => {
        if (!WATCHED.has(event.commandName)) return;
        seen.push({
          op: `${event.commandName} ${String(event.command[event.commandName])}`,
          inTransaction:
            event.command.autocommit === false &&
            lsidHex(event.command.lsid) === lsidHex(session.id),
        });
      };
      const client = connection.getClient();
      client.on('commandStarted', listener);
      try {
        await work();
      } finally {
        client.off('commandStarted', listener);
      }
      return seen;
    }

    /** The stored order, raw. */
    const stored = () => conversions.collection.findOne({ _id: ROW_ID });

    /** Every write that sets `locked_cashback` fails on the server (code 121). */
    async function refuseLocks<T>(work: () => Promise<T>): Promise<T> {
      await connection.db.command({
        collMod: conversions.collection.collectionName,
        validator: { locked_cashback: { $exists: false } },
        validationLevel: 'strict',
        validationAction: 'error',
      });
      try {
        return await work();
      } finally {
        await connection.db.command({
          collMod: conversions.collection.collectionName,
          validator: {},
        });
      }
    }

    const silentLogger = () => ({ log: jest.fn(), warn: jest.fn() });

    it('given the order became Confirmed earlier in the same transaction > then the lock reads it in the session and locks it with the transaction', async () => {
      await conversions.collection.insertOne(order());
      let outcome: unknown;

      await inTransaction(async (session) => {
        await conversions.updateOne(
          { _id: ROW_ID },
          { $set: { conversion_status: 'approved' } },
          { session },
        );
        outcome = await lockConfirmedCashback(depsWith(session), NOTICE);
      });

      expect(outcome).toBe('locked');
      expect(await stored()).toMatchObject({
        conversion_status: 'approved',
        payout: 40,
        locked_cashback: 28,
        locked_payout: 40,
        locked_at: NOW,
      });
    });

    it('given that transaction aborts > then neither the status nor the lock is left', async () => {
      await conversions.collection.insertOne(order());

      await expect(
        inTransaction(async (session) => {
          await conversions.updateOne(
            { _id: ROW_ID },
            { $set: { conversion_status: 'approved' } },
            { session },
          );
          expect(await lockConfirmedCashback(depsWith(session), NOTICE)).toBe(
            'locked',
          );
          throw new Abort('the lifecycle write failed after the lock');
        }),
      ).rejects.toThrow('the lifecycle write failed after the lock');

      const row = await stored();
      expect(row).toMatchObject({ conversion_status: 'pending', payout: 40 });
      expect(row).not.toHaveProperty('locked_cashback');
      expect(row).not.toHaveProperty('locked_payout');
      expect(row).not.toHaveProperty('locked_at');
    });

    it('the read, the fee limit read and the compare-and-set all run in the transaction', async () => {
      // A saved cap that is Off reads the live limit from the Fee Structure.
      await conversions.collection.insertOne(
        order({ conversion_status: 'approved', terms_max_cap: 0 }),
      );
      let seen: Seen[] = [];
      let outcome: unknown;

      await inTransaction(async (session) => {
        seen = await commandsOf(session, async () => {
          outcome = await lockConfirmedCashback(depsWith(session), NOTICE);
        });
      });

      expect(outcome).toBe('locked');
      expect([...new Set(seen.map((s) => s.op))].sort()).toEqual(
        [
          `find ${conversions.collection.collectionName}`,
          `find ${fees.collection.collectionName}`,
          `update ${conversions.collection.collectionName}`,
        ].sort(),
      );
      expect(seen.filter((s) => !s.inTransaction)).toEqual([]);
    });

    it('given a database error with a session > then it escapes lockConfirmedCashbackAndLog and the transaction commits nothing', async () => {
      await conversions.collection.insertOne(
        order({ conversion_status: 'approved' }),
      );
      const logger = silentLogger();

      await refuseLocks(() =>
        expect(
          inTransaction(async (session) => {
            await conversions.updateOne(
              { _id: ROW_ID },
              { $set: { affiliate_remarks: 'read in this transaction' } },
              { session },
            );
            await lockConfirmedCashbackAndLog(
              depsWith(session),
              NOTICE,
              'before_write',
              logger,
            );
          }),
        ).rejects.toMatchObject({ code: 121 }),
      );

      const row = await stored();
      expect(row).not.toHaveProperty('affiliate_remarks');
      expect(row).not.toHaveProperty('locked_cashback');
    });

    it('without a session the same database error is warned and swallowed, as today', async () => {
      await conversions.collection.insertOne(
        order({ conversion_status: 'approved' }),
      );
      const logger = silentLogger();

      await refuseLocks(() =>
        expect(
          lockConfirmedCashbackAndLog(
            depsWith(),
            NOTICE,
            'before_write',
            logger,
          ),
        ).resolves.toBeUndefined(),
      );

      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        `cashback_lock_failed conversion_id=${CONVERSION_ID} stage=before_write reason=MongoServerError`,
      );
      expect(await stored()).not.toHaveProperty('locked_cashback');
    });

    const withoutTerms = (row: Doc): Doc => {
      const copy = { ...row };
      delete copy.terms_fee_percent;
      return copy;
    };

    /** The read saw an older payout, so the compare-and-set matches nothing. */
    const staleRead = () => ({
      findOne: (filter: Doc, projection: Doc, options?: Doc) => ({
        lean: async () => ({
          ...(await conversions.findOne(filter, projection, options).lean()),
          payout: 39,
        }),
      }),
      updateOne: (filter: Doc, update: Doc, options?: Doc) =>
        conversions.updateOne(filter, update, options),
    });

    it.each([
      {
        outcome: 'raced',
        row: order({ conversion_status: 'approved' }),
        model: staleRead,
        logged: null,
        warned: `cashback_not_locked conversion_id=${CONVERSION_ID} stage=after_write reason=raced`,
      },
      {
        outcome: 'payout_zero',
        row: order({ conversion_status: 'approved', payout: 0 }),
        model: () => conversions,
        logged: `cashback_not_locked conversion_id=${CONVERSION_ID} stage=after_write reason=payout_zero`,
        warned: null,
      },
      {
        outcome: 'no_terms',
        row: withoutTerms(order({ conversion_status: 'approved' })),
        model: () => conversions,
        logged: null,
        warned: null,
      },
    ])(
      'with a session, $outcome still returns quietly and the transaction commits',
      async ({ row, model, logged, warned }) => {
        await conversions.collection.insertOne(row);
        const logger = silentLogger();

        await inTransaction(async (session) => {
          await conversions.updateOne(
            { _id: ROW_ID },
            { $set: { affiliate_remarks: 'read in this transaction' } },
            { session },
          );
          await expect(
            lockConfirmedCashbackAndLog(
              depsWith(session, model()),
              NOTICE,
              'after_write',
              logger,
            ),
          ).resolves.toBeUndefined();
        });

        expect(logger.log.mock.calls).toEqual(logged ? [[logged]] : []);
        expect(logger.warn.mock.calls).toEqual(warned ? [[warned]] : []);
        const after = await stored();
        expect(after).toMatchObject({
          affiliate_remarks: 'read in this transaction',
        });
        expect(after).not.toHaveProperty('locked_cashback');
      },
    );
  },
);
