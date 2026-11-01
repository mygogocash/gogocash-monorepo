import { Types } from 'mongoose';

import {
  PAYOUT_CONVERSION_FILTER,
  PAYOUT_CONVERSION_PROJECTION,
  PAYOUT_WALLET_PROJECTION,
} from './payout-record';
import {
  parsePayoutSyncOptions,
  syncPayoutRecords,
  type PayoutSyncDb,
} from './payout-record-sync';
import { recordPayoutSource } from './payout-record-dual-write';

type Row = Record<string, unknown>;
type FindOptions = {
  projection?: Record<string, number>;
  sort?: Record<string, number>;
  limit: number;
};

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

/** A payout the balance counts but the mapper cannot record: it has no currency. */
function noCurrencyPayout(id: Types.ObjectId, status: string): Row {
  return {
    _id: id,
    offer_name: 'reward_conversion_quest',
    quest_synthetic_reward: true,
    provider_account: 'admin-reward',
    reward_idempotency_key: 'cr-no-currency',
    user_id: MEMBER,
    payout: 40,
    conversion_status: status,
    datetime_conversion: PAID_ON,
  };
}

/** A payout with no member the balance could match: no user_id and no aff_sub1. */
function memberlessPayout(id: Types.ObjectId): Row {
  return {
    _id: id,
    offer_name: 'reward_conversion_quest',
    quest_synthetic_reward: true,
    provider_account: 'admin-reward',
    reward_idempotency_key: 'cr-memberless',
    payout: 40,
    currency: 'THB',
    conversion_status: 'approved',
    datetime_conversion: PAID_ON,
  };
}

/** A postback ingest held: it keeps a reserved payout name and carries the quarantined status. */
function heldPayout(id: Types.ObjectId): Row {
  return {
    _id: id,
    offer_name: 'reward_conversion_quest',
    source: 'involve',
    user_id: MEMBER,
    payout: 250,
    currency: 'THB',
    conversion_status: 'quarantined',
    flagged: true,
    flag_reason: 'forged_quest_reward_name',
    datetime_conversion: PAID_ON,
  };
}

/** A wallet prize credit the mapper cannot record: its currency is not a three-letter code. */
function badCurrencyWalletCredit(id: Types.ObjectId): Row {
  return {
    _id: id,
    type: 'credit',
    reward_kind: 'prize',
    user_id: MEMBER,
    amount: 30,
    currency: 'BAHT',
    createdAt: PAID_ON,
  };
}

/** Equality as Mongo reads it here: ObjectIds by hex, everything else strictly. */
function sameValue(actual: unknown, expected: unknown): boolean {
  if (actual instanceof Types.ObjectId || expected instanceof Types.ObjectId) {
    return String(actual) === String(expected);
  }
  return actual === expected;
}

function hasOperator(condition: unknown, operator: string): condition is Row {
  return (
    typeof condition === 'object' && condition !== null && operator in condition
  );
}

/** The operators the sync sends: $and, $or, $in, $gt and equality. */
function matchesFilter(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$and') {
      return (condition as Row[]).every((clause) => matchesFilter(row, clause));
    }
    if (key === '$or') {
      return (condition as Row[]).some((clause) => matchesFilter(row, clause));
    }
    if (hasOperator(condition, '$in')) {
      return (condition.$in as unknown[]).some((item) =>
        sameValue(row[key], item),
      );
    }
    if (hasOperator(condition, '$gt')) {
      return String(row[key]) > String(condition.$gt);
    }
    return sameValue(row[key], condition);
  });
}

/** Sort by each key in turn, 1 ascending and -1 descending. */
function bySort(
  sort: Record<string, number> | undefined,
): (left: Row, right: Row) => number {
  const keys = Object.entries(sort ?? {});
  return (left, right) => {
    for (const [key, direction] of keys) {
      const a = String(left[key]);
      const b = String(right[key]);
      if (a !== b) return (a < b ? -1 : 1) * direction;
    }
    return 0;
  };
}

/** Only the fields a projection keeps, as Mongo returns them. */
function projected(
  row: Row,
  projection: Record<string, number> | undefined,
): Row {
  if (!projection) return { ...row };
  const picked: Row = {};
  for (const key of Object.keys(projection)) {
    if (key in row) picked[key] = row[key];
  }
  return picked;
}

function cursorFor(rows: Row[], filter: Row, options: FindOptions) {
  const page = rows
    .filter((row) => matchesFilter(row, filter))
    .sort(bySort(options.sort))
    .slice(0, options.limit)
    .map((row) => projected(row, options.projection));
  return { toArray: async () => page };
}

/** A source collection: reads go to the array through a spy, any write throws. */
function sourceCollection(name: string, rows: Row[]) {
  const find = jest.fn((filter: Row, options: FindOptions) => {
    if (find.mock.calls.length > 50) {
      throw new Error(`cursor did not advance: ${name} read over 50 pages`);
    }
    return cursorFor(rows, filter, options);
  });
  const proxy = new Proxy(
    { find },
    {
      get(target, property) {
        if (typeof property === 'symbol' || property === 'then') {
          return undefined;
        }
        if (property === 'find') return target.find;
        throw new Error(`write to source: ${name}.${property}`);
      },
    },
  );
  return { proxy, find };
}

/** The payout_records collection: upserts by filter, honours status and kind filters, never deletes. */
function recordCollection(rows: Row[]) {
  return {
    rows,
    find: jest.fn((filter: Row, options: FindOptions) =>
      cursorFor(rows, filter, options),
    ),
    updateOne: jest.fn(
      async (filter: Row, update: Row, options?: { upsert?: boolean }) => {
        const match = rows.find((row) => matchesFilter(row, filter));
        if (match) {
          if (update.$set) Object.assign(match, update.$set as Row);
          return { upsertedCount: 0, modifiedCount: update.$set ? 1 : 0 };
        }
        if (options?.upsert) {
          // On an insert Mongo applies $set and $setOnInsert alike.
          rows.push({
            _id: new Types.ObjectId(),
            ...filter,
            ...(update.$set as Row | undefined),
            ...(update.$setOnInsert as Row | undefined),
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
  const conversions = sourceCollection('conversions', seeded.conversions);
  const walletadjustments = sourceCollection(
    'walletadjustments',
    seeded.walletadjustments,
  );
  const records = recordCollection([]);
  const db = {
    collection: (name: string) => {
      if (name === 'conversions') return conversions.proxy;
      if (name === 'walletadjustments') return walletadjustments.proxy;
      if (name === 'payout_records') return records;
      throw new Error(`unexpected collection ${name}`);
    },
  } as unknown as PayoutSyncDb;
  return {
    db,
    records,
    finds: {
      conversions: conversions.find,
      walletadjustments: walletadjustments.find,
    },
  };
}

describe('payout record sync', () => {
  describe('given a dry run', () => {
    it('then it writes nothing and plans every insert', async () => {
      const { conversions, walletadjustments } = seed();
      const { db, records } = harness({ conversions, walletadjustments });

      const report = await syncPayoutRecords(db, { apply: false, now: NOW });

      expect(report.plan.insert).toBe(6);
      expect(report.written.inserted).toBe(0);
      expect(report.written.statusUpdated).toBe(0);
      expect(records.updateOne).not.toHaveBeenCalled();
      expect(records.createIndex).not.toHaveBeenCalled();
      expect(report.parity).toBe('different');
      expect(report.source.walletNotPayout).toEqual({
        not_a_credit: 1,
        no_reward_kind: 1,
      });
      expect(report.source.skipped).toEqual({});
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

    it('then each insert is an upsert that sets its money facts with $setOnInsert, never $set', async () => {
      const { conversions, walletadjustments } = seed();
      const { db, records } = harness({ conversions, walletadjustments });

      await syncPayoutRecords(db, { apply: true, now: NOW });

      const upserts = records.updateOne.mock.calls.filter(
        ([, , options]) => options?.upsert === true,
      );
      expect(upserts).toHaveLength(6);
      for (const [, update] of upserts) {
        expect(update).toHaveProperty('$setOnInsert');
        expect(update).not.toHaveProperty('$set');
      }
    });

    it('then the source collections are never written', async () => {
      const { conversions, walletadjustments } = seed();
      const { db } = harness({ conversions, walletadjustments });

      const report = await syncPayoutRecords(db, { apply: true, now: NOW });

      expect(report.mode).toBe('apply');
    });

    it('then the payout rows are read with the payout filter, projection, _id order and one page size', async () => {
      const { conversions, walletadjustments } = seed();
      const { db, finds } = harness({ conversions, walletadjustments });

      await syncPayoutRecords(db, { apply: false, now: NOW });

      expect(finds.conversions).toHaveBeenCalledWith(PAYOUT_CONVERSION_FILTER, {
        projection: PAYOUT_CONVERSION_PROJECTION,
        sort: { _id: 1 },
        limit: 500,
      });
      expect(finds.walletadjustments).toHaveBeenCalledWith(
        {},
        { projection: PAYOUT_WALLET_PROJECTION, sort: { _id: 1 }, limit: 500 },
      );
    });
  });

  describe('given a second apply', () => {
    it('then it changes nothing', async () => {
      const { conversions, walletadjustments } = seed();
      const { db, records } = harness({ conversions, walletadjustments });
      await syncPayoutRecords(db, { apply: true, now: NOW });
      records.updateOne.mockClear();

      const report = await syncPayoutRecords(db, { apply: true, now: NOW });

      expect(report.written.inserted).toBe(0);
      expect(report.written.statusUpdated).toBe(0);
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

  describe('given a record whose member, currency, record type or date differs from its source', () => {
    it.each<[string, (record: Row) => void]>([
      [
        'member',
        (record) => {
          record.user_id = new Types.ObjectId();
        },
      ],
      [
        'currency',
        (record) => {
          record.currency = 'USD';
        },
      ],
      [
        'record type',
        (record) => {
          record.record_type = 'referral_bonus';
        },
      ],
      [
        'date',
        (record) => {
          record.occurred_at = new Date('2026-09-01T00:00:00Z');
        },
      ],
    ])(
      'then it is a conflict and is never overwritten (%s)',
      async (_label, change) => {
        const { ids, conversions, walletadjustments } = seed();
        const { db, records } = harness({ conversions, walletadjustments });
        await syncPayoutRecords(db, { apply: true, now: NOW });
        const record = records.rows.find(
          (row) => String(row.origin_id) === String(ids.createReward1),
        ) as Row;
        change(record);
        const changed = { ...record };
        records.updateOne.mockClear();

        const report = await syncPayoutRecords(db, { apply: true, now: NOW });

        expect(report.plan.conflicts).toBe(1);
        expect(records.updateOne).not.toHaveBeenCalled();
        expect(report.parity).toBe('different');
        expect(record).toEqual(changed);
      },
    );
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

  describe('given a record synced before its source gained a quest_payout_key', () => {
    it('then its kind moves by compare-and-set and nothing else changes', async () => {
      const { ids, conversions, walletadjustments } = seed();
      const { db, records } = harness({ conversions, walletadjustments });
      await syncPayoutRecords(db, { apply: true, now: NOW });
      const source = conversions.find(
        (row) => String(row._id) === String(ids.createReward1),
      ) as Row;
      source.quest_payout_key = 'quest-late-1';
      const record = records.rows.find(
        (row) => String(row.origin_id) === String(ids.createReward1),
      ) as Row;
      const before = { ...record };
      records.updateOne.mockClear();

      const report = await syncPayoutRecords(db, { apply: true, now: NOW });

      expect(records.updateOne).toHaveBeenCalledTimes(1);
      expect(records.updateOne).toHaveBeenCalledWith(
        {
          origin_collection: 'conversions',
          origin_id: ids.createReward1,
          kind: 'create_reward',
        },
        { $set: { kind: 'quest_rank_prize', last_synced_at: NOW } },
      );
      expect(report.plan.kindChanged).toBe(1);
      expect(report.written.kindChanged).toBe(1);
      expect(report.plan.conflicts).toBe(0);
      expect(report.parity).toBe('equal');
      expect(record.kind).toBe('quest_rank_prize');
      expect(record.record_type).toBe(before.record_type);
      expect(record.currency).toBe(before.currency);
      expect(record.user_id).toBe(before.user_id);
      expect(record.amount).toBe(before.amount);
      expect(record.occurred_at).toBe(before.occurred_at);
      expect(record.status).toBe(before.status);
      expect(record.origin_key).toBe(before.origin_key);
    });
  });

  describe('given a skipped payout the balance counts', () => {
    it('then the next dry run reads blocked and lists the row', async () => {
      const id = new Types.ObjectId();
      const { conversions, walletadjustments } = seed();
      conversions.push(noCurrencyPayout(id, 'approved'));
      const { db } = harness({ conversions, walletadjustments });
      await syncPayoutRecords(db, { apply: true, now: NOW });

      const next = await syncPayoutRecords(db, { apply: false, now: NOW });

      expect(next.parity).toBe('blocked');
      expect(next.skippedCountable).toBe(1);
      expect(next.skippedCountableRows).toEqual([
        { origin: 'conversions', id: String(id), reason: 'bad_currency' },
      ]);
    });

    it('then a wallet credit the mapper cannot record blocks too', async () => {
      const id = new Types.ObjectId();
      const { conversions, walletadjustments } = seed();
      walletadjustments.push(badCurrencyWalletCredit(id));
      const { db } = harness({ conversions, walletadjustments });
      await syncPayoutRecords(db, { apply: true, now: NOW });

      const next = await syncPayoutRecords(db, { apply: false, now: NOW });

      expect(next.parity).toBe('blocked');
      expect(next.skippedCountableRows).toEqual([
        { origin: 'walletadjustments', id: String(id), reason: 'bad_currency' },
      ]);
    });

    it('then a skipped pending payout blocks, because readers would drop it from the Pending line', async () => {
      const id = new Types.ObjectId();
      const { conversions, walletadjustments } = seed();
      conversions.push(noCurrencyPayout(id, 'pending'));
      const { db } = harness({ conversions, walletadjustments });
      await syncPayoutRecords(db, { apply: true, now: NOW });

      const next = await syncPayoutRecords(db, { apply: false, now: NOW });

      expect(next.parity).toBe('blocked');
      expect(next.skippedCountable).toBe(1);
      expect(next.skippedCountableRows).toEqual([
        { origin: 'conversions', id: String(id), reason: 'bad_currency' },
      ]);
    });

    it('control: a skipped payout the partner turned down does not block', async () => {
      const { conversions, walletadjustments } = seed();
      conversions.push(noCurrencyPayout(new Types.ObjectId(), 'rejected'));
      const { db } = harness({ conversions, walletadjustments });
      await syncPayoutRecords(db, { apply: true, now: NOW });

      const next = await syncPayoutRecords(db, { apply: false, now: NOW });

      expect(next.source.skipped).toEqual({ bad_currency: 1 });
      expect(next.skippedCountable).toBe(0);
      expect(next.parity).toBe('equal');
    });

    it('control: a skipped row with no member is never counted and does not block', async () => {
      const { conversions, walletadjustments } = seed();
      conversions.push(memberlessPayout(new Types.ObjectId()));
      const { db } = harness({ conversions, walletadjustments });
      await syncPayoutRecords(db, { apply: true, now: NOW });

      const next = await syncPayoutRecords(db, { apply: false, now: NOW });

      expect(next.source.skipped).toEqual({ no_member: 1 });
      expect(next.skippedCountable).toBe(0);
      expect(next.parity).toBe('equal');
    });
  });

  describe('given a payout-named row that ingest holds as quarantined', () => {
    it('then no record is written in a dry run or an apply, and it is counted as quarantined', async () => {
      const id = new Types.ObjectId();
      const { conversions, walletadjustments } = seed();
      conversions.push(heldPayout(id));
      const { db, records } = harness({ conversions, walletadjustments });

      const dry = await syncPayoutRecords(db, { apply: false, now: NOW });
      expect(dry.quarantined).toBe(1);
      expect(dry.plan.insert).toBe(6);
      expect(records.updateOne).not.toHaveBeenCalled();

      const applied = await syncPayoutRecords(db, { apply: true, now: NOW });
      expect(applied.quarantined).toBe(1);
      expect(applied.written.inserted).toBe(6);
      expect(
        records.rows.some((row) => String(row.origin_id) === String(id)),
      ).toBe(false);
      expect(applied.source.totals).toEqual(EXPECTED_TOTALS);
      expect(applied.parity).toBe('equal');
    });

    it('then a row ingest later releases is recorded by the next sync as normal', async () => {
      const held = heldPayout(new Types.ObjectId());
      const { conversions, walletadjustments } = seed();
      conversions.push(held);
      const { db } = harness({ conversions, walletadjustments });
      const first = await syncPayoutRecords(db, { apply: true, now: NOW });
      expect(first.quarantined).toBe(1);

      held.conversion_status = 'approved';
      const released = await syncPayoutRecords(db, { apply: true, now: NOW });

      expect(released.quarantined).toBe(0);
      expect(released.written.inserted).toBe(1);
      expect(released.parity).toBe('equal');
    });

    it('then a record already written for a row ingest later holds moves to quarantined by compare-and-set, and parity reads equal after the move', async () => {
      const { ids, conversions, walletadjustments } = seed();
      const { db, records } = harness({ conversions, walletadjustments });
      await syncPayoutRecords(db, { apply: true, now: NOW });
      const record = records.rows.find(
        (row) => String(row.origin_id) === String(ids.referralApproved),
      ) as Row;
      const snapshot = { ...record };
      const referral = conversions.find(
        (row) => String(row._id) === String(ids.referralApproved),
      ) as Row;
      referral.conversion_status = 'quarantined';
      records.updateOne.mockClear();

      const dry = await syncPayoutRecords(db, { apply: false, now: NOW });
      expect(dry.parity).toBe('different');
      expect(dry.plan.statusUpdate).toBe(1);
      expect(dry.quarantined).toBe(1);
      expect(dry.plan.extras).toBe(0);
      expect(records.updateOne).not.toHaveBeenCalled();

      const applied = await syncPayoutRecords(db, { apply: true, now: NOW });
      expect(records.updateOne).toHaveBeenCalledTimes(1);
      expect(records.updateOne).toHaveBeenCalledWith(
        {
          origin_collection: 'conversions',
          origin_id: ids.referralApproved,
          status: 'approved',
        },
        { $set: { status: 'quarantined', last_synced_at: NOW } },
      );
      expect(applied.written).toEqual({
        inserted: 0,
        statusUpdated: 1,
        kindChanged: 0,
      });
      expect(applied.plan.extras).toBe(0);
      expect(record.status).toBe('quarantined');
      expect(record.amount).toBe(snapshot.amount);
      expect(record.currency).toBe(snapshot.currency);
      expect(record.user_id).toBe(snapshot.user_id);
      expect(record.occurred_at).toBe(snapshot.occurred_at);
      expect(record.record_type).toBe(snapshot.record_type);
      expect(record.kind).toBe(snapshot.kind);
      expect(records.rows).toHaveLength(6);

      const after = await syncPayoutRecords(db, { apply: false, now: NOW });
      expect(after.plan.statusUpdate).toBe(0);
      expect(after.parity).toBe('equal');
    });

    it('then a record whose source is released again moves back to approved by compare-and-set', async () => {
      const { ids, conversions, walletadjustments } = seed();
      const { db, records } = harness({ conversions, walletadjustments });
      await syncPayoutRecords(db, { apply: true, now: NOW });
      const referral = conversions.find(
        (row) => String(row._id) === String(ids.referralApproved),
      ) as Row;
      referral.conversion_status = 'quarantined';
      const held = await syncPayoutRecords(db, { apply: true, now: NOW });
      expect(held.written.statusUpdated).toBe(1);

      referral.conversion_status = 'approved';
      records.updateOne.mockClear();
      const released = await syncPayoutRecords(db, { apply: false, now: NOW });
      expect(released.parity).toBe('different');
      expect(released.plan.statusUpdate).toBe(1);

      const applied = await syncPayoutRecords(db, { apply: true, now: NOW });
      expect(records.updateOne).toHaveBeenCalledTimes(1);
      expect(records.updateOne).toHaveBeenCalledWith(
        {
          origin_collection: 'conversions',
          origin_id: ids.referralApproved,
          status: 'quarantined',
        },
        { $set: { status: 'approved', last_synced_at: NOW } },
      );
      expect(applied.written.statusUpdated).toBe(1);

      const after = await syncPayoutRecords(db, { apply: false, now: NOW });
      expect(after.parity).toBe('equal');
    });
  });
});

describe('given more payouts than one page', () => {
  it('then each row is planned once and the cursor advances from page to page', async () => {
    const { conversions, walletadjustments } = seed();
    for (let index = 0; index < 1203; index += 1) {
      walletadjustments.push({
        _id: new Types.ObjectId(),
        type: 'credit',
        reward_kind: 'prize',
        user_id: MEMBER,
        amount: 0.01,
        currency: 'THB',
        createdAt: PAID_ON,
      });
    }
    const walletIds = walletadjustments
      .map((row) => row._id as Types.ObjectId)
      .sort((left, right) => (String(left) < String(right) ? -1 : 1));
    const { db, finds } = harness({ conversions, walletadjustments });

    const report = await syncPayoutRecords(db, { apply: false, now: NOW });

    expect(report.source.payouts).toBe(6 + 1203);
    expect(report.plan.insert).toBe(6 + 1203);
    expect(report.source.walletNotPayout).toEqual({
      not_a_credit: 1,
      no_reward_kind: 1,
    });
    expect(
      finds.walletadjustments.mock.calls.map(([filter]) => filter),
    ).toEqual([
      {},
      { $and: [{}, { _id: { $gt: walletIds[499] } }] },
      { $and: [{}, { _id: { $gt: walletIds[999] } }] },
    ]);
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

describe('payout record sync beside the dual-write (#3114 S2b)', () => {
  const LATER = new Date('2026-10-30T00:00:00Z');

  it('given a live writer that moved a record while the sync read > apply never moves it back', async () => {
    const seeded = seed();
    const { db, records } = harness(seeded);
    await syncPayoutRecords(db, { apply: true, now: NOW });
    const bonus = seeded.conversions.find(
      (row) => String(row._id) === String(seeded.ids.referralPending),
    ) as Row;
    const record = () =>
      records.rows.find(
        (row) => String(row.origin_id) === String(seeded.ids.referralPending),
      ) as Row;
    expect(record().status).toBe('pending');
    // The nightly settle promotes the bonus and its dual-write moves the record,
    // landing just as the sync reads payout_records.
    const read = records.find.getMockImplementation();
    let landed = false;
    records.find.mockImplementation((filter: Row, options: FindOptions) => {
      if (!landed) {
        landed = true;
        bonus.conversion_status = 'approved';
        record().status = 'approved';
      }
      return read(filter, options);
    });

    const report = await syncPayoutRecords(db, { apply: true, now: LATER });

    expect(record().status).toBe('approved');
    expect(report.parity).toBe('equal');
  });

  it('given a live writer that moved a record after the sync read it and before the sources scan > the move misses, parity reads different, and the next apply reads equal', async () => {
    const seeded = seed();
    const { db, records, finds } = harness(seeded);
    await syncPayoutRecords(db, { apply: true, now: NOW });
    const bonus = seeded.conversions.find(
      (row) => String(row._id) === String(seeded.ids.referralPending),
    ) as Row;
    const record = () =>
      records.rows.find(
        (row) => String(row.origin_id) === String(seeded.ids.referralPending),
      ) as Row;
    expect(record().status).toBe('pending');
    // The settle promotes the bonus and its dual-write moves the record as the
    // sync starts its scan of the sources, after it has read payout_records.
    const scan = finds.conversions.getMockImplementation();
    let landed = false;
    finds.conversions.mockImplementation(
      (filter: Row, options: FindOptions) => {
        if (!landed) {
          landed = true;
          bonus.conversion_status = 'approved';
          record().status = 'approved';
        }
        return scan(filter, options);
      },
    );

    const report = await syncPayoutRecords(db, { apply: true, now: LATER });

    expect(record().status).toBe('approved');
    expect(report.plan.statusUpdate).toBe(1);
    expect(report.written.statusUpdated).toBe(0);
    expect(report.parity).toBe('different');
    const rerun = await syncPayoutRecords(db, { apply: true, now: LATER });
    expect(rerun.parity).toBe('equal');
  });

  it('given every payout the dual-write recorded first > a dry run plans nothing and reads equal, and the records equal what apply writes', async () => {
    const seeded = seed();
    const dual = harness(seeded);
    for (const row of seeded.conversions) {
      await recordPayoutSource(
        dual.db as never,
        { origin: 'conversions', match: { _id: row._id as Types.ObjectId } },
        { mode: 'apply', now: NOW },
      );
    }
    for (const row of seeded.walletadjustments) {
      await recordPayoutSource(
        dual.db as never,
        {
          origin: 'walletadjustments',
          match: { _id: row._id as Types.ObjectId },
        },
        { mode: 'apply', now: NOW },
      );
    }

    const report = await syncPayoutRecords(dual.db, { apply: false, now: NOW });

    expect(report.plan).toEqual({
      insert: 0,
      statusUpdate: 0,
      kindChanged: 0,
      unchanged: 6,
      conflicts: 0,
      extras: 0,
    });
    expect(report.parity).toBe('equal');
    const viaSync = harness(seeded);
    await syncPayoutRecords(viaSync.db, { apply: true, now: NOW });
    const comparable = (rows: Row[]) =>
      rows
        .map(({ _id, ...rest }) => rest)
        .sort((left, right) =>
          String(left.origin_id).localeCompare(String(right.origin_id)),
        );
    expect(comparable(dual.records.rows)).toEqual(
      comparable(viaSync.records.rows),
    );
  });
});
