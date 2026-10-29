import { Logger } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Types } from 'mongoose';

import { fakePayoutRecordsDb } from '../test-support/payout-records-fake-db';
import {
  PAYOUT_CONVERSION_PROJECTION,
  PAYOUT_WALLET_PROJECTION,
} from './payout-record';
import {
  recordPayoutAfterWrite,
  recordPayoutSource,
  resolvePayoutRecordDualWrite,
} from './payout-record-dual-write';

/**
 * #3114 S2b: the dual-write writes each payout's record through the S2a
 * sync's mapping, plan and write shapes; off reads nothing; `1` writes only
 * once the sync built its unique origin index; a write outside a transaction
 * never throws.
 */

type Row = Record<string, unknown>;

const ENV = 'PAYOUT_RECORD_DUAL_WRITE_ENABLED';
const MEMBER = new Types.ObjectId('65f0c0ffee0000000000abcd');
const PAID_ON = new Date('2026-10-01T00:00:00Z');
const NOW = new Date('2026-10-29T00:00:00Z');
const LATER = new Date('2026-10-30T00:00:00Z');

function createReward(overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(),
    offer_name: 'reward_conversion_quest',
    quest_synthetic_reward: true,
    provider_account: 'admin-reward',
    reward_idempotency_key: 'cr-1',
    user_id: MEMBER,
    payout: 150.5,
    currency: 'THB',
    conversion_status: 'approved',
    datetime_conversion: PAID_ON,
    ...overrides,
  };
}

function referralBonus(overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(),
    offer_name: 'referral_bonus_conversion',
    referral_bonus_payout_key: 'referral:bonus:v1:source:k-1',
    referral_bonus_source_conversion_id: 4242,
    user_id: MEMBER,
    payout: 21.333333333333332,
    currency: 'THB',
    conversion_status: 'pending',
    datetime_conversion: PAID_ON,
    ...overrides,
  };
}

function walletCredit(overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(),
    type: 'credit',
    reward_kind: 'prize',
    user_id: MEMBER,
    amount: 99.99,
    currency: 'USD',
    createdAt: PAID_ON,
    ...overrides,
  };
}

const byId = (row: Row) => ({ _id: row._id as Types.ObjectId });

let warn: jest.SpyInstance;
let log: jest.SpyInstance;
const lines = (spy: jest.SpyInstance) =>
  spy.mock.calls.map((call) => String(call[0]));
const savedEnv = process.env[ENV];

beforeEach(() => {
  warn = jest
    .spyOn(Logger.prototype, 'warn')
    .mockImplementation(() => undefined);
  log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  delete process.env[ENV];
});
afterEach(() => {
  jest.restoreAllMocks();
  if (savedEnv === undefined) delete process.env[ENV];
  else process.env[ENV] = savedEnv;
});

describe('the dual-write switch', () => {
  it.each([undefined, '', '0', 'true', ' 1 ', 'yes', 'DRY-RUN'])(
    'given %p > off, and the database is never touched',
    async (value) => {
      const db = {
        collection: jest.fn(() => {
          throw new Error('touched');
        }),
      };
      const env = value === undefined ? {} : { [ENV]: value };
      await expect(
        resolvePayoutRecordDualWrite(db as never, env),
      ).resolves.toBe('off');
      expect(db.collection).not.toHaveBeenCalled();
    },
  );

  it('given dry-run > dry-run, without reading the indexes', async () => {
    const fake = fakePayoutRecordsDb({ indexes: 'missing' });
    await expect(
      resolvePayoutRecordDualWrite(fake.db as never, { [ENV]: 'dry-run' }),
    ).resolves.toBe('dry-run');
    expect(fake.calls).toEqual([]);
  });

  it('given 1 and the unique origin index the sync apply built > apply', async () => {
    const fake = fakePayoutRecordsDb();
    await expect(
      resolvePayoutRecordDualWrite(fake.db as never, { [ENV]: '1' }),
    ).resolves.toBe('apply');
  });

  it('given 1 before the first sync apply > off, and says the index is missing', async () => {
    const fake = fakePayoutRecordsDb({ indexes: 'missing' });
    await expect(
      resolvePayoutRecordDualWrite(fake.db as never, { [ENV]: '1' }),
    ).resolves.toBe('off');
    expect(lines(warn)).toContain(
      'payout_record_dual_write_skipped reason=index_missing',
    );
  });

  it('given 1 and an origin index that is not unique > off', async () => {
    const fake = fakePayoutRecordsDb({
      indexes: [
        {
          key: { origin_collection: 1, origin_id: 1 },
          name: 'uniq_payout_record_origin',
        },
      ],
    });
    await expect(
      resolvePayoutRecordDualWrite(fake.db as never, { [ENV]: '1' }),
    ).resolves.toBe('off');
  });

  it('given 1 and an index read that fails > off with its kind, never a throw', async () => {
    const db = {
      collection: () => ({
        listIndexes: () => ({
          toArray: async () => {
            throw Object.assign(
              new Error('socket closed for member@example.com'),
              {
                name: 'MongoNetworkError',
              },
            );
          },
        }),
      }),
    };
    await expect(
      resolvePayoutRecordDualWrite(db as never, { [ENV]: '1' }),
    ).resolves.toBe('off');
    expect(lines(warn)).toEqual([
      'payout_record_dual_write_skipped reason=index_unreadable error=MongoNetworkError',
    ]);
  });

  it('given 1 and no database > off', async () => {
    await expect(
      resolvePayoutRecordDualWrite(undefined, { [ENV]: '1' }),
    ).resolves.toBe('off');
    expect(lines(warn)).toEqual([
      'payout_record_dual_write_skipped reason=no_database',
    ]);
  });
});

describe('recording one payout', () => {
  it('given a new Create Reward conversion > inserts the sync document once, and a second call changes nothing', async () => {
    const row = createReward();
    const fake = fakePayoutRecordsDb({ conversions: [row] });
    const ref = { origin: 'conversions' as const, match: byId(row) };

    await expect(
      recordPayoutSource(fake.db as never, ref, { mode: 'apply', now: NOW }),
    ).resolves.toEqual({ outcome: 'insert', written: true });
    await expect(
      recordPayoutSource(fake.db as never, ref, { mode: 'apply', now: LATER }),
    ).resolves.toEqual({ outcome: 'unchanged', written: false });

    expect(fake.records).toHaveLength(1);
    expect(fake.records[0]).toEqual({
      _id: expect.any(Types.ObjectId),
      record_type: 'payout_point_cash',
      kind: 'create_reward',
      user_id: MEMBER,
      amount: expect.any(Types.Decimal128),
      currency: 'THB',
      status: 'approved',
      occurred_at: PAID_ON,
      origin_collection: 'conversions',
      origin_id: row._id,
      origin_key: 'cr-1',
      first_synced_at: NOW,
      last_synced_at: NOW,
    });
    expect(String(fake.records[0].amount)).toBe('150.5');
    expect(
      fake.calls.filter((call) => call.method === 'updateOne'),
    ).toHaveLength(1);
  });

  it('given a referral bonus named by its payout key > finds its row and records it with its source conversion', async () => {
    const row = referralBonus();
    const fake = fakePayoutRecordsDb({ conversions: [row] });

    await recordPayoutSource(
      fake.db as never,
      {
        origin: 'conversions',
        match: { referral_bonus_payout_key: 'referral:bonus:v1:source:k-1' },
      },
      { mode: 'apply', now: NOW },
    );

    expect(fake.records[0]).toMatchObject({
      record_type: 'referral_bonus',
      kind: 'referral_bonus',
      status: 'pending',
      origin_id: row._id,
      origin_key: 'referral:bonus:v1:source:k-1',
      source_conversion_id: 4242,
    });
    expect(String(fake.records[0].amount)).toBe('21.333333333333332');
  });

  it('given a bonus the settle promoted > moves only the status, by compare-and-set from what the record held', async () => {
    const row = referralBonus();
    const fake = fakePayoutRecordsDb({ conversions: [row] });
    const ref = { origin: 'conversions' as const, match: byId(row) };
    await recordPayoutSource(fake.db as never, ref, {
      mode: 'apply',
      now: NOW,
    });
    row.conversion_status = 'approved';

    await expect(
      recordPayoutSource(fake.db as never, ref, { mode: 'apply', now: LATER }),
    ).resolves.toEqual({ outcome: 'move', written: true });

    const writes = fake.calls.filter((call) => call.method === 'updateOne');
    expect(writes[1]).toMatchObject({
      filter: {
        origin_collection: 'conversions',
        origin_id: row._id,
        status: 'pending',
      },
      update: { $set: { status: 'approved', last_synced_at: LATER } },
    });
    expect(fake.records[0]).toMatchObject({
      status: 'approved',
      first_synced_at: NOW,
      last_synced_at: LATER,
    });
  });

  it('given a record whose amount differs > a conflict: never overwritten, one warning with ids only', async () => {
    const row = createReward();
    const fake = fakePayoutRecordsDb({
      conversions: [row],
      records: [
        {
          _id: new Types.ObjectId(),
          record_type: 'payout_point_cash',
          kind: 'create_reward',
          user_id: MEMBER,
          amount: Types.Decimal128.fromString('999'),
          currency: 'THB',
          status: 'approved',
          occurred_at: PAID_ON,
          origin_collection: 'conversions',
          origin_id: row._id,
        },
      ],
    });

    await expect(
      recordPayoutSource(
        fake.db as never,
        { origin: 'conversions', match: byId(row) },
        { mode: 'apply', now: NOW },
      ),
    ).resolves.toEqual({ outcome: 'conflict', written: false });

    expect(fake.calls.filter((call) => call.method === 'updateOne')).toEqual(
      [],
    );
    expect(String(fake.records[0].amount)).toBe('999');
    expect(lines(warn)).toEqual([
      `payout_record_dual_write_conflict origin=conversions id=${String(row._id)}`,
    ]);
  });

  it('given a source ingest holds > moves its record to quarantined, and never inserts one', async () => {
    const held = createReward({ conversion_status: 'quarantined' });
    const recorded = createReward();
    const fake = fakePayoutRecordsDb({ conversions: [recorded] });
    await recordPayoutSource(
      fake.db as never,
      { origin: 'conversions', match: byId(recorded) },
      { mode: 'apply', now: NOW },
    );
    recorded.conversion_status = 'quarantined';
    const unrecorded = fakePayoutRecordsDb({ conversions: [held] });

    await expect(
      recordPayoutSource(
        fake.db as never,
        { origin: 'conversions', match: byId(recorded) },
        { mode: 'apply', now: LATER },
      ),
    ).resolves.toEqual({ outcome: 'move', written: true });
    await expect(
      recordPayoutSource(
        unrecorded.db as never,
        { origin: 'conversions', match: byId(held) },
        { mode: 'apply', now: LATER },
      ),
    ).resolves.toEqual({ outcome: 'not_recorded', reason: 'quarantined' });

    expect(fake.records[0].status).toBe('quarantined');
    expect(unrecorded.records).toEqual([]);
    expect(lines(warn)).toEqual([]);
  });

  it.each([
    [
      'walletadjustments',
      walletCredit({ reward_kind: undefined }),
      'no_reward_kind',
    ],
    [
      'walletadjustments',
      walletCredit({ reward_kind: undefined, reason: 'Giveaway' }),
      'no_reward_kind',
    ],
    [
      'walletadjustments',
      walletCredit({ type: 'debit', reward_kind: undefined }),
      'not_a_credit',
    ],
    [
      'conversions',
      createReward({
        offer_name: 'Shopee TH',
        quest_synthetic_reward: undefined,
      }),
      'not_a_payout',
    ],
  ] as const)(
    'given a %s row that is not a payout (%#) > writes nothing and logs nothing',
    async (origin, row, reason) => {
      const fake = fakePayoutRecordsDb({ [origin]: [row] });
      await expect(
        recordPayoutSource(
          fake.db as never,
          { origin, match: byId(row) },
          { mode: 'apply', now: NOW },
        ),
      ).resolves.toEqual({ outcome: 'not_recorded', reason });
      expect(fake.records).toEqual([]);
      expect(lines(warn)).toEqual([]);
      expect(lines(log)).toEqual([]);
    },
  );

  it('given a payout the mapper cannot record > writes nothing and warns with its reason', async () => {
    const row = createReward({ currency: 'BAHT' });
    const fake = fakePayoutRecordsDb({ conversions: [row] });
    await expect(
      recordPayoutSource(
        fake.db as never,
        { origin: 'conversions', match: byId(row) },
        { mode: 'apply', now: NOW },
      ),
    ).resolves.toEqual({ outcome: 'not_recorded', reason: 'bad_currency' });
    expect(fake.records).toEqual([]);
    expect(lines(warn)).toEqual([
      `payout_record_dual_write_skipped origin=conversions id=${String(row._id)} reason=bad_currency`,
    ]);
  });

  it('given a payout key that matches no row > source_missing', async () => {
    const fake = fakePayoutRecordsDb();
    await expect(
      recordPayoutSource(
        fake.db as never,
        { origin: 'conversions', match: { quest_payout_key: 'q-none' } },
        { mode: 'apply', now: NOW },
      ),
    ).resolves.toEqual({ outcome: 'source_missing' });
    expect(lines(warn)).toEqual([
      'payout_record_dual_write_skipped origin=conversions quest_payout_key=q-none reason=source_missing',
    ]);
  });

  it('reads the record before the source row, with the sync projection, and passes the session to every call', async () => {
    const row = walletCredit();
    const fake = fakePayoutRecordsDb({ walletadjustments: [row] });
    const session = { id: 'the-grant-transaction' } as never;

    await recordPayoutSource(
      fake.db as never,
      { origin: 'walletadjustments', match: byId(row) },
      { mode: 'apply', now: NOW, session },
    );

    expect(
      fake.calls.map((call) => `${call.collection}.${call.method}`),
    ).toEqual([
      'payout_records.find',
      'walletadjustments.find',
      'payout_records.updateOne',
    ]);
    expect(fake.calls[1].options).toMatchObject({
      projection: PAYOUT_WALLET_PROJECTION,
    });
    expect(fake.calls.every((call) => call.options?.session === session)).toBe(
      true,
    );
    expect(fake.records[0]).toMatchObject({
      kind: 'wallet_prize',
      status: 'approved',
    });
  });

  it('reads a conversion with the sync conversion projection', async () => {
    const row = createReward();
    const fake = fakePayoutRecordsDb({ conversions: [row] });
    await recordPayoutSource(
      fake.db as never,
      { origin: 'conversions', match: byId(row) },
      { mode: 'dry-run', now: NOW },
    );
    expect(fake.calls[1]).toMatchObject({
      collection: 'conversions',
      options: { projection: PAYOUT_CONVERSION_PROJECTION, limit: 1 },
    });
  });
});

describe('dry-run', () => {
  it('logs what it would insert and what it would move, and writes nothing', async () => {
    const row = referralBonus();
    const fake = fakePayoutRecordsDb({ conversions: [row] });
    const ref = { origin: 'conversions' as const, match: byId(row) };

    await expect(
      recordPayoutSource(fake.db as never, ref, { mode: 'dry-run', now: NOW }),
    ).resolves.toEqual({ outcome: 'insert', written: false });
    await recordPayoutSource(fake.db as never, ref, {
      mode: 'apply',
      now: NOW,
    });
    row.conversion_status = 'rejected';
    await expect(
      recordPayoutSource(fake.db as never, ref, {
        mode: 'dry-run',
        now: LATER,
      }),
    ).resolves.toEqual({ outcome: 'move', written: false });

    expect(lines(log)).toEqual([
      `payout_record_dual_write (dry-run) would insert origin=conversions id=${String(row._id)} record_type=referral_bonus kind=referral_bonus status=pending`,
      `payout_record_dual_write (dry-run) would move origin=conversions id=${String(row._id)} status=pending->rejected`,
    ]);
    expect(fake.records[0].status).toBe('pending');
  });
});

describe('after a write that is not in a transaction', () => {
  it('given 1 > records the payout', async () => {
    process.env[ENV] = '1';
    const row = createReward();
    const fake = fakePayoutRecordsDb({ conversions: [row] });
    await recordPayoutAfterWrite(fake.db as never, {
      origin: 'conversions',
      match: byId(row),
    });
    expect(fake.records).toHaveLength(1);
  });

  it('given a write that fails > never throws, and warns once with ids and the error kind only', async () => {
    process.env[ENV] = '1';
    const row = createReward();
    const fake = fakePayoutRecordsDb({ conversions: [row], failWrites: true });

    await expect(
      recordPayoutAfterWrite(fake.db as never, {
        origin: 'conversions',
        match: byId(row),
      }),
    ).resolves.toBeUndefined();

    expect(lines(warn)).toEqual([
      `payout_record_dual_write_failed origin=conversions id=${String(row._id)} error=MongoNetworkError`,
    ]);
  });

  it('given the switch off > touches nothing', async () => {
    const db = {
      collection: jest.fn(() => {
        throw new Error('touched');
      }),
    };
    await expect(
      recordPayoutAfterWrite(db as never, {
        origin: 'conversions',
        match: { _id: new Types.ObjectId() },
      }),
    ).resolves.toBeUndefined();
    expect(db.collection).not.toHaveBeenCalled();
    expect(lines(warn)).toEqual([]);
  });

  it('given a forced dry run while the switch is 1 > logs what it would insert, reads no index and writes nothing', async () => {
    process.env[ENV] = '1';
    const row = createReward();
    const fake = fakePayoutRecordsDb({ conversions: [row] });

    await recordPayoutAfterWrite(
      fake.db as never,
      { origin: 'conversions', match: byId(row) },
      'dry-run',
    );

    expect(fake.records).toEqual([]);
    const methods = fake.calls.map((call) => call.method);
    expect(methods).not.toContain('listIndexes');
    expect(methods).not.toContain('updateOne');
    expect(lines(log)).toEqual([
      `payout_record_dual_write (dry-run) would insert origin=conversions id=${String(row._id)} record_type=payout_point_cash kind=create_reward status=approved`,
    ]);
    expect(lines(warn)).toEqual([]);
  });

  it('given a forced apply > the type refuses it, so every apply passes the index gate', () => {
    // #3114 L1. The directive below is the assertion: `tsc --noEmit` covers
    // spec files and fails on an unused '@ts-expect-error' the day the mode
    // parameter accepts 'apply' again. A passed mode skips
    // resolvePayoutRecordDualWrite, so a forced apply could write before the
    // sync has built the unique origin index. Never called.
    function forceApply() {
      return recordPayoutAfterWrite(
        undefined,
        { origin: 'conversions', match: { _id: new Types.ObjectId() } },
        // @ts-expect-error a forced apply would skip the index gate
        'apply',
      );
    }
    expect(forceApply).toEqual(expect.any(Function));
  });
});

describe('the runbook', () => {
  it('documents the switch, its dry-run and that only the literal 1 writes; .env.example leaves it blank', () => {
    const runbook = readFileSync(
      join(__dirname, '../../../../knowledge/delivery/kill-switches.md'),
      'utf8',
    );
    expect(runbook).toMatch(
      /`PAYOUT_RECORD_DUAL_WRITE_ENABLED`[^\n]*`dry-run`[^\n]*literal `1`/,
    );
    const example = readFileSync(join(__dirname, '../../.env.example'), 'utf8');
    expect(example).toMatch(/^# PAYOUT_RECORD_DUAL_WRITE_ENABLED=$/m);
  });
});

describe('payout-key lookups pick the keyed row', () => {
  it('given another payout first > the referral bonus record is the keyed row', async () => {
    const decoy = referralBonus({
      referral_bonus_payout_key: 'referral:bonus:v1:source:k-0',
      referral_bonus_source_conversion_id: 4241,
    });
    const row = referralBonus();
    const fake = fakePayoutRecordsDb({ conversions: [decoy, row] });

    await recordPayoutSource(
      fake.db as never,
      {
        origin: 'conversions',
        match: { referral_bonus_payout_key: 'referral:bonus:v1:source:k-1' },
      },
      { mode: 'apply', now: NOW },
    );

    expect(fake.records).toHaveLength(1);
    expect(fake.records[0]).toMatchObject({
      origin_id: row._id,
      origin_key: 'referral:bonus:v1:source:k-1',
      source_conversion_id: 4242,
    });
  });

  it('given another prize first > the quest prize record is the keyed row', async () => {
    const decoy = createReward({
      quest_payout_key: 'q-0',
      provider_account: 'legacy-quest',
    });
    const row = createReward({
      quest_payout_key: 'q-1',
      provider_account: 'legacy-quest',
    });
    const fake = fakePayoutRecordsDb({ conversions: [decoy, row] });

    await recordPayoutSource(
      fake.db as never,
      { origin: 'conversions', match: { quest_payout_key: 'q-1' } },
      { mode: 'apply', now: NOW },
    );

    expect(fake.records).toHaveLength(1);
    expect(fake.records[0]).toMatchObject({
      origin_id: row._id,
      origin_key: 'q-1',
      kind: 'quest_rank_prize',
    });
  });
});
