import { orderNumberKeysOf } from 'src/admin/rewards/compensation-order';
import {
  normalizeClaimOrderNumber,
  trackedOrderIdentity,
} from 'src/offer/missing-order-tracked-order';
import { readMerchantOrder } from 'src/quest-task-engine/merchant-order-claim';

type Row = Record<string, unknown>;

/**
 * #3132, the contract step. The universal search reads a partner record by its
 * order number through the stored `order_number_keys`, and follows a claim on
 * the number to the claimant's own records (the claim trace, #3094) only when
 * the key read did not show the claimant a record of it. The trace returns a
 * record only when `trackedOrderIdentity(row, N)` holds for the claim's number N.
 *
 * Skipping the trace loses no record while two things stay true, and this file
 * pins both on the readers themselves (the stored keys are `orderNumberKeysOf`
 * of the row, as the ingest and the backfill write them):
 *
 * 1. every N the trace could return a row for is on that row's key list;
 * 2. a row whose key list is empty (the 94 rows the 13 Nov backfill left with
 *    `order_number_keys: []`) is a row the trace could never return.
 *
 * Both hold for a list written from the row as stored. A write that keys a row
 * from a read taken before another write of it landed can leave the list stale
 * (#6299 review M2); the readers cannot show that, which is why the trace stays
 * for a claim the key did not answer (universal-search.service.spec.ts).
 *
 * The case table is the shapes the merchant-order reader knows (#3093): a plain
 * programme, a Shopee `checkout|order` pair, a Trip.com booking, a line-item
 * programme, and the rows that name no order at all.
 */
const NOT_AN_ORDER = 'NOPE-0000';

/** Every number a claim could carry that this row could be asked about. */
function candidateNumbers(row: Row): string[] {
  const numbers = new Set<string>([NOT_AN_ORDER]);
  for (const value of Object.values(row)) {
    if (typeof value !== 'string' && typeof value !== 'number') continue;
    for (const part of String(value).split('|')) {
      const number = normalizeClaimOrderNumber(part);
      if (number) numbers.add(number);
    }
  }
  return [...numbers];
}

/** The full-width form of printable ASCII (U+0021 to U+007E map by + 0xFEE0). */
function fullWidth(ascii: string): string {
  return [...ascii]
    .map((char) => String.fromCharCode(char.charCodeAt(0) + 0xfee0))
    .join('');
}

type Case = {
  name: string;
  row: Row;
  /** Whether the trace finds this row for some claim number at all. */
  traceFinds: boolean;
  /** Whether the row's key list is empty (what the backfill wrote for 94 rows). */
  emptyList: boolean;
};

const CASES: Case[] = [
  {
    name: 'a plain programme: the order is adv_sub2',
    row: {
      conversion_id: 763322654,
      offer_name: 'Lazada TH',
      merchant_id: 42,
      adv_sub2: 'LZD-555',
    },
    traceFinds: true,
    emptyList: false,
  },
  {
    name: 'an order number stored in lower case',
    row: {
      conversion_id: 763322655,
      offer_name: 'Lazada TH',
      merchant_id: 42,
      adv_sub2: 'lzd-555',
    },
    traceFinds: true,
    emptyList: false,
  },
  {
    name: 'an order number stored in full-width characters',
    row: {
      conversion_id: 763322656,
      offer_name: 'Lazada TH',
      merchant_id: 42,
      // Full-width LZD-555, as a phone keyboard types it; NFKC folds it back.
      adv_sub2: fullWidth('LZD-555'),
    },
    traceFinds: true,
    emptyList: false,
  },
  {
    name: 'a Shopee order: the trace reads the second part of adv_sub1; the list holds the checkout id too',
    row: {
      conversion_id: 9100000001,
      offer_name: 'Shopee TH',
      merchant_id: 7,
      adv_sub1: '9900112233|SPE-7001',
      adv_sub2: 'Cotton shirt',
    },
    traceFinds: true,
    emptyList: false,
  },
  {
    name: 'a Shopee row without the pair falls back to adv_sub2',
    row: {
      conversion_id: 9100000002,
      offer_name: 'Shopee TH',
      merchant_id: 7,
      adv_sub1: 'checkout-only',
      adv_sub2: 'SPE-7002',
    },
    traceFinds: true,
    emptyList: false,
  },
  {
    name: 'a Trip.com booking: the id, never the booking type',
    row: {
      conversion_id: 9100000003,
      offer_name: 'Trip.com',
      merchant_id: 9,
      adv_sub2: 'hotel',
      adv_sub3: 'TRIP-5566',
    },
    traceFinds: true,
    emptyList: false,
  },
  {
    name: 'a line-item programme: adv_sub2 with a product line',
    row: {
      conversion_id: 9100000004,
      offer_name: "Lotus's TH - CPS",
      merchant_id: 103606,
      adv_sub2: 'LTS-1001',
      adv_sub3: 'sku-77',
    },
    traceFinds: true,
    emptyList: false,
  },
  {
    // The trace refuses a row with no merchant id; the key builder does not.
    // So here the key finds a record the trace never could.
    name: 'a row with no merchant id: the key holds it, the trace refuses it',
    row: {
      conversion_id: 9100000005,
      offer_name: 'Lazada TH',
      adv_sub2: 'LZD-556',
    },
    traceFinds: false,
    emptyList: false,
  },
  {
    name: 'a quest reward names no order',
    row: {
      conversion_id: 9100000006,
      offer_name: 'reward_conversion_quest',
      merchant_id: 42,
      adv_sub1: '2026-10-01 - 2026-10-31',
      adv_sub2: 'Reward Quest 2026-10-01 - 2026-10-31',
      adv_sub3: '6740a1b2c3d4e5f6a7b8c9d0',
      adv_sub5: '1',
      quest_synthetic_reward: true,
    },
    traceFinds: false,
    emptyList: true,
  },
  {
    name: 'no adv_sub value at all',
    row: {
      conversion_id: 9100000007,
      offer_name: 'Lazada TH',
      merchant_id: 42,
    },
    traceFinds: false,
    emptyList: true,
  },
  {
    name: 'adv_sub2 is a product name, not an order',
    row: {
      conversion_id: 9100000008,
      offer_name: 'Lazada TH',
      merchant_id: 42,
      adv_sub2: 'Blue shirt size M',
    },
    traceFinds: false,
    emptyList: true,
  },
  {
    name: 'adv_sub2 is a date',
    row: {
      conversion_id: 9100000009,
      offer_name: 'Lazada TH',
      merchant_id: 42,
      adv_sub2: '2026-10-28',
    },
    traceFinds: false,
    emptyList: true,
  },
  {
    name: 'adv_sub2 is too short to be an order number',
    row: {
      conversion_id: 9100000010,
      offer_name: 'Lazada TH',
      merchant_id: 42,
      adv_sub2: 'AB1',
    },
    traceFinds: false,
    emptyList: true,
  },
  {
    name: 'adv_sub2 is a number, not text',
    row: {
      conversion_id: 9100000011,
      offer_name: 'Lazada TH',
      merchant_id: 42,
      adv_sub2: 123456789,
    },
    traceFinds: false,
    emptyList: true,
  },
];

describe('the order key holds every record the claim trace could return (#3132 contract)', () => {
  it.each(CASES)('$name', ({ row, traceFinds, emptyList }) => {
    const keys = orderNumberKeysOf(row);
    const found = candidateNumbers(row).filter(
      (number) => trackedOrderIdentity(row, number) !== null,
    );

    // 1. The point of the contract: each number the trace would have returned
    // this row for is a key the key read matches.
    for (const number of found) expect(keys).toContain(number);

    // The case says whether the trace finds the row at all, so a case that
    // stopped exercising the trace cannot pass on an empty loop.
    expect(found.length > 0).toBe(traceFinds);
    expect(keys.length === 0).toBe(emptyList);

    // 2. A row with an empty list (the 94 the backfill wrote) is never found
    // by the trace either, so dropping the trace changes nothing for it.
    if (emptyList) expect(found).toEqual([]);
  });

  it('never returns a row for a number it does not name', () => {
    for (const { row } of CASES) {
      expect(trackedOrderIdentity(row, NOT_AN_ORDER)).toBeNull();
      expect(orderNumberKeysOf(row)).not.toContain(NOT_AN_ORDER);
    }
  });

  // #6299 review M1: the list is the compensation hold's, wider than the
  // order. The search therefore keeps a key-read record only for the number
  // the reader names ("a value that is a key but not the order" in
  // universal-search.service.spec.ts).
  it('holds a Shopee checkout id and shop id, which the reader never names as the order', () => {
    const row: Row = {
      conversion_id: 9100000012,
      offer_name: 'Shopee TH',
      merchant_id: 7,
      adv_sub1: '9900112233|SPE-7001',
      adv_sub5: '88001234|PREFERRED_CB|ORDERED_IN_DIFFERENT_SHOP',
    };

    expect(orderNumberKeysOf(row)).toEqual(
      expect.arrayContaining(['SPE-7001', '9900112233', '88001234']),
    );
    expect(readMerchantOrder(row)?.normalizedOrderId).toBe('SPE-7001');
    expect(trackedOrderIdentity(row, '9900112233')).toBeNull();
    expect(trackedOrderIdentity(row, '88001234')).toBeNull();
  });
});
