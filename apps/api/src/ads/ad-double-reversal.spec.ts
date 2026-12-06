import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';

import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';
import { pointLedgerKeyFilter } from 'src/point/point-ledger-idempotency';

import { MongoAdDoubleLedgerAdapter } from './ad-double-ledger.mongo.adapter';
import {
  adDoubleReversalLedgerKey,
  reverseQuestTaskAdDouble,
} from './ad-double-reversal';
import { doubleRewardLedgerKey } from './rewarded-ads-double';

/*
 * #4012: a reversed quest task reward takes its rewarded-ad double back. The
 * fake stands in for the two Point calls the helper makes. Filters arrive in
 * pointLedgerKeyFilter's { $eq, $type } shape and keyOf reads the key from it;
 * updateOne inserts $setOnInsert only when that key is free.
 */

const MEMBER = new Types.ObjectId('64b000000000000000000001');
const AWARD = `quest:65c000000000000000000003:task:task_alpha:user:${MEMBER.toHexString()}`;
const DOUBLE_KEY = doubleRewardLedgerKey(AWARD);
const REVERSAL_KEY = `${DOUBLE_KEY}:compensation`;

type Row = Record<string, unknown>;

function doubleRow(overrides: Row = {}): Row {
  return {
    user_id: MEMBER,
    conversion_id: 0,
    point: 30,
    type: 'add',
    action: 'quest_task_ad_double',
    idempotency_key: DOUBLE_KEY,
    ...overrides,
  };
}

/** The key a filter names: the `$eq` of pointLedgerKeyFilter, or a plain value. */
function keyOf(filter: { idempotency_key: unknown }): unknown {
  const key = filter.idempotency_key;
  return key !== null && typeof key === 'object'
    ? (key as { $eq: unknown }).$eq
    : key;
}

function fakePointModel(seed: Row[] = []) {
  const rows = [...seed];
  const lookup = (key: unknown) =>
    rows.find((row) => row.idempotency_key === key) ?? null;
  const findOne = jest.fn(async (filter: { idempotency_key: unknown }) =>
    lookup(keyOf(filter)),
  );
  const updateOne = jest.fn(
    async (
      filter: { idempotency_key: unknown },
      update: { $setOnInsert: Row },
      options: { upsert?: boolean } = {},
    ) => {
      if (lookup(keyOf(filter))) {
        return { matchedCount: 1, upsertedCount: 0 };
      }
      if (!options.upsert) return { matchedCount: 0, upsertedCount: 0 };
      rows.push({ ...update.$setOnInsert });
      return { matchedCount: 0, upsertedCount: 1 };
    },
  );
  return { rows, findOne, updateOne, model: { findOne, updateOne } as never };
}

describe('reverseQuestTaskAdDouble (#4012)', () => {
  it('keys the reversal under the double key with a :compensation suffix', () => {
    expect(adDoubleReversalLedgerKey(DOUBLE_KEY)).toBe(REVERSAL_KEY);
  });

  it('writes one remove row for an existing quest task double and reports its points', async () => {
    const fake = fakePointModel([doubleRow()]);

    await expect(
      reverseQuestTaskAdDouble({
        ledger: new MongoAdDoubleLedgerAdapter(fake.model),
        awardIdentity: AWARD,
      }),
    ).resolves.toEqual({ reversed: true, points: 30, created: true });
    expect(fake.rows).toHaveLength(2);
    expect(fake.rows[1]).toEqual({
      user_id: MEMBER,
      conversion_id: 0,
      point: 30,
      type: 'remove',
      action: 'quest_task_ad_double',
      idempotency_key: REVERSAL_KEY,
    });
  });

  it('writes no second row when called again, and returns the same result', async () => {
    const fake = fakePointModel([doubleRow()]);
    const input = {
      ledger: new MongoAdDoubleLedgerAdapter(fake.model),
      awardIdentity: AWARD,
    };

    await reverseQuestTaskAdDouble(input);
    await expect(reverseQuestTaskAdDouble(input)).resolves.toEqual({
      reversed: true,
      points: 30,
      created: false,
    });
    expect(fake.rows).toHaveLength(2);
  });

  it('writes nothing and reports nothing reversed when there is no double', async () => {
    const fake = fakePointModel();

    await expect(
      reverseQuestTaskAdDouble({
        ledger: new MongoAdDoubleLedgerAdapter(fake.model),
        awardIdentity: AWARD,
      }),
    ).resolves.toEqual({ reversed: false, points: 0, created: false });
    expect(fake.updateOne).not.toHaveBeenCalled();
    expect(fake.rows).toEqual([]);
  });

  it.each([
    ['another action', { action: 'quest_task_v2' }],
    ['type remove', { type: 'remove' }],
    ['zero points', { point: 0 }],
    ['a fractional point', { point: 1.5 }],
  ])(
    'writes nothing for a row at the double key with %s',
    async (_label, overrides) => {
      const fake = fakePointModel([doubleRow(overrides)]);

      await expect(
        reverseQuestTaskAdDouble({
          ledger: new MongoAdDoubleLedgerAdapter(fake.model),
          awardIdentity: AWARD,
        }),
      ).resolves.toEqual({ reversed: false, points: 0, created: false });
      expect(fake.updateOne).not.toHaveBeenCalled();
      expect(fake.rows).toHaveLength(1);
    },
  );

  it('throws when the reversal key is already bound to a different effect', async () => {
    const fake = fakePointModel([
      doubleRow(),
      doubleRow({ type: 'remove', point: 20, idempotency_key: REVERSAL_KEY }),
    ]);

    await expect(
      reverseQuestTaskAdDouble({
        ledger: new MongoAdDoubleLedgerAdapter(fake.model),
        awardIdentity: AWARD,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('without a session, a duplicate-key upsert reads back the concurrent winner and returns the reversal', async () => {
    const fake = fakePointModel([doubleRow()]);
    fake.updateOne.mockImplementationOnce(() => {
      fake.rows.push(
        doubleRow({ type: 'remove', idempotency_key: REVERSAL_KEY }),
      );
      return Promise.reject({ code: 11000 });
    });

    await expect(
      reverseQuestTaskAdDouble({
        ledger: new MongoAdDoubleLedgerAdapter(fake.model),
        awardIdentity: AWARD,
      }),
    ).resolves.toEqual({ reversed: true, points: 30, created: false });
    expect(fake.rows).toHaveLength(2);
  });

  it('with a session, a duplicate-key upsert rethrows and does not read back', async () => {
    const fake = fakePointModel([doubleRow()]);
    const session = {
      id: 'session-4012',
      transaction: { isActive: true },
    } as never;
    fake.updateOne.mockRejectedValueOnce({ code: 11000 });

    await expect(
      reverseQuestTaskAdDouble({
        ledger: new MongoAdDoubleLedgerAdapter(fake.model),
        awardIdentity: AWARD,
        tx: mongoTokenFor(session),
      }),
    ).rejects.toEqual({ code: 11000 });
    expect(fake.findOne).toHaveBeenCalledTimes(1);
  });

  it('rethrows a write error that is not a duplicate key', async () => {
    const fake = fakePointModel([doubleRow()]);
    fake.updateOne.mockImplementationOnce(async () => {
      throw new Error('write concern timeout');
    });

    await expect(
      reverseQuestTaskAdDouble({
        ledger: new MongoAdDoubleLedgerAdapter(fake.model),
        awardIdentity: AWARD,
      }),
    ).rejects.toThrow('write concern timeout');
  });

  it('passes the session to every call when one is given', async () => {
    const fake = fakePointModel([doubleRow()]);
    const session = {
      id: 'session-4012',
      transaction: { isActive: true },
    } as never;

    await reverseQuestTaskAdDouble({
      ledger: new MongoAdDoubleLedgerAdapter(fake.model),
      awardIdentity: AWARD,
      tx: mongoTokenFor(session),
    });

    expect(fake.findOne).toHaveBeenNthCalledWith(
      1,
      pointLedgerKeyFilter(DOUBLE_KEY),
      null,
      { session },
    );
    expect(fake.updateOne).toHaveBeenCalledWith(
      pointLedgerKeyFilter(REVERSAL_KEY),
      { $setOnInsert: expect.objectContaining({ type: 'remove' }) },
      { upsert: true, session },
    );
    expect(fake.findOne).toHaveBeenNthCalledWith(
      2,
      pointLedgerKeyFilter(REVERSAL_KEY),
      null,
      { session },
    );
  });

  it('reads and writes the double through pointLedgerKeyFilter, never a bare key', async () => {
    const fake = fakePointModel([doubleRow()]);

    await reverseQuestTaskAdDouble({
      ledger: new MongoAdDoubleLedgerAdapter(fake.model),
      awardIdentity: AWARD,
    });

    expect(fake.findOne.mock.calls.map(([filter]) => filter)).toEqual([
      pointLedgerKeyFilter(DOUBLE_KEY),
      pointLedgerKeyFilter(REVERSAL_KEY),
    ]);
    expect(fake.updateOne.mock.calls.map(([filter]) => filter)).toEqual([
      pointLedgerKeyFilter(REVERSAL_KEY),
    ]);
  });
});
