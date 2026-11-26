import { ConflictException } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  flagSourceOf,
  systemFlag,
  systemFlagMongoMatch,
} from 'src/common/transaction-flag-source';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import type {
  AdminActivityService,
  AppendActivityInput,
} from '../activity/admin-activity.service';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { MongoTransactionsAdapter } from './transactions.mongo.adapter';
import { TransactionsService } from './transactions.service';

/*
 * #5305 on a real Mongo, through the real schemas.
 *
 * The unit specs read the flag route's guarded writes through a hand-written
 * filter matcher and a fake model. Neither can see what the server does with
 * `$nin` and a missing field, nor what Mongoose's strict schema drops from a
 * write. This spec runs the same rules on a real server:
 *
 * - `systemFlagMongoMatch()`, sent through the Conversion model (so Mongoose
 *   casts it) and through the driver, selects exactly the stored rows
 *   `flagSourceOf()` reads as the system's;
 * - with `SYSTEM_FLAG_REMOVAL_REFUSE_ENABLED=1`, Remove flag on the system's
 *   flag writes nothing, and one that lands between the read and the write is
 *   refused, not removed;
 * - an admin's flag is removed, and Flag stores `flag_source` (a declared
 *   path: without its @Prop the strict schema drops it silently).
 *
 * Lean CI skip, as the other *.mongo.spec.ts suites: run it with
 * `npm run test:mongo -w gogocash-api -- src/admin/transactions/transactions.flag-source.mongo.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const SWITCH = 'SYSTEM_FLAG_REMOVAL_REFUSE_ENABLED';
const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co', role: 'approver' };
const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

type Doc = Record<string, unknown>;

/**
 * Every stored shape a flag can have, odd ones included (written straight to
 * the collection, as a long-lived database can hold them).
 */
const FLAG_SHAPES: readonly Doc[] = [
  {},
  { flagged: false },
  { flagged: false, flag_source: 'system', flag_reason: 'x' },
  { flagged: true },
  { flagged: true, flag_source: 'admin' },
  { flagged: true, flag_source: 'admin', flag_reason: 'predates_mint' },
  { flagged: true, flag_source: 'system' },
  { flagged: true, flag_source: 'system', flag_reason: 'x' },
  { flagged: true, flag_source: 'ADMIN' },
  { flagged: true, flag_source: '' },
  { flagged: true, flag_source: null, flag_reason: 'x' },
  { flagged: true, flag_reason: 'missing_merchant_id' },
  { flagged: true, flag_reason: '' },
  { flagged: true, flag_reason: '  ' },
  { flagged: true, flag_reason: null },
  { flagged: true, flag_reason: 42 },
  { flagged: 'true', flag_source: 'system' },
  { flagged: 1, flag_reason: 'x' },
];

describeLocalMongo('transaction flag source on a real Mongo (#5305)', () => {
  const databaseName = `gogocash_flag_source_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let conversionModel: Model<Conversion>;
  let withdrawModel: Model<Withdraw>;
  let events: AppendActivityInput[];

  const conversions = () => connection.collection('conversions');
  const withdraws = () => connection.collection('withdraws');
  const storedConversion = (rowId: Types.ObjectId) =>
    conversions().findOne({ _id: rowId });
  const storedWithdrawal = (rowId: Types.ObjectId) =>
    withdraws().findOne({ _id: rowId });

  const activity = {
    append: async (input: AppendActivityInput) => {
      events.push(input);
    },
  } as unknown as AdminActivityService;

  const serviceOver = (
    conversionWrites: unknown = conversionModel,
    withdrawWrites: unknown = withdrawModel,
  ) =>
    new TransactionsService(
      new MongoTransactionsAdapter(
        conversionWrites as never,
        withdrawWrites as never,
        {} as never,
        {} as never,
      ),
      activity,
      new MongoUserReadAdapter({} as never),
    );

  /**
   * The Conversion model, with `beforeFirstWrite` run once just before the
   * route's first write reaches the server: the system flagging the row
   * between the route's read and its write.
   */
  const racingConversions = (beforeFirstWrite: () => Promise<unknown>) => {
    let raced = false;
    return {
      findById: (rowId: Types.ObjectId) => conversionModel.findById(rowId),
      findOneAndUpdate: (filter: Doc, update: Doc, options: Doc) => ({
        lean: () => ({
          exec: async () => {
            if (!raced) {
              raced = true;
              await beforeFirstWrite();
            }
            return conversionModel
              .findOneAndUpdate(filter, update, options)
              .lean()
              .exec();
          },
        }),
      }),
    };
  };

  /**
   * #6405 Part 2 (#6846 Open Low L2): the Withdraw model, with
   * `beforeFirstWrite` run once just before the route's first write reaches
   * the server, as `racingConversions` does for a conversion.
   */
  const racingWithdrawals = (beforeFirstWrite: () => Promise<unknown>) => {
    let raced = false;
    return {
      findById: (rowId: Types.ObjectId) => withdrawModel.findById(rowId),
      findOneAndUpdate: (filter: Doc, update: Doc, options: Doc) => ({
        lean: () => ({
          exec: async () => {
            if (!raced) {
              raced = true;
              await beforeFirstWrite();
            }
            return withdrawModel
              .findOneAndUpdate(filter, update, options)
              .lean()
              .exec();
          },
        }),
      }),
    };
  };

  /**
   * #6405 Part 2: two admins' Flag on one row at once, in the order that
   * races: both routes read the row (not flagged) before either writes, then
   * the first admin's compare-and-set reaches the server, then the second's.
   * Barriers, not timers, hold that order. `writes` keeps each write with
   * the note it sent and whether it matched a row.
   */
  const twoAdminsAtOnce = (
    model: Model<Conversion> | Model<Withdraw>,
    first: string,
    second: string,
  ) => {
    const rows = model as unknown as Model<Doc>;
    let reads = 0;
    let bothRead!: () => void;
    const bothHaveRead = new Promise<void>((resolve) => {
      bothRead = resolve;
    });
    let firstSet!: () => void;
    const firstHasSet = new Promise<void>((resolve) => {
      firstSet = resolve;
    });
    const writes: Array<{
      note: unknown;
      compareAndSet: boolean;
      matched: boolean;
    }> = [];
    const models = {
      findById: (rowId: Types.ObjectId) => ({
        lean: () => ({
          exec: async () => {
            const row = await rows.findById(rowId).lean().exec();
            reads += 1;
            if (reads === 2) bothRead();
            await bothHaveRead;
            return row;
          },
        }),
      }),
      findOneAndUpdate: (filter: Doc, update: Doc, options: Doc) => ({
        lean: () => ({
          exec: async () => {
            const note = (update.$set as Doc).admin_flag_reason;
            const compareAndSet = 'flagged' in filter;
            if (compareAndSet && note === second) await firstHasSet;
            const result = await rows
              .findOneAndUpdate(filter, update, options)
              .lean()
              .exec();
            writes.push({ note, compareAndSet, matched: result !== null });
            if (compareAndSet && note === first) firstSet();
            return result;
          },
        }),
      }),
    };
    return { models, writes };
  };

  const insertConversion = async (fields: Doc) => {
    const rowId = new Types.ObjectId();
    await conversions().insertOne({
      _id: rowId,
      user_id: new Types.ObjectId(),
      payout: 10,
      currency: 'THB',
      conversion_status: 'approved',
      datetime_conversion: new Date('2026-11-01T03:00:00.000Z'),
      market: 'TH',
      ...fields,
    });
    return rowId;
  };

  const insertWithdrawal = async (fields: Doc) => {
    const rowId = new Types.ObjectId();
    await withdraws().insertOne({
      _id: rowId,
      user_id: new Types.ObjectId(),
      amount_total: 500,
      currency: 'THB',
      status: 'pending',
      createdAt: new Date('2026-11-01T03:00:00.000Z'),
      market: 'TH',
      ...fields,
    });
    return rowId;
  };

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, databaseName))
      .asPromise();
    conversionModel = connection.model(Conversion.name, ConversionSchema);
    withdrawModel = connection.model(Withdraw.name, WithdrawSchema);
    await Promise.all([conversionModel.init(), withdrawModel.init()]);
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  beforeEach(async () => {
    delete process.env[SWITCH];
    events = [];
    await conversions().deleteMany({});
    await withdraws().deleteMany({});
  });

  afterEach(() => {
    delete process.env[SWITCH];
  });

  describe('the Mongo twin of a system flag', () => {
    const tagged = async () => {
      const rows = FLAG_SHAPES.map((fields, index) => ({
        _id: new Types.ObjectId(),
        shape: index,
        ...fields,
      }));
      await conversions().insertMany(rows);
      const shapes = (filter: (row: Doc) => boolean) =>
        rows.filter(filter).map((row) => row.shape);
      return {
        system: shapes((row) => flagSourceOf(row) === 'system'),
        notSystem: shapes((row) => flagSourceOf(row) !== 'system'),
      };
    };
    const shapesOf = (rows: Doc[]) =>
      rows.map((row) => row.shape as number).sort((a, b) => a - b);

    it("selects exactly the rows flagSourceOf reads as the system's, through the model and through the driver", async () => {
      const expected = await tagged();
      // Not vacuous: both sides hold rows.
      expect(expected.system.length).toBeGreaterThan(2);
      expect(expected.notSystem.length).toBeGreaterThan(2);

      const viaModel = await conversionModel
        .find(systemFlagMongoMatch(), { shape: 1 })
        .lean<Doc[]>()
        .exec();
      const viaDriver = await conversions()
        .find(systemFlagMongoMatch(), { projection: { shape: 1 } })
        .toArray();
      expect(shapesOf(viaModel)).toEqual(expected.system);
      expect(shapesOf(viaDriver)).toEqual(expected.system);
    });

    it('the guard the Remove flag write uses ($nor) selects every other row', async () => {
      const expected = await tagged();
      const viaModel = await conversionModel
        .find({ $nor: [systemFlagMongoMatch()] }, { shape: 1 })
        .lean<Doc[]>()
        .exec();
      expect(shapesOf(viaModel)).toEqual(expected.notSystem);
    });
  });

  describe('Remove flag, switched on (1)', () => {
    beforeEach(() => {
      process.env[SWITCH] = '1';
    });

    it("refuses the system's stamped flag on a conversion and on a withdrawal, and neither stored row changes", async () => {
      const conversionId = await insertConversion(
        systemFlag('missing_merchant_id'),
      );
      const withdrawalId = await insertWithdrawal(
        systemFlag('chain_record_failed_after_external_submission'),
      );
      const conversionBefore = await storedConversion(conversionId);
      const withdrawalBefore = await storedWithdrawal(withdrawalId);
      const service = serviceOver();

      const refusedConversion = service.flagTransaction(
        conversionId.toHexString(),
        'conversion',
        false,
        'Looks fine',
        ACTOR,
        TH_ACCESS,
      );
      await expect(refusedConversion).rejects.toBeInstanceOf(ConflictException);
      await expect(refusedConversion).rejects.toMatchObject({
        response: { code: 'TRANSACTION_SYSTEM_HOLD' },
      });
      await expect(
        service.flagTransaction(
          withdrawalId.toHexString(),
          'withdrawal',
          false,
          'Looks fine',
          ACTOR,
          HQ_ACCESS,
        ),
      ).rejects.toMatchObject({
        response: { code: 'TRANSACTION_SYSTEM_HOLD' },
      });

      expect(await storedConversion(conversionId)).toEqual(conversionBefore);
      expect(await storedWithdrawal(withdrawalId)).toEqual(withdrawalBefore);
      expect(events.map((event) => event.action)).toEqual([
        'transaction.flag_refused',
        'transaction.flag_refused',
      ]);
      expect(events[0].metadata).toMatchObject({ market: 'TH' });
    });

    it('refuses a system flag stored before the stamp: flagged with a machine reason and no source', async () => {
      const rowId = await insertConversion({
        flagged: true,
        flag_reason: 'amount_out_of_range',
      });
      const before = await storedConversion(rowId);
      await expect(
        serviceOver().flagTransaction(
          rowId.toHexString(),
          'conversion',
          false,
          'ok',
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(await storedConversion(rowId)).toEqual(before);
    });

    it('refuses a system flag stored before the stamp on a withdrawal too: flagged with a machine reason and no source', async () => {
      const rowId = await insertWithdrawal({
        flagged: true,
        flag_reason: 'chain_record_failed_after_external_submission',
      });
      const before = await storedWithdrawal(rowId);
      await expect(
        serviceOver().flagTransaction(
          rowId.toHexString(),
          'withdrawal',
          false,
          'ok',
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(await storedWithdrawal(rowId)).toEqual(before);
    });

    it("removes an admin's flag: the flag and its source go, the note and what it was sent with stay, the machine reason is untouched", async () => {
      const rowId = await insertConversion({
        flagged: true,
        flag_source: 'admin',
        flag_reason: 'predates_mint',
        admin_flag_reason: 'Checking with Lazada',
        admin_flag_reason_flagged: true,
      });
      const row = await serviceOver().flagTransaction(
        rowId.toHexString(),
        'conversion',
        false,
        'Lazada confirmed the order',
        ACTOR,
        TH_ACCESS,
      );
      expect(row).toMatchObject({ flagged: false });
      expect(row).not.toHaveProperty('flag_source');
      const stored = await storedConversion(rowId);
      expect(stored).toMatchObject({
        flagged: false,
        admin_flag_reason: 'Lazada confirmed the order',
        admin_flag_reason_flagged: false,
        flag_reason: 'predates_mint',
      });
      expect(stored).not.toHaveProperty('flag_source');
      expect(events).toEqual([
        expect.objectContaining({
          action: 'transaction.flag',
          metadata: expect.objectContaining({
            flagged: false,
            flag_source: 'admin',
            market: 'TH',
          }),
        }),
      ]);
    });

    it("removes an admin's flag stored before the stamp (no source, no machine reason)", async () => {
      const rowId = await insertConversion({
        flagged: true,
        admin_flag_reason: 'Checking with Lazada',
      });
      await serviceOver().flagTransaction(
        rowId.toHexString(),
        'conversion',
        false,
        'Done',
        ACTOR,
      );
      expect(await storedConversion(rowId)).toMatchObject({
        flagged: false,
        admin_flag_reason: 'Done',
      });
    });

    it("refuses when the system flags the row between the route's read and its write, and the system's flag stays", async () => {
      const rowId = await insertConversion({
        flagged: true,
        flag_source: 'admin',
        admin_flag_reason: 'Checking with Lazada',
        admin_flag_reason_flagged: true,
      });
      const service = serviceOver(
        racingConversions(() =>
          conversions().updateOne(
            { _id: rowId },
            { $set: systemFlag('missing_merchant_id') },
          ),
        ),
      );
      await expect(
        service.flagTransaction(
          rowId.toHexString(),
          'conversion',
          false,
          'Lazada confirmed the order',
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(await storedConversion(rowId)).toMatchObject({
        flagged: true,
        flag_source: 'system',
        flag_reason: 'missing_merchant_id',
        // The admin's earlier note is not overwritten by the refused one.
        admin_flag_reason: 'Checking with Lazada',
        admin_flag_reason_flagged: true,
      });
      expect(events.map((event) => event.action)).toEqual([
        'transaction.flag_refused',
      ]);
    });

    it("refuses when the system flags a withdrawal between the route's read and its write, and the system's flag stays", async () => {
      const rowId = await insertWithdrawal({
        flagged: true,
        flag_source: 'admin',
        admin_flag_reason: 'Checking with the bank',
        admin_flag_reason_flagged: true,
      });
      const service = serviceOver(
        conversionModel,
        racingWithdrawals(() =>
          withdraws().updateOne(
            { _id: rowId },
            {
              $set: systemFlag('chain_record_failed_after_external_submission'),
            },
          ),
        ),
      );
      await expect(
        service.flagTransaction(
          rowId.toHexString(),
          'withdrawal',
          false,
          'The bank confirmed the payout',
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(await storedWithdrawal(rowId)).toMatchObject({
        flagged: true,
        flag_source: 'system',
        flag_reason: 'chain_record_failed_after_external_submission',
        // The admin's earlier note is not overwritten by the refused one.
        admin_flag_reason: 'Checking with the bank',
        admin_flag_reason_flagged: true,
      });
      expect(events.map((event) => event.action)).toEqual([
        'transaction.flag_refused',
      ]);
    });
  });

  describe('Flag', () => {
    it("on a row that is not flagged stores the admin's source: the strict schema keeps it", async () => {
      const rowId = await insertConversion({ flagged: false });
      const row = await serviceOver().flagTransaction(
        rowId.toHexString(),
        'conversion',
        true,
        'Partner says this order was cancelled',
        ACTOR,
      );
      expect(row).toMatchObject({ flagged: true, flag_source: 'admin' });
      expect(await storedConversion(rowId)).toMatchObject({
        flagged: true,
        flag_source: 'admin',
        admin_flag_reason: 'Partner says this order was cancelled',
        admin_flag_reason_flagged: true,
      });
    });

    it("on a withdrawal that is not flagged stores the admin's source too", async () => {
      const rowId = await insertWithdrawal({ flagged: false });
      await serviceOver().flagTransaction(
        rowId.toHexString(),
        'withdrawal',
        true,
        'Bank name does not match the account',
        ACTOR,
      );
      expect(await storedWithdrawal(rowId)).toMatchObject({
        flagged: true,
        flag_source: 'admin',
        admin_flag_reason_flagged: true,
      });
    });

    it("on the system's flag adds the note, and the flag stays the system's", async () => {
      const rowId = await insertConversion(systemFlag('missing_merchant_id'));
      const row = await serviceOver().flagTransaction(
        rowId.toHexString(),
        'conversion',
        true,
        'Asked the partner',
        ACTOR,
      );
      expect(row).toMatchObject({ flagged: true, flag_source: 'system' });
      expect(await storedConversion(rowId)).toMatchObject({
        flagged: true,
        flag_source: 'system',
        flag_reason: 'missing_merchant_id',
        admin_flag_reason: 'Asked the partner',
      });
    });

    it("never relabels a system flag that lands between the route's read and its write", async () => {
      const rowId = await insertConversion({ flagged: false });
      const service = serviceOver(
        racingConversions(() =>
          conversions().updateOne(
            { _id: rowId },
            { $set: systemFlag('amount_out_of_range') },
          ),
        ),
      );
      const row = await service.flagTransaction(
        rowId.toHexString(),
        'conversion',
        true,
        'Partner says this order was cancelled',
        ACTOR,
      );
      expect(row).toMatchObject({ flagged: true, flag_source: 'system' });
      expect(await storedConversion(rowId)).toMatchObject({
        flagged: true,
        flag_source: 'system',
        flag_reason: 'amount_out_of_range',
        admin_flag_reason: 'Partner says this order was cancelled',
      });
    });

    it("never relabels a system flag that lands on a withdrawal between the route's read and its write", async () => {
      const rowId = await insertWithdrawal({ flagged: false });
      const service = serviceOver(
        conversionModel,
        racingWithdrawals(() =>
          withdraws().updateOne(
            { _id: rowId },
            { $set: systemFlag('payout_details_mismatch') },
          ),
        ),
      );
      const row = await service.flagTransaction(
        rowId.toHexString(),
        'withdrawal',
        true,
        'Bank name does not match the account',
        ACTOR,
      );
      expect(row).toMatchObject({ flagged: true, flag_source: 'system' });
      expect(await storedWithdrawal(rowId)).toMatchObject({
        flagged: true,
        flag_source: 'system',
        flag_reason: 'payout_details_mismatch',
        admin_flag_reason: 'Bank name does not match the account',
      });
    });

    it.each(['conversion', 'withdrawal'] as const)(
      "two admins' Flag on one %s at once: both resolve, the row keeps the admin's source, and the note of the admin whose compare-and-set lost is the one stored",
      async (kind) => {
        const rowId =
          kind === 'conversion'
            ? await insertConversion({ flagged: false })
            : await insertWithdrawal({ flagged: false });
        const race = twoAdminsAtOnce(
          kind === 'conversion' ? conversionModel : withdrawModel,
          'First admin: checking',
          'Second admin: also checking',
        );
        const service =
          kind === 'conversion'
            ? serviceOver(race.models, withdrawModel)
            : serviceOver(conversionModel, race.models);
        const [first, second] = await Promise.allSettled([
          service.flagTransaction(
            rowId.toHexString(),
            kind,
            true,
            'First admin: checking',
            ACTOR,
          ),
          service.flagTransaction(
            rowId.toHexString(),
            kind,
            true,
            'Second admin: also checking',
            { id: 'admin-2', label: 'ops2@gogocash.co', role: 'approver' },
          ),
        ]);
        expect(first).toMatchObject({
          status: 'fulfilled',
          value: {
            flagged: true,
            flag_source: 'admin',
            admin_flag_reason: 'First admin: checking',
          },
        });
        expect(second).toMatchObject({
          status: 'fulfilled',
          value: {
            flagged: true,
            flag_source: 'admin',
            admin_flag_reason: 'Second admin: also checking',
          },
        });
        // The second admin's compare-and-set missed and fell through to the
        // note edit, which ran last; no admin-against-admin 409 exists.
        expect(race.writes).toEqual([
          { note: 'First admin: checking', compareAndSet: true, matched: true },
          {
            note: 'Second admin: also checking',
            compareAndSet: true,
            matched: false,
          },
          {
            note: 'Second admin: also checking',
            compareAndSet: false,
            matched: true,
          },
        ]);
        const stored =
          kind === 'conversion'
            ? await storedConversion(rowId)
            : await storedWithdrawal(rowId);
        expect(stored).toMatchObject({
          flagged: true,
          flag_source: 'admin',
          admin_flag_reason: 'Second admin: also checking',
          admin_flag_reason_flagged: true,
        });
        expect(
          events.map((event) => [event.action, event.metadata?.flag_source]),
        ).toEqual([
          ['transaction.flag', 'admin'],
          ['transaction.flag', 'admin'],
        ]);
      },
    );
  });

  it("switched off (unset): Remove flag removes the system's flag, as before", async () => {
    const rowId = await insertConversion(systemFlag('missing_merchant_id'));
    const row = await serviceOver().flagTransaction(
      rowId.toHexString(),
      'conversion',
      false,
      'Reviewed by ops',
      ACTOR,
    );
    expect(row).toMatchObject({ flagged: false });
    const stored = await storedConversion(rowId);
    expect(stored).toMatchObject({
      flagged: false,
      flag_reason: 'missing_merchant_id',
      admin_flag_reason: 'Reviewed by ops',
    });
    expect(stored).not.toHaveProperty('flag_source');
    expect(events[0]?.metadata).toMatchObject({ flag_source: 'system' });
  });
});
