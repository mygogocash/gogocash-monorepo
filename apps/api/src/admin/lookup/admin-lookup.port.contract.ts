import { Types } from 'mongoose';

import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type { AdminCountrySet } from '../scope/admin-geo-scope';
import type { AdminLookupPort, AdminLookupRow } from './admin-lookup.port';

/**
 * The contract every `AdminLookupPort` adapter keeps (#6402 Part 6). The
 * in-memory models run it in CI (`admin-lookup.port.contract.fake.spec.ts`); a
 * real replica set runs it with `npm run test:mongo`
 * (`admin-lookup.port.contract.mongo.spec.ts`), which also pins what only
 * MongoDB has: the collection names, and that the hinted read fails, never
 * scans, when its index is missing. Data is synthetic.
 *
 * Every filter clause has a decoy that differs from a wanted row in that
 * clause alone. The market scope is read for every market a row can hold
 * against a set that holds the home market after another one, sets without
 * it, every market and none. Every read pins the exact keys of its rows, a
 * sorted read its order on rows whose ids rise against their times, and every
 * method rejects on a store that is down.
 */
type Row = Record<string, unknown>;
export type AdminLookupStoreKind = 'conversions' | 'payouts' | 'claims';

export interface AdminLookupContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): AdminLookupPort;
  /** Empties every store. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port. */
  store(kind: AdminLookupStoreKind, ...rows: Row[]): Promise<void>;
  /** A port whose every read fails, as a database that is down. */
  brokenPort(): AdminLookupPort;
  /**
   * False on PostgreSQL where `conversion_id_1` (`0006`) is unique, preventing
   * multiple `conversions` rows with the same `conversion_id`.
   */
  readonly supportsDuplicateConversionId?: boolean;
}

const MEMBER = 1;
const CONVERSION = 2;
const PAYOUT = 3;
const CLAIM = 4;

/** A fixed 24-hex id: `640206`, the kind, then the row number. */
const hexOf = (kind: number, n: number): string =>
  `640206${kind.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`;
const idOf = (kind: number, n: number) => new Types.ObjectId(hexOf(kind, n));
/** Noon in Bangkok on day `d` of November 2026: a larger `d` is newer. */
const day = (d: number) =>
  new Date(`2026-11-${String(d).padStart(2, '0')}T05:00:00.000Z`);

/** The fields each read asks for. A partner record's `_id` is not one. */
const CONVERSION_FIELDS = [
  'merchant_id',
  'offer_name',
  'adv_sub1',
  'adv_sub2',
  'adv_sub3',
  'adv_sub4',
  'adv_sub5',
  'conversion_id',
  'provider_conversion_id',
  'quest_synthetic_reward',
  'reward_idempotency_key',
  'quest_payout_key',
  'conversion_status',
  'datetime_conversion',
  'user_id',
  'market',
];
const PAYOUT_FIELDS = ['_id', 'user_id', 'status', 'market', 'createdAt'];
const CLAIM_FIELDS = [
  '_id',
  'user_id',
  'order_id',
  'orderId',
  'status',
  'createdAt',
  'offer_snapshot.name',
];

const ID_FIELDS = new Set(['_id', 'user_id']);

/**
 * What the port answers for a stored row: the asked fields the row holds (a
 * dotted field keeps its parent, emptied of the fields not asked for), with
 * an ObjectId id as its hex text.
 */
function answerOf(stored: Row, fields: readonly string[]): AdminLookupRow {
  const out: Row = {};
  for (const field of fields) {
    const [head, tail] = field.split('.');
    const value = stored[head];
    if (value === undefined) continue;
    if (tail === undefined) {
      out[head] =
        ID_FIELDS.has(head) && value instanceof Types.ObjectId
          ? value.toHexString()
          : value;
      continue;
    }
    if (value === null || typeof value !== 'object') continue;
    const parent = (out[head] ?? {}) as Row;
    const inner = (value as Row)[tail];
    if (inner !== undefined) parent[tail] = inner;
    out[head] = parent;
  }
  return out;
}

/** The keys a dotted field list gives a row: the parent of a dotted field. */
const topKeys = (fields: readonly string[]) => [
  ...new Set(fields.map((field) => field.split('.')[0])),
];

// ---- rows --------------------------------------------------------------------------

/** A partner record of member 1 in Thailand, dated day `n`, keyed `ORD-n`. */
const conversion = (n: number, over: Row = {}): Row => ({
  _id: idOf(CONVERSION, n),
  conversion_id: 640206000 + n,
  user_id: idOf(MEMBER, 1),
  market: 'TH',
  merchant_id: 9100 + n,
  offer_name: 'Synthetic Shop',
  adv_sub2: `ORD-${n}`,
  conversion_status: 'approved',
  datetime_conversion: day(n),
  order_number_keys: [`ORD-${n}`],
  // Never asked for.
  payout_amount: 12.5,
  ...over,
});

/** A payout of member 1 in Thailand, made on day `n`. */
const payout = (n: number, over: Row = {}): Row => ({
  _id: idOf(PAYOUT, n),
  user_id: idOf(MEMBER, 1),
  status: 'paid',
  market: 'TH',
  createdAt: day(n),
  // Never asked for.
  amount_net: 97,
  account_number: 'synthetic-account',
  ...over,
});

/** A claim of member 1, filed on day `n`. */
const claim = (n: number, over: Row = {}): Row => ({
  _id: idOf(CLAIM, n),
  user_id: idOf(MEMBER, 1),
  order_id: `CLM-${n}`,
  status: 'pending',
  createdAt: day(n),
  offer_snapshot: { name: 'Synthetic Shop', logo: 'synthetic.png' },
  // Never asked for.
  admin_note: 'synthetic note',
  ...over,
});

/** The five markets a scoped row can hold: two named, one other, null, none. */
const MARKETS: Array<[string, Row]> = [
  ['TH', { market: 'TH' }],
  ['VN', { market: 'VN' }],
  ['SG', { market: 'SG' }],
  ['null', { market: null }],
  ['none', { market: undefined }],
];

/** Which of the five each scope keeps. */
const SCOPES: Array<[string, AdminCountrySet, string[]]> = [
  ['every market', 'all', ['TH', 'VN', 'SG', 'null', 'none']],
  [
    'Vietnam then Thailand (the home market after another one)',
    ['VN', 'TH'],
    ['TH', 'VN', 'null', 'none'],
  ],
  ['Vietnam alone (no home market)', ['VN'], ['VN']],
  ['Singapore and Vietnam', ['SG', 'VN'], ['VN', 'SG']],
  ['no market at all', [], []],
];

/** A stored row without its `undefined` fields: "no such field" stores none. */
const clean = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

export function describeAdminLookupPortContract(
  name: string,
  harness: () => AdminLookupContractHarness,
): void {
  describe(`AdminLookupPort contract: ${name}`, () => {
    let h: AdminLookupContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const store = (kind: AdminLookupStoreKind, ...rows: Row[]) =>
      h.store(kind, ...rows.map(clean));

    const conversionsOf = (...rows: Row[]) =>
      rows.map((row) => answerOf(clean(row), CONVERSION_FIELDS));
    const payoutsOf = (...rows: Row[]) =>
      rows.map((row) => answerOf(clean(row), PAYOUT_FIELDS));
    const claimsOf = (...rows: Row[]) =>
      rows.map((row) => answerOf(clean(row), CLAIM_FIELDS));

    /** Every projected field of a partner record, and some never asked for. */
    const fullConversion = (n: number, over: Row = {}): Row =>
      conversion(n, {
        adv_sub1: `CHK-${n}|SHP-${n}`,
        adv_sub3: 'synthetic-product',
        adv_sub4: 'synthetic-4',
        adv_sub5: 'synthetic-5',
        provider_conversion_id: `synthetic-provider-${n}`,
        quest_synthetic_reward: false,
        reward_idempotency_key: '',
        quest_payout_key: '',
        source: 'involve',
        provider_account: `synthetic-account-${n}`,
        tap_id: idOf(MEMBER, 9),
        ...over,
      });

    describe('findConversionsById', () => {
      it('finds the record whose conversion_id is the number, and no other', async () => {
        await store('conversions', conversion(1), conversion(2));
        await expect(
          h.port().findConversionsById('640206001', 'all', 11),
        ).resolves.toStrictEqual(conversionsOf(conversion(1)));
      });

      it('does not find a record whose conversion_id is stored as text', async () => {
        await store(
          'conversions',
          conversion(3, { conversion_id: '640206003' }),
        );
        await expect(
          h.port().findConversionsById('640206003', 'all', 11),
        ).resolves.toStrictEqual([]);
      });

      it('answers plain rows: the asked fields as stored, the member id as text, no _id and nothing unasked', async () => {
        const full = fullConversion(4);
        await store('conversions', full);
        const [row] = await h
          .port()
          .findConversionsById('640206004', 'all', 11);
        expectExactPortRow(row, CONVERSION_FIELDS);
        expect(row).toStrictEqual(conversionsOf(full)[0]);
        expect(row.user_id).toBe(hexOf(MEMBER, 1));
      });

      it('keeps a member id stored as text as that text', async () => {
        const legacy = conversion(5, { user_id: 'not-an-id' });
        await store('conversions', legacy);
        await expect(
          h.port().findConversionsById('640206005', 'all', 11),
        ).resolves.toStrictEqual(conversionsOf(legacy));
      });

      it('answers the newest records first by their order time, not by their ids', async () => {
        if (h.supportsDuplicateConversionId === false) return;
        const same = (n: number, d: number) =>
          conversion(n, {
            conversion_id: 640206900,
            datetime_conversion: day(d),
          });
        await store('conversions', same(6, 5), same(7, 9), same(8, 7));
        await expect(
          h.port().findConversionsById('640206900', 'all', 11),
        ).resolves.toStrictEqual(
          conversionsOf(same(7, 9), same(8, 7), same(6, 5)),
        );
      });

      it('answers at most the limit, the newest ones', async () => {
        if (h.supportsDuplicateConversionId === false) return;
        const same = (n: number, d: number) =>
          conversion(n, {
            conversion_id: 640206901,
            datetime_conversion: day(d),
          });
        await store('conversions', same(9, 5), same(10, 9), same(11, 7));
        await expect(
          h.port().findConversionsById('640206901', 'all', 2),
        ).resolves.toStrictEqual(conversionsOf(same(10, 9), same(11, 7)));
      });

      it('rejects on a store that is down, never answers no record', async () => {
        await expect(
          h.brokenPort().findConversionsById('640206001', 'all', 11),
        ).rejects.toBeInstanceOf(Error);
      });
    });

    describe('findConversionsByOrderKey', () => {
      it('finds the records whose order-number keys hold the key, and no other', async () => {
        await store(
          'conversions',
          conversion(1, { order_number_keys: ['CHK-1', 'ORD-1'] }),
          conversion(2),
        );
        await expect(
          h.port().findConversionsByOrderKey('ORD-1', 'all', 11),
        ).resolves.toStrictEqual(
          conversionsOf(
            conversion(1, { order_number_keys: ['CHK-1', 'ORD-1'] }),
          ),
        );
      });

      it('matches the key whole and in its case, never in another case or inside a longer key', async () => {
        await store(
          'conversions',
          conversion(3, { order_number_keys: ['ord-1'] }),
          conversion(4, { order_number_keys: ['ORD-11'] }),
          conversion(5, { order_number_keys: ['XORD-1'] }),
          conversion(6, { order_number_keys: [] }),
        );
        await expect(
          h.port().findConversionsByOrderKey('ORD-1', 'all', 11),
        ).resolves.toStrictEqual([]);
      });

      it('answers plain rows: the asked fields as stored, the member id as text, no _id and nothing unasked', async () => {
        const full = fullConversion(7, { order_number_keys: ['ORD-77'] });
        await store('conversions', full);
        const [row] = await h
          .port()
          .findConversionsByOrderKey('ORD-77', 'all', 11);
        expectExactPortRow(row, CONVERSION_FIELDS);
        expect(row).toStrictEqual(conversionsOf(full)[0]);
      });

      it('answers the newest records first by their order time, not by their ids', async () => {
        const keyed = (n: number, d: number) =>
          conversion(n, {
            order_number_keys: ['ORD-SAME'],
            datetime_conversion: day(d),
          });
        await store('conversions', keyed(8, 5), keyed(9, 9), keyed(10, 7));
        await expect(
          h.port().findConversionsByOrderKey('ORD-SAME', 'all', 11),
        ).resolves.toStrictEqual(
          conversionsOf(keyed(9, 9), keyed(10, 7), keyed(8, 5)),
        );
      });

      it('answers at most the limit, the newest ones', async () => {
        const keyed = (n: number, d: number) =>
          conversion(n, {
            order_number_keys: ['ORD-CAP'],
            datetime_conversion: day(d),
          });
        await store('conversions', keyed(11, 5), keyed(12, 9), keyed(13, 7));
        await expect(
          h.port().findConversionsByOrderKey('ORD-CAP', 'all', 2),
        ).resolves.toStrictEqual(conversionsOf(keyed(12, 9), keyed(13, 7)));
      });

      it('rejects on a store that is down, never answers no record', async () => {
        await expect(
          h.brokenPort().findConversionsByOrderKey('ORD-1', 'all', 11),
        ).rejects.toBeInstanceOf(Error);
      });
    });

    describe('findPayoutById', () => {
      it('finds the payout with the id, and no other', async () => {
        await store('payouts', payout(1), payout(2));
        await expect(
          h.port().findPayoutById(hexOf(PAYOUT, 1), 'all'),
        ).resolves.toStrictEqual(payoutsOf(payout(1)));
      });

      it('finds the payout by its id typed in capitals, and answers the id in lower case', async () => {
        await store('payouts', payout(0xabc));
        const rows = await h
          .port()
          .findPayoutById(hexOf(PAYOUT, 0xabc).toUpperCase(), 'all');
        expect(rows.map((row) => row._id)).toEqual([hexOf(PAYOUT, 0xabc)]);
      });

      it('answers plain rows: the asked fields as stored, the ids as text, nothing unasked', async () => {
        await store('payouts', payout(3));
        const [row] = await h.port().findPayoutById(hexOf(PAYOUT, 3), 'all');
        expectExactPortRow(row, PAYOUT_FIELDS);
        expect(row).toStrictEqual(payoutsOf(payout(3))[0]);
        expect(row.user_id).toBe(hexOf(MEMBER, 1));
      });

      it('keeps a member id stored as text as that text', async () => {
        const legacy = payout(4, { user_id: 'not-an-id' });
        await store('payouts', legacy);
        await expect(
          h.port().findPayoutById(hexOf(PAYOUT, 4), 'all'),
        ).resolves.toStrictEqual(payoutsOf(legacy));
      });

      it('answers no row for an id no payout has', async () => {
        await store('payouts', payout(5));
        await expect(
          h.port().findPayoutById(hexOf(PAYOUT, 6), 'all'),
        ).resolves.toStrictEqual([]);
      });

      it('rejects on a store that is down, never answers no payout', async () => {
        await expect(
          h.brokenPort().findPayoutById(hexOf(PAYOUT, 1), 'all'),
        ).rejects.toBeInstanceOf(Error);
      });
    });

    describe('findClaimById', () => {
      it('finds the claim with the id, and no other', async () => {
        await store('claims', claim(1), claim(2));
        await expect(
          h.port().findClaimById(hexOf(CLAIM, 1)),
        ).resolves.toStrictEqual(claimsOf(claim(1)));
      });

      it('finds the claim by its id typed in capitals, and answers the id in lower case', async () => {
        await store('claims', claim(0xabc));
        const rows = await h
          .port()
          .findClaimById(hexOf(CLAIM, 0xabc).toUpperCase());
        expect(rows.map((row) => row._id)).toEqual([hexOf(CLAIM, 0xabc)]);
      });

      it('answers plain rows: the asked fields, the ids as text, the shop snapshot cut to its name', async () => {
        const full = claim(3, {
          orderId: 'LEGACY-3',
          offer_snapshot: {
            name: 'Synthetic Shop',
            logo: 'synthetic.png',
            commission: 7,
          },
        });
        await store('claims', full);
        const [row] = await h.port().findClaimById(hexOf(CLAIM, 3));
        expectExactPortRow(row, topKeys(CLAIM_FIELDS));
        expect(row).toStrictEqual(claimsOf(full)[0]);
        expect(row.offer_snapshot).toStrictEqual({ name: 'Synthetic Shop' });
      });

      it('keeps an emptied shop snapshot, and a member id stored as text as that text', async () => {
        const legacy = claim(4, {
          user_id: 'not-an-id',
          offer_snapshot: { logo: 'synthetic.png' },
        });
        await store('claims', legacy);
        const rows = await h.port().findClaimById(hexOf(CLAIM, 4));
        expect(rows).toStrictEqual(claimsOf(legacy));
        expect(rows[0].offer_snapshot).toStrictEqual({});
      });

      it('answers no row for an id no claim has', async () => {
        await store('claims', claim(5));
        await expect(
          h.port().findClaimById(hexOf(CLAIM, 6)),
        ).resolves.toStrictEqual([]);
      });

      it('rejects on a store that is down, never answers no claim', async () => {
        await expect(
          h.brokenPort().findClaimById(hexOf(CLAIM, 1)),
        ).rejects.toBeInstanceOf(Error);
      });
    });

    describe('the market scope of the partner records and payouts', () => {
      const READS: Array<
        [
          string,
          AdminLookupStoreKind,
          (n: number, market: Row) => Row,
          (
            port: AdminLookupPort,
            set: AdminCountrySet,
          ) => Promise<AdminLookupRow[]>,
          (...rows: Row[]) => AdminLookupRow[],
        ]
      > = [
        [
          'findConversionsById',
          'conversions',
          (n, market) => conversion(n, { conversion_id: 640206950, ...market }),
          (port, set) => port.findConversionsById('640206950', set, 11),
          conversionsOf,
        ],
        [
          'findConversionsByOrderKey',
          'conversions',
          (n, market) =>
            conversion(n, { order_number_keys: ['ORD-SCOPE'], ...market }),
          (port, set) => port.findConversionsByOrderKey('ORD-SCOPE', set, 11),
          conversionsOf,
        ],
      ];

      for (const [method, kind, row, read, answer] of READS) {
        for (const [scope, set, kept] of SCOPES) {
          it(`${method} keeps the ${kept.length} market(s) ${kept.join(', ') || '(none)'} for ${scope}`, async () => {
            if (
              method === 'findConversionsById' &&
              h.supportsDuplicateConversionId === false
            ) {
              for (const [index, [label, market]] of MARKETS.entries()) {
                await h.reset();
                const convId = 640206950 + index;
                const stored = conversion(20 + index, {
                  conversion_id: convId,
                  ...market,
                });
                await store('conversions', stored);
                await expect(
                  h.port().findConversionsById(String(convId), set, 11),
                ).resolves.toStrictEqual(
                  kept.includes(label) ? conversionsOf(stored) : [],
                );
              }
              return;
            }
            // One row per market, each a day newer than the one before.
            const rows = MARKETS.map(([, market], index) =>
              row(20 + index, market),
            );
            await store(kind, ...rows);
            const expected = MARKETS.map(
              ([label], index) => [label, rows[index]] as const,
            )
              .filter(([label]) => kept.includes(label))
              .map(([, stored]) => stored)
              .reverse();
            await expect(read(h.port(), set)).resolves.toStrictEqual(
              answer(...expected),
            );
          });
        }
      }

      for (const [scope, set, kept] of SCOPES) {
        for (const [label, market] of MARKETS) {
          const shown = kept.includes(label);
          it(`findPayoutById ${shown ? 'finds' : 'does not find'} a payout of market ${label} for ${scope}`, async () => {
            const stored = payout(30, market);
            await store('payouts', stored);
            await expect(
              h.port().findPayoutById(hexOf(PAYOUT, 30), set),
            ).resolves.toStrictEqual(shown ? payoutsOf(stored) : []);
          });
        }
      }
    });
  });
}
