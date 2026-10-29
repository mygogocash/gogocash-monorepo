import { Types } from 'mongoose';

import {
  parsePayoutSyncOptions,
  syncPayoutRecords,
  type PayoutSyncDb,
} from './payout-record-sync';

type Row = Record<string, unknown>;
type FindOptions = { projection?: unknown; sort?: unknown; limit: number };

const MEMBER = new Types.ObjectId('65f0c0ffee0000000000abcd');
const PAID_ON = new Date('2026-10-01T00:00:00Z');
const NOW = new Date('2026-10-29T00:00:00Z');

const EXPECTED_TOTALS = {
  'payout_point_cash THB approved': { count: 3, sum: '300' },
  'payout_point_cash USD approved': { count: 1, sum: '99.99' },
  'referral_bonus THB approved': { count: 1, sum: '10' },
  'referral_bonus THB pending': { count: 1, sum: '21.333333333333332' },
};

/** Two Create Reward rows, a quest prize, two referral bonuses, a partner order, and three wallet rows. */
function seed() {
  const ids = {
    createReward1: new Types.ObjectId(),
    createReward2: new Types.ObjectId(),
    questPrize: new Types.ObjectId(),
    referralPending: new Types.ObjectId(),
    referralApproved: new Types.ObjectId(),
    partnerOrder: new Types.ObjectId(),
    walletPrize: new Types.ObjectId(),
    walletDebit: new Types.ObjectId(),
    walletNoKind: new Types.ObjectId(),
  };
  const conversions: Row[] = [
    {
      _id: ids.createReward1,
      offer_name: 'reward_conversion_quest',
      quest_synthetic_reward: true,
      provider_account: 'admin-reward',
      reward_idempotency_key: 'cr-1',
      user_id: MEMBER,
      payout: 150.5,
      currency: 'THB',
      conversion_status: 'approved',
      datetime_conversion: PAID_ON,
    },
    {
      _id: ids.createReward2,
      offer_name: 'reward_conversion_quest',
      quest_synthetic_reward: true,
      provider_account: 'admin-reward',
      reward_idempotency_key: 'cr-2',
      user_id: MEMBER,
      payout: 49.5,
      currency: 'THB',
      conversion_status: 'approved',
      datetime_conversion: PAID_ON,
    },
    {
      _id: ids.questPrize,
      offer_name: 'reward_conversion_quest',
      quest_payout_key: 'quest-prize-1',
      provider_account: 'legacy-quest',
      user_id: MEMBER,
      payout: 100,
      currency: 'THB',
      conversion_status: 'approved',
      datetime_conversion: PAID_ON,
    },
    {
      _id: ids.referralPending,
      offer_name: 'referral_bonus_conversion',
      referral_bonus_payout_key: 'rb-1',
      referral_bonus_source_conversion_id: 4242,
      user_id: MEMBER,
      payout: 21.333333333333332,
      currency: 'THB',
      conversion_status: 'pending',
      datetime_conversion: PAID_ON,
    },
    {
      _id: ids.referralApproved,
      offer_name: 'referral_bonus_conversion',
      referral_bonus_payout_key: 'rb-2',
      referral_bonus_source_conversion_id: 4243,
      user_id: MEMBER,
      payout: 10,
      currency: 'THB',
      conversion_status: 'approved',
      datetime_conversion: PAID_ON,
    },
    {
      _id: ids.partnerOrder,
      offer_name: 'Shopee TH',
      user_id: MEMBER,
      payout: 500,
      currency: 'THB',
      conversion_status: 'approved',
      datetime_conversion: PAID_ON,
    },
  ];
  const walletadjustments: Row[] = [
    {
      _id: ids.walletPrize,
      type: 'credit',
      reward_kind: 'prize',
      user_id: MEMBER,
      amount: 99.99,
      currency: 'USD',
      createdAt: PAID_ON,
    },
    {
      _id: ids.walletDebit,
      type: 'debit',
      user_id: MEMBER,
      amount: 20,
      currency: 'THB',
      createdAt: PAID_ON,
    },
    {
      _id: ids.walletNoKind,
      type: 'credit',
      user_id: MEMBER,
      amount: 5,
      currency: 'THB',
      createdAt: PAID_ON,
    },
  ];
  return { ids, conversions, walletadjustments };
}

/** The `_id > x` paging the sync uses, read from inside `$and`. */
function afterId(filter: Row): string | null {
  const clauses = Array.isArray(filter.$and)
    ? (filter.$and as Row[])
    : [filter];
  for (const clause of clauses) {
    const id = clause._id as { $gt?: unknown } | undefined;
    if (id?.$gt !== undefined) return String(id.$gt);
  }
  return null;
}

function cursorFor(rows: Row[], filter: Row, options: FindOptions) {
  const after = afterId(filter);
  const page = rows
    .filter((row) => after === null || String(row._id) > after)
    .sort((left, right) => (String(left._id) < String(right._id) ? -1 : 1))
    .slice(0, options.limit);
  return { toArray: async () => page };
}

/** A source collection: reads go to the array, any write throws. */
function sourceCollection(name: string, rows: Row[]) {
  const collection = {
    find: (filter: Row, options: FindOptions) =>
      cursorFor(rows, filter, options),
  };
  return new Proxy(collection, {
    get(target, property) {
      if (typeof property === 'symbol' || property === 'then') return undefined;
      if (property === 'find') return target.find;
      throw new Error(`write to source: ${name}.${property}`);
    },
  });
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(
    ([key, value]) => String(row[key]) === String(value),
  );
}

/** The payout_records collection: upserts by filter, honours a status filter, never deletes. */
function recordCollection(rows: Row[]) {
  return {
    rows,
    find: (filter: Row, options: FindOptions) =>
      cursorFor(rows, filter, options),
    updateOne: jest.fn(
      async (filter: Row, update: Row, options?: { upsert?: boolean }) => {
        const match = rows.find((row) => matches(row, filter));
        if (match) {
          if (update.$set) Object.assign(match, update.$set as Row);
          return { upsertedCount: 0, modifiedCount: update.$set ? 1 : 0 };
        }
        if (options?.upsert) {
          rows.push({
            _id: new Types.ObjectId(),
            ...filter,
            ...(update.$setOnInsert as Row),
          });
          return { upsertedCount: 1, modifiedCount: 0 };
        }
        return { upsertedCount: 0, modifiedCount: 0 };
      },
    ),
    createIndex: jest.fn(
      async (_keys: Row, options: { name: string }) => options.name,
    ),
  };
}

function harness(seeded: { conversions: Row[]; walletadjustments: Row[] }) {
  const records = recordCollection([]);
  const db = {
    collection: (name: string) => {
      if (name === 'conversions') {
        return sourceCollection(name, seeded.conversions);
      }
      if (name === 'walletadjustments') {
        return sourceCollection(name, seeded.walletadjustments);
      }
      if (name === 'payout_records') return records;
      throw new Error(`unexpected collection ${name}`);
    },
  } as unknown as PayoutSyncDb;
  return { db, records };
}

describe('payout record sync', () => {
  describe('given a dry run', () => {
    it('then it writes nothing and plans every insert', async () => {
      const { conversions, walletadjustments } = seed();
      const { db, records } = harness({ conversions, walletadjustments });

      const report = await syncPayoutRecords(db, { apply: false, now: NOW });

      expect(report.plan.insert).toBe(6);
      expect(report.written).toEqual({ inserted: 0, statusUpdated: 0 });
      expect(records.updateOne).not.toHaveBeenCalled();
      expect(records.createIndex).not.toHaveBeenCalled();
      expect(report.parity).toBe('different');
      expect(report.source.walletNotPayout).toEqual({
        not_a_credit: 1,
        no_reward_kind: 1,
      });
      expect(report.source.skipped).toEqual({ not_a_payout: 1 });
      expect(report.source.totals).toEqual(EXPECTED_TOTALS);
    });
  });

  describe('given apply', () => {
    it('then it creates the indexes and records every payout once', async () => {
      const { conversions, walletadjustments } = seed();
      const { db, records } = harness({ conversions, walletadjustments });

      const report = await syncPayoutRecords(db, { apply: true, now: NOW });

      expect(records.createIndex).toHaveBeenCalledWith(
        { origin_collection: 1, origin_id: 1 },
        { name: 'uniq_payout_record_origin', unique: true },
      );
      expect(records.createIndex).toHaveBeenCalledWith(
        { user_id: 1, record_type: 1, occurred_at: 1 },
        { name: 'payout_record_user_type_time' },
      );
      expect(report.written.inserted).toBe(6);
      expect(report.source.totals).toEqual(EXPECTED_TOTALS);
      expect(report.records.after).toEqual(report.source.totals);
      expect(report.parity).toBe('equal');
    });

    it('then the source collections are never written', async () => {
      const { conversions, walletadjustments } = seed();
      const { db } = harness({ conversions, walletadjustments });

      const report = await syncPayoutRecords(db, { apply: true, now: NOW });

      expect(report.mode).toBe('apply');
    });
  });

  describe('given a second apply', () => {
    it('then it changes nothing', async () => {
      const { conversions, walletadjustments } = seed();
      const { db, records } = harness({ conversions, walletadjustments });
      await syncPayoutRecords(db, { apply: true, now: NOW });
      records.updateOne.mockClear();

      const report = await syncPayoutRecords(db, { apply: true, now: NOW });

      expect(report.written).toEqual({ inserted: 0, statusUpdated: 0 });
      expect(report.plan.unchanged).toBe(6);
      expect(report.parity).toBe('equal');
      expect(records.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('given a referral bonus that settled since', () => {
    it('then only its status moves, by compare-and-set', async () => {
      const { ids, conversions, walletadjustments } = seed();
      const { db, records } = harness({ conversions, walletadjustments });
      await syncPayoutRecords(db, { apply: true, now: NOW });
      const pending = conversions.find(
        (row) => String(row._id) === String(ids.referralPending),
      ) as Row;
      pending.conversion_status = 'approved';
      records.updateOne.mockClear();

      const report = await syncPayoutRecords(db, { apply: true, now: NOW });

      expect(records.updateOne).toHaveBeenCalledTimes(1);
      expect(records.updateOne).toHaveBeenCalledWith(
        {
          origin_collection: 'conversions',
          origin_id: ids.referralPending,
          status: 'pending',
        },
        { $set: { status: 'approved', last_synced_at: NOW } },
      );
      expect(report.written.statusUpdated).toBe(1);
      expect(report.parity).toBe('equal');
    });
  });

  describe('given a record whose amount differs from its source', () => {
    it('then it is a conflict and is never overwritten', async () => {
      const { ids, conversions, walletadjustments } = seed();
      const { db, records } = harness({ conversions, walletadjustments });
      await syncPayoutRecords(db, { apply: true, now: NOW });
      const record = records.rows.find(
        (row) => String(row.origin_id) === String(ids.createReward1),
      ) as Row;
      record.amount = Types.Decimal128.fromString('1');
      records.updateOne.mockClear();

      const report = await syncPayoutRecords(db, { apply: true, now: NOW });

      expect(report.plan.conflicts).toBe(1);
      expect(records.updateOne).not.toHaveBeenCalled();
      expect(report.parity).toBe('different');
      expect(String(record.amount)).toBe('1');
    });
  });

  describe('given a record whose source is gone', () => {
    it('then it is an extra and is never deleted', async () => {
      const { ids, conversions, walletadjustments } = seed();
      const { db, records } = harness({ conversions, walletadjustments });
      await syncPayoutRecords(db, { apply: true, now: NOW });
      conversions.splice(
        conversions.findIndex(
          (row) => String(row._id) === String(ids.referralApproved),
        ),
        1,
      );

      const report = await syncPayoutRecords(db, { apply: true, now: NOW });

      expect(report.plan.extras).toBe(1);
      expect(records.rows).toHaveLength(6);
      expect(report.parity).toBe('different');
    });
  });
});

describe('parsePayoutSyncOptions', () => {
  it('reads --apply and --confirm-target, lets --dry-run win, and rejects unknown flags', () => {
    expect(parsePayoutSyncOptions([])).toEqual({
      apply: false,
      confirmTarget: null,
    });
    expect(
      parsePayoutSyncOptions(['--apply', '--confirm-target=h/db']),
    ).toEqual({ apply: true, confirmTarget: 'h/db' });
    expect(parsePayoutSyncOptions(['--apply', '--dry-run']).apply).toBe(false);
    expect(() => parsePayoutSyncOptions(['--force'])).toThrow(/Unknown flag/);
  });
});
