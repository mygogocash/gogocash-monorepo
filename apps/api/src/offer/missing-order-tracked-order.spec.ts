import { Types } from 'mongoose';

import {
  claimedOrderFilter,
  combinedTrackedOrderStatus,
  normalizeClaimOrderNumber,
  trackedOrderFilter,
  trackedOrderIdentity,
  trackedOrderStatus,
} from './missing-order-tracked-order';

/**
 * #3094 — the claim guard reads a conversion's order only through the
 * merchant-order identity (#3093): Shopee `adv_sub1` = `checkout_id |
 * order_id` plus a line key per conversion, Trip.com's booking id, and
 * `adv_sub2` for everyone else.
 */
const MEMBER = new Types.ObjectId('507f1f77bcf86cd799439011');
const ORDER = '260224GR68U4U3';

function shopeeLine(overrides: Record<string, unknown> = {}) {
  return {
    user_id: MEMBER,
    merchant_id: 101,
    offer_name: 'Shopee TH - CPS',
    conversion_id: 676970821,
    adv_sub1: `112233445566 | ${ORDER}`,
    adv_sub2: 'Popular phone case',
    conversion_status: 'approved',
    ...overrides,
  };
}

/** Answers a trackedOrderFilter the way Mongo would. */
function selects(
  filter: ReturnType<typeof trackedOrderFilter>,
  row: Record<string, unknown>,
): boolean {
  return (
    String(row.user_id) === String(filter.user_id) &&
    filter.$or.some((clause) => {
      const [field, { $regex, $options }] = Object.entries(clause)[0];
      const value = row[field];
      return (
        typeof value === 'string' && new RegExp($regex, $options).test(value)
      );
    })
  );
}

describe('normalizeClaimOrderNumber', () => {
  it('given a typed order number > then trims and upper-cases it', () => {
    expect(normalizeClaimOrderNumber('  260224gr68u4u3 ')).toBe(ORDER);
  });

  it('given full-width characters from a phone keyboard > then folds them with NFKC', () => {
    expect(normalizeClaimOrderNumber('２６０２２４ＧＲ６８')).toBe(
      '260224GR68',
    );
  });

  it.each([
    ['no digit', 'ABCDEF'],
    ['a product name', 'Popular phone case 2'],
    ['a date', '2026-06-24'],
    ['too short', 'A1'],
    ['too long', `9${'A'.repeat(64)}`],
    ['a NUL byte inside', '260224\u0000GR68U4U3'],
    ['a line break inside', '260224\nGR68U4U3'],
    ['a DEL character inside', '260224\u007fGR68U4U3'],
    ['the checkout | order pair itself', `112233 | ${ORDER}`],
  ])('given %s > then null, so no lookup is built from it', (_label, value) => {
    expect(normalizeClaimOrderNumber(value)).toBeNull();
  });

  it('given a non-string > then null', () => {
    expect(normalizeClaimOrderNumber(undefined)).toBeNull();
    expect(normalizeClaimOrderNumber(260224)).toBeNull();
  });
});

describe('trackedOrderIdentity (the merchant-order identity decides)', () => {
  it('given a Shopee line whose adv_sub1 order part is the claim > then it is the order, case-blind', () => {
    expect(
      trackedOrderIdentity(shopeeLine(), ORDER.toLowerCase()),
    ).toMatchObject({
      merchantId: 101,
      normalizedOrderId: ORDER,
      lineItemKey: '676970821',
      strategy: 'shopee_adv_sub1',
    });
  });

  it('given a Shopee line > then its checkout id is not the order', () => {
    expect(trackedOrderIdentity(shopeeLine(), '112233445566')).toBeNull();
  });

  it('given a Shopee line > then a sibling order of the same checkout is not this order', () => {
    expect(trackedOrderIdentity(shopeeLine(), '260224GR68ZZZZ')).toBeNull();
  });

  it('given a shop other than Shopee or Trip.com > then only adv_sub2 is its order', () => {
    const row = {
      user_id: MEMBER,
      merchant_id: 202,
      offer_name: 'Lazada TH',
      conversion_id: 1,
      adv_sub2: 'LZ12345678',
      adv_sub3: 'LZ99999999',
    };
    expect(trackedOrderIdentity(row, 'LZ12345678')?.strategy).toBe('adv_sub2');
    expect(trackedOrderIdentity(row, 'LZ99999999')).toBeNull();
  });

  it('given a Trip.com booking > then its booking id is the order, never its type label', () => {
    const row = {
      user_id: MEMBER,
      merchant_id: 303,
      offer_name: 'Trip.com TH',
      conversion_id: 2,
      adv_sub2: 'FlightInternate',
      adv_sub3: '1128123456789',
    };
    expect(trackedOrderIdentity(row, '1128123456789')?.strategy).toBe(
      'trip_booking',
    );
  });

  it('given a synthetic quest reward carrying the same text > then it is never an order', () => {
    expect(
      trackedOrderIdentity(
        { ...shopeeLine(), quest_synthetic_reward: true },
        ORDER,
      ),
    ).toBeNull();
  });
});

describe('trackedOrderFilter (narrowing only)', () => {
  it('scopes to the member first and looks in every adv_sub field', () => {
    const filter = trackedOrderFilter(MEMBER, ORDER);

    expect(Object.keys(filter)[0]).toBe('user_id');
    expect(String(filter.user_id)).toBe(MEMBER.toHexString());
    expect(filter.$or.map((clause) => Object.keys(clause)[0])).toEqual([
      'adv_sub1',
      'adv_sub2',
      'adv_sub3',
      'adv_sub4',
      'adv_sub5',
    ]);
  });

  it('selects every value the identity can read the order from', () => {
    const filter = trackedOrderFilter(MEMBER, ORDER);

    expect(selects(filter, shopeeLine())).toBe(true);
    expect(selects(filter, { user_id: MEMBER, adv_sub2: ` ${ORDER} ` })).toBe(
      true,
    );
    expect(
      selects(filter, {
        user_id: MEMBER,
        adv_sub3: ORDER.toLowerCase(),
      }),
    ).toBe(true);
  });

  it('skips longer ids, text around the order and other members', () => {
    const filter = trackedOrderFilter(MEMBER, ORDER);

    expect(selects(filter, { user_id: MEMBER, adv_sub2: `${ORDER}9` })).toBe(
      false,
    );
    expect(
      selects(filter, { user_id: MEMBER, adv_sub2: `Gift ${ORDER} box` }),
    ).toBe(false);
    expect(
      selects(filter, {
        ...shopeeLine(),
        user_id: new Types.ObjectId('507f1f77bcf86cd799439099'),
      }),
    ).toBe(false);
  });

  it('escapes the order number, so a dot is literal', () => {
    const filter = trackedOrderFilter(MEMBER, 'AB.12345');

    expect(selects(filter, { user_id: MEMBER, adv_sub2: 'AB.12345' })).toBe(
      true,
    );
    expect(selects(filter, { user_id: MEMBER, adv_sub2: 'ABX12345' })).toBe(
      false,
    );
  });
});

describe('claimedOrderFilter', () => {
  it('scopes to the member, skips rejected claims and matches the whole typed value', () => {
    const filter = claimedOrderFilter(MEMBER, '2604063ENPVNCS');

    expect(String(filter.user_id)).toBe(MEMBER.toHexString());
    expect(filter.status).toEqual({ $ne: 'rejected' });
    expect(filter).not.toHaveProperty('offer_id');
    const [{ order_id: pattern }] = filter.$or as [
      { order_id: { $regex: string; $options: string } },
    ];
    const regex = new RegExp(pattern.$regex, pattern.$options);
    expect(regex.test(' 2604063enpvncs ')).toBe(true);
    expect(regex.test('2604063ENPVNCS1')).toBe(false);
  });
});

describe('tracked order status', () => {
  it.each([
    ['approved', 'approved'],
    ['paid', 'approved'],
    [' Pending ', 'pending'],
    ['', 'pending'],
    ['quarantined', 'pending'],
    ['rejected', 'rejected'],
    ['cancelled', 'rejected'],
    ['reversed', 'rejected'],
    ['declined', 'rejected'],
  ])('reads %p as %s', (raw, expected) => {
    expect(trackedOrderStatus(raw)).toBe(expected);
  });

  it('combines the lines of one order: approved wins, then pending, else rejected', () => {
    expect(combinedTrackedOrderStatus(['rejected', 'paid'])).toBe('approved');
    expect(combinedTrackedOrderStatus(['rejected', 'pending'])).toBe('pending');
    expect(combinedTrackedOrderStatus(['cancelled', 'rejected'])).toBe(
      'rejected',
    );
    expect(combinedTrackedOrderStatus([])).toBe('pending');
  });
});
