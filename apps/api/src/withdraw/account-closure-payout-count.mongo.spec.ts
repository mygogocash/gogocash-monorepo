import { MongoClient, ObjectId, type Db } from 'mongodb';
import mongoose from 'mongoose';

import { getFxRatePersistence } from 'src/fx/fx-rate-persistence';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { resetFxRatesCacheForTests } from 'src/utils/helper';

import {
  ClosureCountWriteRefusedError,
  countAccountClosurePayouts,
  formatAccountClosurePayoutCount,
  refuseDatabaseWrites,
} from '../../scripts/count-account-closure-payouts';

// Opt-in: CI has no Mongo. The main thread runs it on a local mongo:7 with
//   QA_LOCAL_MONGO_URI=mongodb://127.0.0.1:27017/?directConnection=true
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const suite = baseMongoUri ? describe : describe.skip;

/*
 * #3113 decision 17, slice 4: the closure payout count against a real Mongo.
 * It boots the script's own module (the real plan, withdraw balance, market
 * availability and countries reads) on seeded members and proves the counts,
 * and that nothing in the database changed: no document, no index, no
 * collection. The FX site is stubbed (one THB table).
 */

const NOW = new Date('2026-11-01T03:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY_MS);
// Before the Max cap cut-off (2026-07-26), so each order nets its payout.
const PURCHASED_AT = new Date('2026-07-01T00:00:00.000Z');
const THB_TABLE_URL = 'https://api.exchangerate-api.com/v4/latest/THB';
// Settings the plan reads; cleared so the shell that runs jest cannot move
// the counts.
const PLAN_ENV_KEYS = [
  'PAID_ONLY_WITHDRAW_FROM',
  'HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED',
  'WITHDRAW_PAYOUT_VALIDATION',
  'WITHDRAWALS_ENABLED',
  'WITHDRAWAL_REQUESTS_ENABLED',
  'MAX_CAP_ENFORCE_FROM',
  'BOT_FX_ENABLED',
];

const EXPECTED = {
  script: 'count-account-closure-payouts',
  issue: 3113,
  read_only: true,
  read_at: '2026-11-01T03:00:00.000Z',
  switch_on_now: false,
  pending_deletions: 7,
  would_be_paid: { count: 1, thb_total: '1234.56' },
  held: {
    no_balance: { count: 1, thb_total_read: '0.00', balance_not_read: 0 },
    below_minimum: { count: 1, thb_total_read: '20.50', balance_not_read: 0 },
    already_filed: { count: 1, thb_total_read: '100.00', balance_not_read: 0 },
    no_bank_method: {
      count: 1,
      thb_total_read: '300.00',
      balance_not_read: 0,
    },
    payout_details_invalid: {
      count: 0,
      thb_total_read: '0.00',
      balance_not_read: 0,
    },
    withdrawals_paused: {
      count: 0,
      thb_total_read: '0.00',
      balance_not_read: 0,
    },
    wallet_frozen: { count: 1, thb_total_read: '0.00', balance_not_read: 1 },
    no_bank_rail: { count: 1, thb_total_read: '0.00', balance_not_read: 1 },
    anonymized: { count: 0, thb_total_read: '0.00', balance_not_read: 0 },
    balance_unavailable: {
      count: 0,
      thb_total_read: '0.00',
      balance_not_read: 0,
    },
  },
  errors: {},
  new_requests_last_30_days: 6,
};

suite('the closure payout count against a real Mongo (#3113 slice 4)', () => {
  let client: MongoClient;
  let db: Db;
  let uri: string;
  const savedEnv: Record<string, string | undefined> = {};
  const member = {
    payable: new ObjectId(),
    belowMinimum: new ObjectId(),
    noBankMethod: new ObjectId(),
    noBankRail: new ObjectId(),
    walletFrozen: new ObjectId(),
    noBalance: new ObjectId(),
    alreadyFiled: new ObjectId(),
    notRequested: new ObjectId(),
    erased: new ObjectId(),
    stampNotADate: new ObjectId(),
  };

  beforeAll(async () => {
    for (const key of PLAN_ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    uri = localMongoDatabaseUri(
      baseMongoUri!,
      `closure_count_${process.pid}_${Date.now()}`,
    );
    client = new MongoClient(uri);
    await client.connect();
    db = client.db();
  });

  afterAll(async () => {
    await db?.dropDatabase();
    await client?.close();
    for (const key of PLAN_ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  beforeEach(async () => {
    await db.dropDatabase();
    resetFxRatesCacheForTests();
    jest.spyOn(global, 'fetch').mockImplementation((async () => ({
      ok: true,
      json: async () => ({ rates: { THB: 1, USD: 0.03 } }),
    })) as never);
    const account = (_id: ObjectId, fields: Record<string, unknown> = {}) => ({
      _id,
      market: 'TH',
      wallet_frozen: false,
      deletion_requested_at: null,
      deletion_scheduled_for: null,
      anonymized_at: null,
      ...fields,
    });
    const pendingSince = (days: number) => ({
      deletion_requested_at: daysAgo(days),
      deletion_scheduled_for: daysAgo(days - 30),
    });
    await db.collection('users').insertMany([
      account(member.payable, pendingSince(2)),
      account(member.belowMinimum, pendingSince(5)),
      account(member.noBankMethod, pendingSince(10)),
      account(member.noBankRail, { ...pendingSince(3), market: 'VN' }),
      account(member.walletFrozen, { ...pendingSince(1), wallet_frozen: true }),
      // Past its purge date, not erased yet: still pending, but not new.
      account(member.noBalance, pendingSince(40)),
      account(member.alreadyFiled, pendingSince(6)),
      account(member.notRequested),
      account(member.erased, {
        ...pendingSince(45),
        anonymized_at: daysAgo(15),
      }),
      // A stamp that is not a date is not pending for the filing either.
      account(member.stampNotADate, {
        deletion_requested_at: daysAgo(4).toISOString(),
      }),
    ]);
    let conversionId = 1;
    const order = (userId: ObjectId, payout: number) => ({
      conversion_id: conversionId++,
      user_id: userId,
      aff_sub1: `user_id:${userId.toHexString()}`,
      conversion_status: 'approved',
      payout,
      currency: 'THB',
      source: 'involve',
      offer_id: 9001,
      datetime_conversion: PURCHASED_AT,
    });
    await db
      .collection('conversions')
      .insertMany([
        order(member.payable, 1000),
        order(member.payable, 234.567),
        order(member.belowMinimum, 20.5),
        order(member.noBankMethod, 300),
        order(member.noBankRail, 99),
        order(member.walletFrozen, 500),
        order(member.alreadyFiled, 500),
        order(member.notRequested, 700),
        order(member.stampNotADate, 80),
      ]);
    await db.collection('feerates').insertOne({
      system: 0,
      store: 0,
      max_cap: 100000,
      fee_withdraw_thb: 10,
      fee_withdraw_usd: 1,
      minimum_withdraw_thb: 50,
      minimum_withdraw_usd: 2,
    });
    const savedBank = (userId: ObjectId) => ({
      user_id: userId,
      account_no: '0012345678',
      account_name: 'Test Member',
      bank_name: 'KBANK',
      is_default: true,
    });
    await db
      .collection('withdrawmethods')
      .insertMany([
        savedBank(member.payable),
        savedBank(member.belowMinimum),
        savedBank(member.alreadyFiled),
        savedBank(member.notRequested),
      ]);
    // A closure payout already filed: it reserves 400 of this member's 500.
    await db.collection('withdraws').insertOne({
      user_id: member.alreadyFiled,
      mycashback_id: [],
      status: 'pending',
      currency: 'THB',
      amount_total: 400,
      amount_net: 400,
      idempotency_key: 'account-closure:v1',
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    resetFxRatesCacheForTests();
  });

  /** Every collection, with its index names and its documents. */
  async function databaseState() {
    const names = (await db.listCollections({}, { nameOnly: true }).toArray())
      .map((collection) => collection.name)
      .sort();
    const state: Record<string, { indexes: string[]; documents: string }> = {};
    for (const name of names) {
      state[name] = {
        indexes: (await db.collection(name).indexes())
          .map((index) => String(index.name))
          .sort(),
        documents: JSON.stringify(
          await db.collection(name).find({}).sort({ _id: 1 }).toArray(),
        ),
      };
    }
    return state;
  }

  it('given seven pending deletions > then it counts them as the filing would, and the database is unchanged', async () => {
    const before = await databaseState();
    const result = await countAccountClosurePayouts(uri, NOW);
    expect(
      formatAccountClosurePayoutCount(result, { now: NOW, switchOn: false }),
    ).toEqual(EXPECTED);
    expect(await databaseState()).toEqual(before);
    expect(getFxRatePersistence()).toBeNull();
    const fetchMock = global.fetch as unknown as jest.Mock;
    expect(fetchMock).toHaveBeenCalled();
    for (const [url] of fetchMock.mock.calls) {
      expect(String(url)).toBe(THB_TABLE_URL);
    }
  }, 60_000);

  it('given every write refused > then the same count runs, and a write through mongoose is refused', async () => {
    const before = await databaseState();
    const restore = refuseDatabaseWrites();
    try {
      const result = await countAccountClosurePayouts(uri, NOW);
      expect(
        formatAccountClosurePayoutCount(result, { now: NOW, switchOn: false }),
      ).toEqual(EXPECTED);
      const probe = await mongoose.createConnection(uri).asPromise();
      try {
        expect(() =>
          probe.db!.collection('users').insertOne({ probe: true }),
        ).toThrow(ClosureCountWriteRefusedError);
      } finally {
        await probe.close();
      }
    } finally {
      restore();
    }
    expect(await databaseState()).toEqual(before);
  }, 60_000);
});
