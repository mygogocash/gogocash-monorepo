import mongoose, {
  type ClientSession,
  type Connection,
  type Model,
  Types,
} from 'mongoose';

import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { applyPartnerReversal, writeLineOnce } from './partner-reversal-line';
import { Conversion, ConversionSchema } from './schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from './schemas/feeRate.schema';

/**
 * #6358 Part 2 A2 on a REAL replica set: the take-back and restore line can
 * run in a caller's session, so a later step (A3) can write it inside the
 * lifecycle transaction. With a session, the line and its marker commit or
 * abort with the transaction, every read and write that decides them runs in
 * it, and a duplicate key raised inside it escapes (MongoDB may already have
 * aborted the transaction). Without a session nothing changes.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback replica set URI:
 * `npm run test:mongo -w gogocash-api -- src/withdraw/partner-reversal-line.session.mongo.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** Untyped on purpose: tsc stays fast and the cases assert plain values. */
type AnyModel = Model<any>;
type Doc = Record<string, unknown>;
type Deps = Parameters<typeof applyPartnerReversal>[0];
type Seen = { op: string; inTransaction: boolean };

const USER = 'aaaaaaaaaaaaaaaaaaaa6358';
const ROW_ID = new Types.ObjectId('64b000000000000000006358');
const CONVERSION_ID = 635801;
const NOW = new Date('2026-11-15T03:00:00.000Z');
const ON = { PARTNER_REVERSAL_LINE_ENABLED: '1' };
const TAKE_BACK_KEY = `partner-reversal:${String(ROW_ID)}:1:take_back`;
const REJECT = {
  adapter: 'authoritative_pull',
  authoritative: true,
  partnerWord: 'rejected',
};
const PULL_APPROVED = {
  adapter: 'authoritative_pull',
  authoritative: true,
  partnerWord: 'approved',
};
/** The reads and writes a call can make; `commitTransaction` is not one. */
const WATCHED = new Set([
  'find',
  'insert',
  'update',
  'delete',
  'findAndModify',
  'aggregate',
]);

class Abort extends Error {}

/** A Confirmed Involve purchase: approved, 170 payout, 20% fee, saved cap 50. */
function confirmedRow(over: Doc = {}): Doc {
  return {
    _id: ROW_ID,
    conversion_id: CONVERSION_ID,
    source: 'involve',
    offer_id: 10,
    offer_name: 'Lazada TH - CPS',
    user_id: new Types.ObjectId(USER),
    aff_sub1: `user_id:${USER}`,
    conversion_status: 'approved',
    currency: 'THB',
    payout: 170,
    terms_fee_percent: 20,
    terms_max_cap: 50,
    datetime_conversion: new Date('2026-10-20T00:00:00.000Z'),
    createdAt: new Date('2026-10-20T00:05:00.000Z'),
    ...over,
  };
}

function notice(over: Doc = {}): Doc {
  return {
    conversion_id: CONVERSION_ID,
    source: 'involve',
    conversion_status: 'rejected',
    rejection_reason_type: 'cancelled_or_returned',
    ...over,
  };
}

/** A valid take-back line under `key`, as `takeBack` writes one. */
function lineDoc(key: string): Doc {
  return {
    user_id: new Types.ObjectId(USER),
    type: 'debit',
    amount: 50,
    currency: 'THB',
    reason: 'Lazada notice: Order was cancelled or returned',
    partner_reversal: {
      kind: 'take_back',
      conversion_object_id: ROW_ID,
      conversion_id: String(CONVERSION_ID),
      source: 'involve',
      episode: 1,
      partner_status: 'rejected',
      reason_type: 'cancelled_or_returned',
      brand: 'Lazada',
    },
    admin_id: 'system:partner-reversal',
    admin_name: 'Partner notice (automatic)',
    idempotency_key: key,
    idempotency_effect_hash: 'a'.repeat(64),
  };
}

function lsidHex(lsid: unknown): string {
  const id = (lsid as { id?: { toString(encoding: 'hex'): string } } | null)
    ?.id;
  return id ? id.toString('hex') : '';
}

describeLocalMongo(
  'the take-back line in a session (real replica set, #6358 Part 2 A2)',
  () => {
    jest.setTimeout(60_000);
    const database = `partner_reversal_session_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let conversions: AnyModel;
    let lines: AnyModel;
    let fees: AnyModel;
    let offers: AnyModel;
    let users: AnyModel;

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
      lines = connection.model(
        WalletAdjustment.name,
        WalletAdjustmentSchema,
      ) as AnyModel;
      fees = connection.model(FeeRate.name, FeeRateSchema) as AnyModel;
      offers = connection.model(Offer.name, OfferSchema) as AnyModel;
      users = connection.model(User.name, UserSchema) as AnyModel;
      await Promise.allSettled(
        Object.values(connection.models).map((model) => model.init()),
      );
      for (const model of Object.values(connection.models)) {
        await model.createCollection();
      }
      // The unique `{ user_id, idempotency_key }` index a duplicate needs.
      await lines.createIndexes();
      await fees.collection.insertOne({ system: 20, max_cap: 100 });
      await users.collection.insertOne({ _id: new Types.ObjectId(USER) });
    });

    afterAll(async () => {
      if (connection) {
        await connection.dropDatabase();
        await connection.close();
      }
    });

    beforeEach(async () => {
      await conversions.collection.deleteMany({});
      await lines.collection.deleteMany({});
    });

    function depsWith(session?: ClientSession): Deps {
      return {
        conversionModel: conversions,
        offerModel: offers,
        feeRateModel: fees,
        walletAdjustmentModel: lines,
        userModel: users,
        env: ON,
        now: () => NOW,
        ...(session ? { session } : {}),
      } as unknown as Deps;
    }

    /** Runs `work` in one transaction; the callback's error rejects it. */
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

    /**
     * The reads and writes `work` sends, each with whether it ran in a
     * transaction (`autocommit: false`; a retryable write also carries a
     * transaction number), and with `session`, in that session's.
     */
    async function commandsOf(
      session: ClientSession | null,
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
            (session === null ||
              lsidHex(event.command.lsid) === lsidHex(session.id)),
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

    const ops = (seen: Seen[]) => [...new Set(seen.map((s) => s.op))].sort();
    const outside = (seen: Seen[]) => seen.filter((s) => !s.inTransaction);

    it('given a transaction that aborts after the take-back > then neither the line nor the marker is left', async () => {
      await conversions.collection.insertOne(confirmedRow());

      await expect(
        inTransaction(async (session) => {
          const verdict = await applyPartnerReversal(
            depsWith(session),
            notice(),
            REJECT,
          );
          expect(verdict.outcome).toBe('take_back_recorded');
          throw new Abort('the lifecycle write failed after the line');
        }),
      ).rejects.toThrow('the lifecycle write failed after the line');

      expect(await lines.collection.countDocuments({})).toBe(0);
      const row = await conversions.collection.findOne({ _id: ROW_ID });
      expect(row).not.toHaveProperty('partner_reversal_open_at');
      expect(row).not.toHaveProperty('partner_reversal_count');
      expect(row).toMatchObject({ conversion_status: 'approved', payout: 170 });
    });

    it('given the transaction commits > then the line and the marker are both there', async () => {
      await conversions.collection.insertOne(confirmedRow());
      let verdict: unknown;

      await inTransaction(async (session) => {
        verdict = await applyPartnerReversal(
          depsWith(session),
          notice(),
          REJECT,
        );
      });

      expect(verdict).toEqual({
        refuseNotice: true,
        outcome: 'take_back_recorded',
        episode: 1,
        amount: 50,
        currency: 'THB',
      });
      const line = await lines.collection.findOne({
        idempotency_key: TAKE_BACK_KEY,
      });
      expect(line).toMatchObject({
        type: 'debit',
        amount: 50,
        currency: 'THB',
      });
      expect(String(line!.user_id)).toBe(USER);
      expect(
        await conversions.collection.findOne({ _id: ROW_ID }),
      ).toMatchObject({
        partner_reversal_open_at: NOW,
        partner_reversal_count: 1,
        conversion_status: 'approved',
        payout: 170,
      });
    });

    it('every read and write of a take-back runs in the transaction: the order, the merge pointer, the price and the line', async () => {
      await conversions.collection.insertOne(confirmedRow());
      let seen: Seen[] = [];

      await inTransaction(async (session) => {
        seen = await commandsOf(session, () =>
          applyPartnerReversal(depsWith(session), notice(), REJECT),
        );
      });

      expect(ops(seen)).toEqual(
        [
          `find ${conversions.collection.collectionName}`,
          `find ${users.collection.collectionName}`,
          `find ${fees.collection.collectionName}`,
          `find ${offers.collection.collectionName}`,
          `find ${lines.collection.collectionName}`,
          `insert ${lines.collection.collectionName}`,
          `update ${conversions.collection.collectionName}`,
        ].sort(),
      );
      expect(outside(seen)).toEqual([]);
    });

    it('given a transaction that aborts after a restore > then the restore line is gone, the take-back stays open, and every call ran in it', async () => {
      await conversions.collection.insertOne(confirmedRow());
      // The take-back, written without a session and committed.
      await applyPartnerReversal(depsWith(), notice(), REJECT);
      let seen: Seen[] = [];

      await expect(
        inTransaction(async (session) => {
          seen = await commandsOf(session, async () => {
            const verdict = await applyPartnerReversal(
              depsWith(session),
              notice({ conversion_status: 'approved' }),
              PULL_APPROVED,
            );
            expect(verdict.outcome).toBe('restored');
          });
          throw new Abort('the lifecycle write failed after the restore');
        }),
      ).rejects.toThrow('the lifecycle write failed after the restore');

      expect(seen.length).toBeGreaterThan(0);
      expect(outside(seen)).toEqual([]);
      expect(await lines.collection.countDocuments({})).toBe(1);
      expect(
        await lines.collection.countDocuments({
          idempotency_key: TAKE_BACK_KEY,
        }),
      ).toBe(1);
      expect(
        await conversions.collection.findOne({ _id: ROW_ID }),
      ).toMatchObject({
        partner_reversal_open_at: NOW,
        partner_reversal_count: 1,
      });
    });

    it('an admin write refused for an open take-back reads the order in the transaction', async () => {
      await conversions.collection.insertOne(
        confirmedRow({
          partner_reversal_open_at: NOW,
          partner_reversal_count: 1,
        }),
      );
      let seen: Seen[] = [];
      let verdict: unknown;

      await inTransaction(async (session) => {
        seen = await commandsOf(session, async () => {
          verdict = await applyPartnerReversal(depsWith(session), notice(), {
            adapter: 'admin',
            authoritative: false,
          });
        });
      });

      expect(verdict).toMatchObject({
        refuseNotice: true,
        outcome: 'operator_refused',
      });
      expect(ops(seen)).toEqual([
        `find ${conversions.collection.collectionName}`,
      ]);
      expect(outside(seen)).toEqual([]);
    });

    it('given the line was written earlier in the same transaction > then the read in the session answers existed and nothing is created', async () => {
      const userId = new Types.ObjectId(USER);
      const create = jest.fn(() => {
        throw new Error(
          'create ran: the read missed the line this transaction wrote',
        );
      });
      const store = { findOne: lines.findOne.bind(lines), create };
      let answer: unknown;

      await inTransaction(async (session) => {
        await lines.create([lineDoc(TAKE_BACK_KEY)], { session });
        answer = await writeLineOnce(
          store,
          userId,
          TAKE_BACK_KEY,
          lineDoc(TAKE_BACK_KEY),
          session,
        );
      });

      expect(answer).toBe('existed');
      expect(create).not.toHaveBeenCalled();
      expect(
        await lines.collection.countDocuments({
          idempotency_key: TAKE_BACK_KEY,
        }),
      ).toBe(1);
    });

    it('given a committed line under the key > then the existed answer comes from a read in the transaction', async () => {
      await lines.create(lineDoc(TAKE_BACK_KEY));
      let seen: Seen[] = [];
      let answer: unknown;

      await inTransaction(async (session) => {
        seen = await commandsOf(session, async () => {
          answer = await writeLineOnce(
            lines,
            new Types.ObjectId(USER),
            TAKE_BACK_KEY,
            lineDoc(TAKE_BACK_KEY),
            session,
          );
        });
      });

      expect(answer).toBe('existed');
      expect(ops(seen)).toEqual([`find ${lines.collection.collectionName}`]);
      expect(outside(seen)).toEqual([]);
    });

    /** A racing writer committed the key after this call's read missed it. */
    const raced = () => ({
      findOne: () => ({ lean: async () => null }),
      create: (docs: unknown, options?: unknown) =>
        lines.create(docs as never, options as never),
    });

    it('given a duplicate key raised inside the session > then it escapes, is never read as written, and the transaction commits nothing', async () => {
      await lines.create(lineDoc(TAKE_BACK_KEY));
      await conversions.collection.insertOne(confirmedRow());

      await expect(
        inTransaction(async (session) => {
          await conversions.updateOne(
            { _id: ROW_ID },
            { $set: { conversion_status: 'rejected' } },
            { session },
          );
          await writeLineOnce(
            raced(),
            new Types.ObjectId(USER),
            TAKE_BACK_KEY,
            lineDoc(TAKE_BACK_KEY),
            session,
          );
        }),
      ).rejects.toMatchObject({ code: 11000 });

      expect(
        await lines.collection.countDocuments({
          idempotency_key: TAKE_BACK_KEY,
        }),
      ).toBe(1);
      expect(
        await conversions.collection.findOne({ _id: ROW_ID }),
      ).toMatchObject({ conversion_status: 'approved' });
    });

    it('MongoDB aborts the transaction on that duplicate, so a caught one would leave nothing to commit (8.3.7)', async () => {
      await lines.create(lineDoc(TAKE_BACK_KEY));
      const session = await connection.startSession();
      try {
        session.startTransaction();
        await expect(
          lines.create([lineDoc(TAKE_BACK_KEY)], { session }),
        ).rejects.toMatchObject({ code: 11000 });
        // NoSuchTransaction: the server already ended it.
        await expect(
          conversions.collection.findOne({}, { session }),
        ).rejects.toMatchObject({ code: 251 });
        await expect(session.commitTransaction()).rejects.toMatchObject({
          code: 251,
        });
      } finally {
        await session.endSession();
      }
    });

    it('without a session the same racing duplicate still answers existed, as today', async () => {
      await lines.create(lineDoc(TAKE_BACK_KEY));

      await expect(
        writeLineOnce(
          raced(),
          new Types.ObjectId(USER),
          TAKE_BACK_KEY,
          lineDoc(TAKE_BACK_KEY),
        ),
      ).resolves.toBe('existed');
      expect(
        await lines.collection.countDocuments({
          idempotency_key: TAKE_BACK_KEY,
        }),
      ).toBe(1);
    });

    it('without a session a take-back commits its line and marker with no transaction, as today', async () => {
      await conversions.collection.insertOne(confirmedRow());
      let verdict: unknown;

      const seen = await commandsOf(null, async () => {
        verdict = await applyPartnerReversal(depsWith(), notice(), REJECT);
      });

      expect(verdict).toMatchObject({
        outcome: 'take_back_recorded',
        amount: 50,
      });
      expect(seen.length).toBeGreaterThan(0);
      for (const call of seen) {
        expect(call.inTransaction).toBe(false);
      }
      expect(
        await lines.collection.countDocuments({
          idempotency_key: TAKE_BACK_KEY,
        }),
      ).toBe(1);
      expect(
        await conversions.collection.findOne({ _id: ROW_ID }),
      ).toMatchObject({ partner_reversal_count: 1 });
    });
  },
);
