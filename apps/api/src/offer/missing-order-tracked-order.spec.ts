import { Types } from 'mongoose';

import {
  claimedOrderFilter,
  combinedTrackedOrderStatus,
  conversionCarriesOrderNumber,
  conversionOrderNumbers,
  matchedOrderField,
  normalizeClaimOrderNumber,
  trackedOrderFilter,
  trackedOrderFilters,
  trackedOrderStatus,
} from './missing-order-tracked-order';

/**
 * #3094 — the one reading of "this conversion is that order", shared by the
 * customer claim guard, the admin Submit guard and the admin partner stats.
 * Partners keep the shop's order number in one of adv_sub1..5, either as the
 * whole value or as one `|`-separated part (Shopee TH via Involve:
 * `checkout_id | order_id`).
 */
describe('normalizeClaimOrderNumber', () => {
  it('given a typed order number > then trims and upper-cases it', () => {
    expect(normalizeClaimOrderNumber('  260224gr68u4u3 ')).toBe(
      '260224GR68U4U3',
    );
  });

  it('given full-width characters from a phone keyboard > then folds them with NFKC', () => {
    expect(normalizeClaimOrderNumber('２６０２２４ＧＲ６８')).toBe(
      '260224GR68',
    );
  });

  it('given fewer than 6 characters > then refuses to match on it', () => {
    expect(normalizeClaimOrderNumber('12345')).toBeNull();
    expect(normalizeClaimOrderNumber('  ab1  ')).toBeNull();
  });

  it('given an absurdly long value > then refuses to build a lookup from it', () => {
    expect(normalizeClaimOrderNumber('A'.repeat(65))).toBeNull();
  });

  it('given a non-string > then returns null', () => {
    expect(normalizeClaimOrderNumber(undefined)).toBeNull();
    expect(normalizeClaimOrderNumber(260224)).toBeNull();
  });

  it.each([
    ['a NUL byte', '260224\u0000GR68U4U3'],
    ['a tab inside', '260224\tGR68U4U3'],
    ['a line break inside', '260224\nGR68U4U3'],
    ['an escape character', '260224\u001bGR68U4U3'],
    ['a DEL character', '260224\u007fGR68U4U3'],
    ['a C1 control', '260224\u0085GR68U4U3'],
  ])(
    'given %s > then returns null, so no regex is built from it',
    (_label, value) => {
      expect(normalizeClaimOrderNumber(value)).toBeNull();
    },
  );

  it('given whitespace control characters only at the ends > then trims them and keeps the order number', () => {
    expect(normalizeClaimOrderNumber('\t260224GR68U4U3\r\n')).toBe(
      '260224GR68U4U3',
    );
  });
});

describe('conversionOrderNumbers', () => {
  it('given a checkout | order value > then yields each part, trimmed and upper-cased', () => {
    expect(
      conversionOrderNumbers({ adv_sub1: '123456 | 260224gr68u4u3' }),
    ).toEqual(expect.arrayContaining(['123456', '260224GR68U4U3']));
  });

  it('given a plain order value in another field > then yields it', () => {
    expect(conversionOrderNumbers({ adv_sub2: '260224GR68U4U3' })).toEqual([
      '260224GR68U4U3',
    ]);
  });

  it('given empty and missing fields > then yields nothing for them', () => {
    expect(
      conversionOrderNumbers({ adv_sub1: '', adv_sub3: ' | ', adv_sub4: null }),
    ).toEqual([]);
  });
});

describe('matchedOrderField', () => {
  it('given the order as one part of adv_sub1 > then names adv_sub1', () => {
    expect(
      matchedOrderField(
        { adv_sub1: '99 | 260224gr68u4u3', adv_sub2: 'other' },
        '260224GR68U4U3',
      ),
    ).toBe('adv_sub1');
  });

  it('given the order as the whole adv_sub2 > then names adv_sub2', () => {
    expect(
      matchedOrderField(
        { adv_sub1: 'Gift 260224GR68U4U3 box', adv_sub2: '260224GR68U4U3' },
        '260224GR68U4U3',
      ),
    ).toBe('adv_sub2');
  });

  it('given no field carries the order > then null', () => {
    expect(
      matchedOrderField({ adv_sub3: '260224GR68U4U3X' }, '260224GR68U4U3'),
    ).toBeNull();
  });
});

describe('conversionCarriesOrderNumber', () => {
  it('given the order as one part of adv_sub1 > then matches', () => {
    expect(
      conversionCarriesOrderNumber(
        { adv_sub1: '99 | 260224GR68U4U3' },
        '260224GR68U4U3',
      ),
    ).toBe(true);
  });

  it('given a product name that merely contains the order number > then does not match', () => {
    expect(
      conversionCarriesOrderNumber(
        { adv_sub3: 'Gift box 260224GR68U4U3 edition' },
        '260224GR68U4U3',
      ),
    ).toBe(false);
  });
});

describe('trackedOrderFilter', () => {
  const userId = new Types.ObjectId('507f1f77bcf86cd799439011');

  function patternsOf(filter: ReturnType<typeof trackedOrderFilter>) {
    return filter.$or.map((clause) => {
      const [field, value] = Object.entries(clause)[0];
      return { field, regex: new RegExp(value.$regex, value.$options) };
    });
  }

  it('is always scoped to the claimant, so another member is never read', () => {
    const filter = trackedOrderFilter(userId, '260224GR68U4U3');

    expect(filter.user_id).toBe(userId);
    expect(patternsOf(filter).map(({ field }) => field)).toEqual([
      'adv_sub1',
      'adv_sub2',
      'adv_sub3',
      'adv_sub4',
      'adv_sub5',
    ]);
  });

  it.each([
    ['plain order number', '260224GR68U4U3', true],
    ['lower case from the partner', '260224gr68u4u3', true],
    ['checkout | order', '123456 | 260224GR68U4U3', true],
    ['order | checkout', '260224GR68U4U3|123456', true],
    ['order inside a product name', 'Gift 260224GR68U4U3 box', false],
    ['order as a prefix of a longer value', '260224GR68U4U3X', false],
    ['order as a suffix of a longer value', 'X260224GR68U4U3', false],
  ])('given %s > match is %s', (_label, stored, expected) => {
    const [{ regex }] = patternsOf(
      trackedOrderFilter(userId, '260224GR68U4U3'),
    );

    expect(regex.test(stored)).toBe(expected);
  });

  it('escapes the order number so regex syntax is matched literally', () => {
    const [{ regex }] = patternsOf(trackedOrderFilter(userId, 'ORD.1+2(3)'));

    expect(regex.test('ORD.1+2(3)')).toBe(true);
    expect(regex.test('ORDX1122233')).toBe(false);
  });

  it.each([
    ['the first order', '260224GR68U4U3', true],
    ['the second order as checkout | order', '55 | 26062512H5C9R3', true],
    ['an order nobody claimed', '2604063ENPVNCS', false],
    ['the first order inside other text', 'Gift 260224GR68U4U3 box', false],
  ])(
    'given several order numbers > %s (%p) > match is %s',
    (_label, stored, expected) => {
      const [{ regex }] = patternsOf(
        trackedOrderFilter(userId, ['260224GR68U4U3', '26062512H5C9R3']),
      );

      expect(regex.test(stored)).toBe(expected);
    },
  );
});

describe('trackedOrderFilters', () => {
  const userA = '507f1f77bcf86cd799439011';
  const userB = '507f1f77bcf86cd799439022';

  it('gives one filter per member, each scoped to that member alone', () => {
    const filters = trackedOrderFilters(
      new Map([
        [userA, ['260224GR68U4U3', '26062512H5C9R3']],
        [userB, ['2775771202253103481']],
      ]),
    );

    expect(filters.map((filter) => String(filter.user_id))).toEqual([
      userA,
      userB,
    ]);
    const [{ $or: aClauses }, { $or: bClauses }] = filters;
    const aRegex = new RegExp(aClauses[0].adv_sub1.$regex, 'i');
    const bRegex = new RegExp(bClauses[0].adv_sub1.$regex, 'i');
    expect(aRegex.test('26062512H5C9R3')).toBe(true);
    // Member A's filter never matches member B's order, and the reverse.
    expect(aRegex.test('2775771202253103481')).toBe(false);
    expect(bRegex.test('260224GR68U4U3')).toBe(false);
  });

  it('splits a member with many order numbers into several small patterns', () => {
    const orders = Array.from(
      { length: 120 },
      (_, index) => `ORDER${String(index).padStart(6, '0')}`,
    );

    const filters = trackedOrderFilters(new Map([[userA, orders]]));

    expect(filters).toHaveLength(3);
    for (const filter of filters) {
      expect(String(filter.user_id)).toBe(userA);
      expect(filter.$or[0].adv_sub1.$regex.length).toBeLessThan(4096);
    }
    const covered = orders.filter((order) =>
      filters.some((filter) =>
        new RegExp(filter.$or[0].adv_sub1.$regex, 'i').test(order),
      ),
    );
    expect(covered).toHaveLength(orders.length);
  });

  it('skips a member id that is not an ObjectId and a member with no order numbers', () => {
    expect(
      trackedOrderFilters(
        new Map([
          ['not-an-id', ['260224GR68U4U3']],
          [userB, []],
        ]),
      ),
    ).toEqual([]);
  });
});

describe('claimedOrderFilter', () => {
  const userId = new Types.ObjectId('507f1f77bcf86cd799439011');

  it('looks only at the claimant’s own open claims, under any shop programme', () => {
    const filter = claimedOrderFilter(userId, '2604063ENPVNCS');

    expect(filter.user_id).toBe(userId);
    expect(filter.status).toEqual({ $ne: 'rejected' });
    expect(filter).not.toHaveProperty('offer_id');
    expect(filter.$or.map((clause) => Object.keys(clause)[0])).toEqual([
      'order_id',
      'orderId',
    ]);
  });

  it.each([
    ['2604063ENPVNCS', true],
    [' 2604063enpvncs ', true],
    ['2604063ENPVNCS-2', false],
    ['X2604063ENPVNCS', false],
  ])('given a stored order %p > match is %s', (stored, expected) => {
    const clause = claimedOrderFilter(userId, '2604063ENPVNCS').$or[0]
      .order_id as { $regex: string; $options: string };

    expect(new RegExp(clause.$regex, clause.$options).test(stored)).toBe(
      expected,
    );
  });
});

describe('combinedTrackedOrderStatus', () => {
  it('given one item approved and one rejected > then the order is approved', () => {
    expect(combinedTrackedOrderStatus(['rejected', 'approved'])).toBe(
      'approved',
    );
  });

  it('given one item pending and one rejected > then the order is pending', () => {
    expect(combinedTrackedOrderStatus(['cancelled', 'pending'])).toBe(
      'pending',
    );
  });

  it('given every item rejected or cancelled > then the order is rejected', () => {
    expect(combinedTrackedOrderStatus(['rejected', 'cancelled'])).toBe(
      'rejected',
    );
  });
});

describe('trackedOrderStatus', () => {
  it.each([
    ['approved', 'approved'],
    ['paid', 'approved'],
    [' Paid ', 'approved'],
    ['pending', 'pending'],
    ['rejected', 'rejected'],
    ['cancelled', 'rejected'],
    ['reversed', 'rejected'],
    ['declined', 'rejected'],
    ['unmatched_attribution', 'pending'],
    [undefined, 'pending'],
  ])('maps %p to the closed set value %p', (raw, expected) => {
    expect(trackedOrderStatus(raw)).toBe(expected);
  });
});
