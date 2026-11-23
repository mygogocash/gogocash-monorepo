import { Types } from 'mongoose';

import {
  MissingOrderPartnerRecordSync,
  decidePartnerRecord,
  partnerRecordSyncMode,
} from './missing-order-partner-record.sync';
import { MongoMissingOrdersAdapter } from './missing-orders.mongo.adapter';

const CLAIMANT = new Types.ObjectId('507f1f77bcf86cd799439011');
const OTHER_MEMBER = new Types.ObjectId('507f1f77bcf86cd799439099');
const NOW = new Date('2026-10-21T05:00:00.000Z');

function claim(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId('507f1f77bcf86cd799439010'),
    user_id: CLAIMANT,
    order_id: 'order-9',
    status: 'under_review',
    ...overrides,
  };
}

/** One Shopee order line as Involve reports it (#3093): order in adv_sub1. */
function shopeeLine(overrides: Record<string, unknown> = {}) {
  return {
    user_id: CLAIMANT,
    merchant_id: 101,
    conversion_id: 676970821,
    conversion_status: 'approved',
    offer_name: 'Shopee TH - CPS',
    adv_sub1: '112233445566 | ORDER-9',
    adv_sub2: 'Popular phone case',
    datetime_conversion: new Date('2026-09-24T10:00:00.000Z'),
    ...overrides,
  };
}

function chain(result: unknown) {
  const query: Record<string, jest.Mock> = {};
  for (const method of ['select', 'sort', 'limit', 'lean']) {
    query[method] = jest.fn(() => query);
  }
  query.exec = jest.fn(async () => result);
  return query;
}

/** The claimant-scoped conversion read, filtered like Mongo would. */
function conversionStore(rows: Record<string, unknown>[]) {
  return {
    find: jest.fn((filter: Record<string, any>) =>
      chain(
        rows.filter(
          (row) =>
            String(row.user_id) === String(filter.user_id) &&
            (filter.$or as Record<string, any>[]).some((clause) => {
              const [field, value] = Object.entries(clause)[0];
              return (
                typeof row[field] === 'string' &&
                new RegExp(value.$regex, value.$options).test(
                  row[field] as string,
                )
              );
            }),
        ),
      ),
    ),
  };
}

function claimStore(rows: Record<string, unknown>[]) {
  return {
    find: jest.fn(() => chain(rows)),
    updateOne: jest.fn(() => ({
      exec: jest.fn(async () => ({ matchedCount: 1, modifiedCount: 1 })),
    })),
  };
}

function makeSync(
  claims: Record<string, unknown>[],
  conversions: Record<string, unknown>[],
) {
  const claimModel = claimStore(claims);
  const conversionModel = conversionStore(conversions);
  // #6402 Part 34: the sync reads and writes through the port. The adapter is
  // the real one, over these same two stand-ins (the sync never reads a
  // programme, so its Offer model is a bare stand-in), so every `find`,
  // `select`, `sort`, `limit` and `updateOne` it sends is still checked below.
  const sync = new MissingOrderPartnerRecordSync(
    new MongoMissingOrdersAdapter(
      claimModel as never,
      {} as never,
      undefined,
      conversionModel as never,
    ),
  );
  return { sync, claimModel, conversionModel };
}

describe('partnerRecordSyncMode (#3115)', () => {
  it.each([
    ['1', 'apply'],
    ['dry-run', 'dry-run'],
    [undefined, 'off'],
    ['', 'off'],
    ['0', 'off'],
    ['true', 'off'],
    [' 1 ', 'off'],
  ])('given %p > then %s', (raw, mode) => {
    expect(partnerRecordSyncMode(raw)).toBe(mode);
  });
});

describe('decidePartnerRecord (#3115)', () => {
  it('given no partner record > then there is nothing to decide', () => {
    expect(decidePartnerRecord([])).toBeNull();
  });

  it('given an approved (or paid) order line > then the claim is Confirmed', () => {
    expect(
      decidePartnerRecord([
        { conversion_id: 2, conversion_status: 'rejected' },
        { conversion_id: 1, conversion_status: 'paid' },
      ]),
    ).toEqual({
      conversionIds: ['1', '2'],
      recordStatus: 'approved',
      outcome: 'approved',
      rejectionReason: null,
    });
  });

  it('given every order line rejected > then the claim is Rejected', () => {
    expect(
      decidePartnerRecord([
        { conversion_id: 7, conversion_status: 'reversed' },
      ]),
    ).toEqual({
      conversionIds: ['7'],
      recordStatus: 'rejected',
      outcome: 'rejected',
      rejectionReason: null,
    });
  });

  it('given a record still pending at the partner > then the claim waits', () => {
    expect(
      decidePartnerRecord([{ conversion_id: 7, conversion_status: 'pending' }]),
    ).toEqual({
      conversionIds: ['7'],
      recordStatus: 'pending',
      outcome: null,
      rejectionReason: null,
    });
  });

  it('given a rejected line whose shop note was sorted > then the claim carries the owner-worded reason', () => {
    expect(
      decidePartnerRecord([
        {
          conversion_id: 7,
          conversion_status: 'rejected',
          rejection_reason_type: 'shop_cant_find',
        },
      ])?.rejectionReason,
    ).toBe('no_matching_click');
  });

  it('given an approved claim > then no rejection reason, whatever the lines say', () => {
    expect(
      decidePartnerRecord([
        { conversion_id: 1, conversion_status: 'approved' },
        {
          conversion_id: 2,
          conversion_status: 'rejected',
          rejection_reason_type: 'cancelled_or_returned',
        },
      ])?.rejectionReason,
    ).toBeNull();
  });
});

describe('MissingOrderPartnerRecordSync (#3115)', () => {
  it('reads only claims still waiting for the partner', async () => {
    const { sync, claimModel } = makeSync([], []);

    await sync.run({ apply: true, now: NOW });

    expect(claimModel.find).toHaveBeenCalledWith({
      status: { $in: ['pending', 'under_review', 'investigating'] },
    });
  });

  it('given the claimant’s own approved record for the order > then the claim is Confirmed by the partner record', async () => {
    const { sync, claimModel } = makeSync([claim()], [shopeeLine()]);

    const result = await sync.run({ apply: true, now: NOW });

    expect(claimModel.updateOne).toHaveBeenCalledTimes(1);
    const [filter, update] = claimModel.updateOne.mock.calls[0] as unknown as [
      Record<string, unknown>,
      { $set: Record<string, unknown> },
    ];
    // Compare-and-set on the status read: a claim an admin moved meanwhile,
    // or one another tick already decided, is left alone.
    expect(filter).toEqual({ _id: claim()._id, status: 'under_review' });
    expect(update).toEqual({
      $set: {
        status: 'approved',
        resolved_at: NOW,
        resolved_by: 'partner_record',
        partner_record_status: 'approved',
        partner_record_conversion_ids: ['676970821'],
        partner_record_linked_at: NOW,
      },
    });
    // A claim never moves money: nothing but the claim's own fields.
    expect(JSON.stringify(update)).not.toMatch(
      /\$inc|wallet|cashback|point|payout/i,
    );
    expect(result).toMatchObject({
      checked: 1,
      linked: 1,
      confirmed: 1,
      rejected: 0,
    });
  });

  it('given the claimant’s own rejected record > then the claim is Rejected by the partner record', async () => {
    const { sync, claimModel } = makeSync(
      [claim()],
      [shopeeLine({ conversion_status: 'rejected' })],
    );

    const result = await sync.run({ apply: true, now: NOW });

    const update = (claimModel.updateOne.mock.calls[0] as unknown[])[1] as {
      $set: Record<string, unknown>;
    };
    expect(update.$set).toMatchObject({
      status: 'rejected',
      resolved_by: 'partner_record',
      partner_record_status: 'rejected',
    });
    expect(result).toMatchObject({ confirmed: 0, rejected: 1 });
  });

  it('given the claimant’s rejected record with a sorted reason > then the claim saves that reason for the member', async () => {
    const { sync, claimModel } = makeSync(
      [claim()],
      [
        shopeeLine({
          conversion_status: 'rejected',
          rejection_reason_type: 'cancelled_or_returned',
        }),
      ],
    );

    await sync.run({ apply: true, now: NOW });

    const update = (claimModel.updateOne.mock.calls[0] as unknown[])[1] as {
      $set: Record<string, unknown>;
    };
    expect(update.$set.rejection_reason_type).toBe('cancelled_or_returned');
  });

  it('given a record for the order tagged to another member > then it is never read or linked', async () => {
    const { sync, claimModel, conversionModel } = makeSync(
      [claim()],
      [shopeeLine({ user_id: OTHER_MEMBER })],
    );

    const result = await sync.run({ apply: true, now: NOW });

    const filter = conversionModel.find.mock.calls[0][0] as {
      user_id: Types.ObjectId;
    };
    expect(String(filter.user_id)).toBe(String(CLAIMANT));
    expect(claimModel.updateOne).not.toHaveBeenCalled();
    expect(result).toMatchObject({ checked: 1, linked: 0 });
  });

  it('given a conversion whose merchant order is another order > then it is not the partner record', async () => {
    // The typed number is this checkout's id, not its order (#3093).
    const { sync, claimModel } = makeSync(
      [claim({ order_id: '112233445566' })],
      [shopeeLine()],
    );

    await sync.run({ apply: true, now: NOW });

    expect(claimModel.updateOne).not.toHaveBeenCalled();
  });

  it('given a record still pending at the partner > then it is linked and the claim status stays as it is', async () => {
    const { sync, claimModel } = makeSync(
      [claim({ status: 'pending' })],
      [shopeeLine({ conversion_status: 'pending' })],
    );

    const result = await sync.run({ apply: true, now: NOW });

    expect(claimModel.updateOne).toHaveBeenCalledWith(
      { _id: claim()._id, status: 'pending' },
      {
        $set: {
          partner_record_status: 'pending',
          partner_record_conversion_ids: ['676970821'],
          partner_record_linked_at: NOW,
        },
      },
    );
    expect(result).toMatchObject({ linked: 1, confirmed: 0, rejected: 0 });
  });

  it('given a link already recorded and nothing new > then a retry writes nothing', async () => {
    const { sync, claimModel } = makeSync(
      [
        claim({
          partner_record_status: 'pending',
          partner_record_conversion_ids: ['676970821'],
          partner_record_linked_at: new Date('2026-10-20T05:00:00.000Z'),
        }),
      ],
      [shopeeLine({ conversion_status: 'pending' })],
    );

    const result = await sync.run({ apply: true, now: NOW });

    expect(claimModel.updateOne).not.toHaveBeenCalled();
    expect(result).toMatchObject({ checked: 1, linked: 0, unchanged: 1 });
  });

  it('given a link recorded earlier > then the first link time is kept when the partner answers', async () => {
    const { sync, claimModel } = makeSync(
      [
        claim({
          partner_record_status: 'pending',
          partner_record_conversion_ids: ['676970821'],
          partner_record_linked_at: new Date('2026-10-20T05:00:00.000Z'),
        }),
      ],
      [shopeeLine()],
    );

    await sync.run({ apply: true, now: NOW });

    const update = (claimModel.updateOne.mock.calls[0] as unknown[])[1] as {
      $set: Record<string, unknown>;
    };
    expect(update.$set).not.toHaveProperty('partner_record_linked_at');
    expect(update.$set.status).toBe('approved');
  });

  it('given dry-run > then it counts what would change and writes nothing', async () => {
    const { sync, claimModel } = makeSync([claim()], [shopeeLine()]);

    const result = await sync.run({ apply: false, now: NOW });

    expect(claimModel.updateOne).not.toHaveBeenCalled();
    expect(result).toMatchObject({ checked: 1, linked: 1, confirmed: 1 });
  });

  it('given a claim with no order number the partner could report > then it is skipped', async () => {
    const { sync, claimModel, conversionModel } = makeSync(
      [claim({ order_id: '  ' })],
      [shopeeLine()],
    );

    await sync.run({ apply: true, now: NOW });

    expect(conversionModel.find).not.toHaveBeenCalled();
    expect(claimModel.updateOne).not.toHaveBeenCalled();
  });

  it('given one claim fails to read > then the others are still decided', async () => {
    const { sync, claimModel, conversionModel } = makeSync(
      [claim({ _id: new Types.ObjectId() }), claim()],
      [shopeeLine()],
    );
    conversionModel.find
      .mockImplementationOnce(() => {
        throw new Error('read failed');
      })
      .mockImplementation(
        conversionStore([shopeeLine()]).find as unknown as () => never,
      );

    const result = await sync.run({ apply: true, now: NOW });

    expect(claimModel.updateOne).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ checked: 2, failed: 1, confirmed: 1 });
  });
});

describe('MissingOrderPartnerRecordSync reads through the port (#6402 Part 34)', () => {
  /**
   * A read that honours the sort and the limit it is given, as MongoDB does,
   * and keeps every call, so the cap and the line limit are pinned by what the
   * run answers and not only by the arguments.
   */
  function honouring(rows: Record<string, unknown>[]) {
    let key: string | null = null;
    let direction: 1 | -1 = 1;
    let cap = Number.POSITIVE_INFINITY;
    const query: Record<string, jest.Mock> = {};
    query.select = jest.fn(() => query);
    query.lean = jest.fn(() => query);
    query.sort = jest.fn((spec: Record<string, 1 | -1>) => {
      key = Object.keys(spec)[0];
      direction = spec[key];
      return query;
    });
    query.limit = jest.fn((count: number) => {
      cap = count;
      return query;
    });
    query.exec = jest.fn(async () => {
      const sorted = [...rows];
      if (key) {
        const at = (row: Record<string, unknown>) =>
          (row[key as string] as Date).getTime();
        sorted.sort((a, b) => (at(a) - at(b)) * direction);
      }
      return sorted.slice(0, cap);
    });
    return query;
  }

  it.each([
    [1001, true],
    [1000, false],
  ])(
    'given %i open claims > then it reads the oldest first, asks for the cap plus one, checks 1000 and reports capped %s',
    async (count, capped) => {
      const rows = Array.from({ length: count }, (_, index) =>
        claim({
          _id: new Types.ObjectId(),
          order_id: '  ',
          createdAt: new Date(Date.UTC(2026, 9, 1) + index * 1000),
        }),
      );
      const query = honouring(rows);
      const sync = new MissingOrderPartnerRecordSync(
        new MongoMissingOrdersAdapter(
          { find: jest.fn(() => query) } as never,
          {} as never,
          undefined,
          {} as never,
        ),
      );

      const result = await sync.run({ apply: false, now: NOW });

      expect(query.sort).toHaveBeenCalledWith({ createdAt: 1 });
      expect(query.limit).toHaveBeenCalledWith(1001);
      expect(result).toMatchObject({ checked: 1000, capped });
    },
  );

  it('given 21 lines of one order > then it reads the newest 20 and the claim links their ids', async () => {
    const lines = Array.from({ length: 21 }, (_, index) =>
      shopeeLine({
        conversion_id: 1000 + index,
        datetime_conversion: new Date(Date.UTC(2026, 8, 1) + index * 60_000),
      }),
    );
    const query = honouring(lines);
    const claimModel = claimStore([claim()]);
    const sync = new MissingOrderPartnerRecordSync(
      new MongoMissingOrdersAdapter(
        claimModel as never,
        {} as never,
        undefined,
        { find: jest.fn(() => query) } as never,
      ),
    );

    await sync.run({ apply: true, now: NOW });

    expect(query.sort).toHaveBeenCalledWith({ datetime_conversion: -1 });
    expect(query.limit).toHaveBeenCalledWith(20);
    const update = (claimModel.updateOne.mock.calls[0] as unknown[])[1] as {
      $set: Record<string, unknown>;
    };
    const ids = update.$set.partner_record_conversion_ids as string[];
    expect(ids).toHaveLength(20);
    expect(ids).toContain('1020');
    expect(ids).not.toContain('1000');
  });
});
