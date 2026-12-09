import { Types } from 'mongoose';

import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type { AdminCountrySet } from '../scope/admin-geo-scope';
import type {
  UniversalSearchPort,
  UniversalSearchRow,
} from './universal-search.port';

/**
 * The contract every `UniversalSearchPort` adapter keeps (#6402 Part 8). The
 * fake store runs it in CI (`universal-search.port.contract.fake.spec.ts`); a
 * real replica set runs it with `npm run test:mongo`
 * (`universal-search.port.contract.mongo.spec.ts`), which also pins what only
 * MongoDB has: the collection names and the two hinted indexes. Data is
 * synthetic.
 *
 * Every filter clause has a decoy that differs from a wanted row in that
 * clause alone, every `$in` element and `$or` branch has a row that matches
 * through it alone, the market scope is read for a set that holds the home
 * market after another one and for sets without it, every read pins the
 * exact keys of its rows, its order and its limit, and every method rejects
 * on a store that is down.
 */
export type StoreKind =
  'conversions' | 'claims' | 'taps' | 'payouts' | 'compensations';

type Row = Record<string, unknown>;

export interface UniversalSearchContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): UniversalSearchPort;
  /** Empties every store. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port. */
  store(kind: StoreKind, ...rows: Row[]): Promise<void>;
  /** A port whose every read fails, as a database that is down. */
  brokenPort(): UniversalSearchPort;
  /** False when `conversions.conversion_id` enforces a unique constraint (Postgres `0006` `conversion_id_1`). */
  supportsDuplicateConversionId?: boolean;
}

const MEMBER = 1;
const CONVERSION = 2;
const CLAIM = 3;
const TAP = 4;
const PAYOUT = 5;
const COMPENSATION = 6;

/** A fixed 24-hex id: `640208`, the kind, then the row number. */
const hexOf = (kind: number, n: number): string =>
  `640208${kind.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`;
const idOf = (kind: number, n: number) => new Types.ObjectId(hexOf(kind, n));
const memberHex = (n: number) => hexOf(MEMBER, n);
/** Noon in Bangkok on day `d` of November 2026: a larger `d` is newer. */
const day = (d: number) =>
  new Date(`2026-11-${String(d).padStart(2, '0')}T05:00:00.000Z`);

/** The fields each read asks for (`_id` too, except a partner record's). */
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
  'source',
  'provider_account',
  'user_id',
  'market',
  'tap_id',
];
const CLAIM_FIELDS = [
  '_id',
  'order_id',
  'orderId',
  'status',
  'user_id',
  'purchase_date',
  'createdAt',
  'offer_snapshot.name',
  'partner_record_status',
  'partner_record_conversion_ids',
];
const TAP_FIELDS = [
  '_id',
  'user_id',
  'offer_id',
  'partner',
  'flow',
  'result',
  'occurred_at',
];
const PAYOUT_FIELDS = [
  '_id',
  'user_id',
  'status',
  'rejection_code',
  'amount_net',
  'currency',
  'market',
  'createdAt',
];
const COMPENSATION_FIELDS = [
  '_id',
  'user_id',
  'amount',
  'currency',
  'createdAt',
  'compensation_order.partner',
  'compensation_order.shop_offer_id',
  'compensation_order.shop_name',
  'compensation_order.order_number',
];

const ID_FIELDS = new Set(['_id', 'user_id', 'tap_id']);

/**
 * What the port answers for a stored row: the asked fields the row holds (a
 * dotted field keeps its parent, emptied of the fields not asked for), with
 * an ObjectId id as its hex text.
 */
function answerOf(stored: Row, fields: readonly string[]): Row {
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

const keysOf = (row: Row) => Object.keys(row);

// ---- rows --------------------------------------------------------------------------

/** A partner record of member 1 in Thailand, dated day `n`. */
const conversion = (n: number, over: Row = {}): Row => ({
  _id: idOf(CONVERSION, n),
  conversion_id: 640208000 + n,
  user_id: idOf(MEMBER, 1),
  market: 'TH',
  merchant_id: 9100 + n,
  offer_name: 'Synthetic Shop',
  adv_sub2: `ORD-${n}`,
  conversion_status: 'approved',
  datetime_conversion: day(n),
  tap_id: idOf(TAP, n),
  // Never asked for.
  payout_amount: 12.5,
  ...over,
});

/** A claim of member 1, filed on day `n`. */
const claim = (n: number, over: Row = {}): Row => ({
  _id: idOf(CLAIM, n),
  user_id: idOf(MEMBER, 1),
  order_id: `CLM-${n}`,
  status: 'pending',
  purchase_date: day(1),
  createdAt: day(n),
  offer_snapshot: { name: 'Synthetic Shop', logo: 'synthetic.png' },
  // Never asked for.
  admin_note: 'synthetic note',
  ...over,
});

/** A tap of member 1 on day `n`. */
const tap = (n: number, over: Row = {}): Row => ({
  _id: idOf(TAP, n),
  user_id: idOf(MEMBER, 1),
  offer_id: 101,
  partner: 'involve',
  flow: 'affiliate_tracking_link',
  result: 'success',
  occurred_at: day(n),
  // Never asked for.
  ip_hash: 'synthetic-hash',
  ...over,
});

/** A payout of member 1 in Thailand, made on day `n`. */
const payout = (n: number, over: Row = {}): Row => ({
  _id: idOf(PAYOUT, n),
  user_id: idOf(MEMBER, 1),
  status: 'paid',
  amount_net: 97,
  currency: 'THB',
  market: 'TH',
  createdAt: day(n),
  // Never asked for.
  account_number: 'synthetic-account',
  ...over,
});

/** A compensation credited to member 1 on day `n`. */
const compensation = (n: number, over: Row = {}): Row => ({
  _id: idOf(COMPENSATION, n),
  user_id: idOf(MEMBER, 1),
  type: 'credit',
  reward_kind: 'compensation',
  amount: 25,
  currency: 'THB',
  createdAt: day(n),
  compensation_order: {
    partner: 'involve',
    shop_offer_id: 101,
    shop_name: 'Synthetic Shop',
    order_number: 'ORD-1',
    // Never asked for.
    evidence: 'synthetic evidence',
  },
  // Never asked for.
  reason: 'Synthetic private reason',
  reference: 'synthetic-reference',
  admin: 'synthetic-admin',
  idempotency_key: `synthetic-idempotency-key-${n}`,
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

export function describeUniversalSearchPortContract(
  name: string,
  harness: () => UniversalSearchContractHarness,
): void {
  describe(`UniversalSearchPort contract: ${name}`, () => {
    let h: UniversalSearchContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const store = (kind: StoreKind, ...rows: Row[]) =>
      h.store(kind, ...rows.map(clean));

    const conversionsOf = (...rows: Row[]) =>
      rows.map((row) => answerOf(clean(row), CONVERSION_FIELDS));

    describe('findConversionsById', () => {
      it('finds the record whose conversion_id is the typed number, and no other', async () => {
        await store('conversions', conversion(1), conversion(2));
        await expect(
          h.port().findConversionsById('640208001', 'all', 5),
        ).resolves.toStrictEqual(conversionsOf(conversion(1)));
      });

      it('answers plain rows: the asked fields as stored, the ids as text, no _id and nothing unasked', async () => {
        const full = conversion(3, {
          adv_sub1: 'CHK-3|SHP-3',
          adv_sub3: 'synthetic-product',
          adv_sub4: 'synthetic-4',
          adv_sub5: 'synthetic-5',
          provider_conversion_id: 'synthetic-provider-3',
          quest_synthetic_reward: false,
          reward_idempotency_key: '',
          quest_payout_key: '',
          source: 'involve',
          provider_account: 'synthetic-account',
        });
        await store('conversions', full);
        const [row] = await h.port().findConversionsById('640208003', 'all', 5);
        expectExactPortRow(row, CONVERSION_FIELDS);
        expect(row).toStrictEqual(conversionsOf(full)[0]);
        expect(row.user_id).toBe(memberHex(1));
        expect(row.tap_id).toBe(hexOf(TAP, 3));
      });

      it('keeps a member id or a tap id stored as text as that text', async () => {
        const legacy = conversion(4, {
          user_id: 'not-an-id',
          tap_id: 'T-4',
        });
        await store('conversions', legacy);
        const rows = await h.port().findConversionsById('640208004', 'all', 5);
        expect(rows).toStrictEqual(conversionsOf(legacy));
        expect(rows[0].user_id).toBe('not-an-id');
      });

      it('answers the newest records first, at most the limit', async () => {
        if (h.supportsDuplicateConversionId === false) return;
        const same = (n: number) => conversion(n, { conversion_id: 640208900 });
        await store('conversions', same(5), same(9), same(7));
        await expect(
          h.port().findConversionsById('640208900', 'all', 2),
        ).resolves.toStrictEqual(conversionsOf(same(9), same(7)));
      });
    });

    describe('findConversionsByIds', () => {
      it('finds each record whose conversion_id is in the list, and none outside it', async () => {
        await store('conversions', conversion(1), conversion(2), conversion(3));
        await expect(
          h.port().findConversionsByIds([640208001, 640208003], 'all', 20),
        ).resolves.toStrictEqual(conversionsOf(conversion(3), conversion(1)));
      });

      it('answers the newest records first, at most the limit', async () => {
        await store('conversions', conversion(4), conversion(8), conversion(6));
        await expect(
          h
            .port()
            .findConversionsByIds([640208004, 640208006, 640208008], 'all', 2),
        ).resolves.toStrictEqual(conversionsOf(conversion(8), conversion(6)));
      });
    });

    describe('findConversionsOfMembers', () => {
      it("finds each listed member's records, through each id alone, and no other member's", async () => {
        await store(
          'conversions',
          conversion(1),
          conversion(2, { user_id: idOf(MEMBER, 2) }),
          conversion(3, { user_id: idOf(MEMBER, 3) }),
        );
        await expect(
          h
            .port()
            .findConversionsOfMembers([memberHex(1), memberHex(2)], 'all', 20),
        ).resolves.toStrictEqual(
          conversionsOf(
            conversion(2, { user_id: idOf(MEMBER, 2) }),
            conversion(1),
          ),
        );
        await expect(
          h.port().findConversionsOfMembers([memberHex(2)], 'all', 20),
        ).resolves.toStrictEqual(
          conversionsOf(conversion(2, { user_id: idOf(MEMBER, 2) })),
        );
      });

      it('matches nothing for a text that is not an id, and still reads the ids beside it', async () => {
        await store('conversions', conversion(1));
        await expect(
          h.port().findConversionsOfMembers(['not-an-id'], 'all', 20),
        ).resolves.toStrictEqual([]);
        await expect(
          h
            .port()
            .findConversionsOfMembers(['not-an-id', memberHex(1)], 'all', 20),
        ).resolves.toStrictEqual(conversionsOf(conversion(1)));
      });

      it('answers the newest records first, at most the limit', async () => {
        await store('conversions', conversion(2), conversion(5), conversion(3));
        await expect(
          h.port().findConversionsOfMembers([memberHex(1)], 'all', 2),
        ).resolves.toStrictEqual(conversionsOf(conversion(5), conversion(3)));
      });
    });

    describe('findConversionsByOrderKey', () => {
      it('finds a record whose key list holds the key, and none whose keys differ, hold it inside a longer one, or differ in case', async () => {
        await store(
          'conversions',
          conversion(1, { order_number_keys: ['CHK-1', 'ORD-1'] }),
          conversion(2, { order_number_keys: ['ORD-2'] }),
          conversion(3, { order_number_keys: ['XORD-1', 'ORD-1X'] }),
          conversion(4, { order_number_keys: ['ord-1'] }),
          conversion(5, { adv_sub2: 'ORD-1' }),
        );
        await expect(
          h.port().findConversionsByOrderKey('ORD-1', 'all', 20),
        ).resolves.toStrictEqual(
          conversionsOf(
            conversion(1, { order_number_keys: ['CHK-1', 'ORD-1'] }),
          ),
        );
      });

      it('answers the newest records first, at most the limit', async () => {
        const keyed = (n: number) =>
          conversion(n, { order_number_keys: ['ORD-KEY'] });
        await store('conversions', keyed(3), keyed(6), keyed(4));
        await expect(
          h.port().findConversionsByOrderKey('ORD-KEY', 'all', 2),
        ).resolves.toStrictEqual(conversionsOf(keyed(6), keyed(4)));
      });
    });

    describe('findMemberConversionsForOrder', () => {
      const ORDER = 'ORD-7';

      it('finds the order in each of adv_sub1 to adv_sub5, each field alone', async () => {
        const fields = [
          'adv_sub1',
          'adv_sub2',
          'adv_sub3',
          'adv_sub4',
          'adv_sub5',
        ];
        const rows = fields.map((field, i) =>
          conversion(i + 1, { adv_sub2: undefined, [field]: ORDER }),
        );
        await store('conversions', ...rows);
        await expect(
          h
            .port()
            .findMemberConversionsForOrder(memberHex(1), ORDER, 'all', 10),
        ).resolves.toStrictEqual(conversionsOf(...[...rows].reverse()));
      });

      it('finds the order as a whole |-part, case and spaces ignored, and not inside a longer token', async () => {
        const first = conversion(1, {
          adv_sub2: undefined,
          adv_sub1: 'ORD-7|PRODUCT',
        });
        const second = conversion(2, {
          adv_sub2: undefined,
          adv_sub1: 'CHK-1| ord-7 ',
        });
        const longer = conversion(3, { adv_sub2: 'ORD-77' });
        const prefixed = conversion(4, { adv_sub2: 'XORD-7' });
        const joined = conversion(5, { adv_sub2: 'ORD-7X|ORD-8' });
        await store('conversions', first, second, longer, prefixed, joined);
        await expect(
          h
            .port()
            .findMemberConversionsForOrder(memberHex(1), ORDER, 'all', 10),
        ).resolves.toStrictEqual(conversionsOf(second, first));
      });

      it("reads only the member's own records", async () => {
        const own = conversion(1, { adv_sub2: ORDER });
        const other = conversion(2, {
          adv_sub2: ORDER,
          user_id: idOf(MEMBER, 2),
        });
        await store('conversions', own, other);
        await expect(
          h
            .port()
            .findMemberConversionsForOrder(memberHex(1), ORDER, 'all', 10),
        ).resolves.toStrictEqual(conversionsOf(own));
      });

      it('matches every character of the order as itself', async () => {
        const dotted = conversion(1, { adv_sub2: 'ORD.7' });
        const anyChar = conversion(2, { adv_sub2: 'ORDX7' });
        await store('conversions', dotted, anyChar);
        await expect(
          h
            .port()
            .findMemberConversionsForOrder(memberHex(1), 'ORD.7', 'all', 10),
        ).resolves.toStrictEqual(conversionsOf(dotted));
      });

      it('answers the newest records first, at most the limit', async () => {
        const rows = [2, 6, 4].map((n) => conversion(n, { adv_sub2: ORDER }));
        await store('conversions', ...rows);
        await expect(
          h.port().findMemberConversionsForOrder(memberHex(1), ORDER, 'all', 2),
        ).resolves.toStrictEqual(conversionsOf(rows[1], rows[2]));
      });
    });

    describe('the market scope of partner records and payouts', () => {
      const scoped = (
        label: string,
        rowOf: (n: number, market: Row) => Row,
        kind: StoreKind,
        fields: readonly string[],
        read: (
          port: UniversalSearchPort,
          countrySet: AdminCountrySet,
        ) => Promise<UniversalSearchRow[]>,
      ) => {
        describe(label, () => {
          for (const [scopeName, countrySet, kept] of SCOPES) {
            it(`keeps ${kept.length ? kept.join(', ') : 'nothing'} for ${scopeName}`, async () => {
              const rows = MARKETS.map(([, market], i) => rowOf(i + 1, market));
              await store(kind, ...rows);
              const wanted = MARKETS.map(([marketName], i) =>
                kept.includes(marketName) ? rows[i] : null,
              )
                .filter((row): row is Row => row !== null)
                .reverse()
                .map((row) => answerOf(clean(row), fields));
              await expect(read(h.port(), countrySet)).resolves.toStrictEqual(
                wanted,
              );
            });
          }
        });
      };

      const sameId = (n: number, market: Row) =>
        conversion(n, { conversion_id: 640208900, ...market });
      describe('findConversionsById', () => {
        for (const [scopeName, countrySet, kept] of SCOPES) {
          it(`keeps ${kept.length ? kept.join(', ') : 'nothing'} for ${scopeName}`, async () => {
            if (h.supportsDuplicateConversionId === false) {
              for (const [i, [marketName, market]] of MARKETS.entries()) {
                await h.reset();
                const row = sameId(i + 1, market);
                await store('conversions', row);
                const found = await h
                  .port()
                  .findConversionsById('640208900', countrySet, 20);
                expect({ marketName, found }).toStrictEqual({
                  marketName,
                  found: kept.includes(marketName) ? conversionsOf(row) : [],
                });
              }
              return;
            }
            const rows = MARKETS.map(([, market], i) => sameId(i + 1, market));
            await store('conversions', ...rows);
            const wanted = MARKETS.map(([marketName], i) =>
              kept.includes(marketName) ? rows[i] : null,
            )
              .filter((row): row is Row => row !== null)
              .reverse()
              .map((row) => answerOf(clean(row), CONVERSION_FIELDS));
            await expect(
              h.port().findConversionsById('640208900', countrySet, 20),
            ).resolves.toStrictEqual(wanted);
          });
        }
      });
      scoped(
        'findConversionsByIds',
        (n, market) => conversion(n, market),
        'conversions',
        CONVERSION_FIELDS,
        (port, set) =>
          port.findConversionsByIds(
            [640208001, 640208002, 640208003, 640208004, 640208005],
            set,
            20,
          ),
      );
      scoped(
        'findConversionsOfMembers',
        (n, market) => conversion(n, market),
        'conversions',
        CONVERSION_FIELDS,
        (port, set) => port.findConversionsOfMembers([memberHex(1)], set, 20),
      );
      scoped(
        'findConversionsByOrderKey',
        (n, market) =>
          conversion(n, { order_number_keys: ['ORD-SCOPE'], ...market }),
        'conversions',
        CONVERSION_FIELDS,
        (port, set) => port.findConversionsByOrderKey('ORD-SCOPE', set, 20),
      );
      scoped(
        'findMemberConversionsForOrder',
        (n, market) => conversion(n, { adv_sub2: 'ORD-SCOPE', ...market }),
        'conversions',
        CONVERSION_FIELDS,
        (port, set) =>
          port.findMemberConversionsForOrder(
            memberHex(1),
            'ORD-SCOPE',
            set,
            20,
          ),
      );
      scoped(
        'findPayoutsOfMembers',
        (n, market) => payout(n, market),
        'payouts',
        PAYOUT_FIELDS,
        (port, set) => port.findPayoutsOfMembers([memberHex(1)], set, 20),
      );

      describe('findPayoutById', () => {
        for (const [scopeName, countrySet, kept] of SCOPES) {
          it(`finds a payout by its id only in ${kept.length ? kept.join(', ') : 'no market'} for ${scopeName}`, async () => {
            const rows = MARKETS.map(([, market], i) => payout(i + 1, market));
            await store('payouts', ...rows);
            for (const [i, [marketName]] of MARKETS.entries()) {
              const found = await h
                .port()
                .findPayoutById(hexOf(PAYOUT, i + 1), countrySet, 5);
              expect({ marketName, found }).toStrictEqual({
                marketName,
                found: kept.includes(marketName)
                  ? [answerOf(clean(rows[i]), PAYOUT_FIELDS)]
                  : [],
              });
            }
          });
        }
      });
    });

    describe('findClaims', () => {
      it('finds a claim by its id, in either case, and no other claim', async () => {
        await store('claims', claim(1), claim(2));
        const wanted = [answerOf(clean(claim(1)), CLAIM_FIELDS)];
        await expect(
          h.port().findClaims({ claimId: hexOf(CLAIM, 1) }, 5),
        ).resolves.toStrictEqual(wanted);
        await expect(
          h.port().findClaims({ claimId: hexOf(CLAIM, 1).toUpperCase() }, 5),
        ).resolves.toStrictEqual(wanted);
      });

      it('finds an order number in order_id and in the legacy orderId, each alone, case and outer spaces ignored', async () => {
        const current = claim(1, { order_id: 'ORD-5' });
        const legacy = claim(2, { order_id: undefined, orderId: 'ord-5' });
        const spaced = claim(3, { order_id: '  Ord-5 ' });
        await store('claims', current, legacy, spaced);
        await expect(
          h.port().findClaims({ orderNumber: 'ORD-5' }, 5),
        ).resolves.toStrictEqual(
          [spaced, legacy, current].map((row) =>
            answerOf(clean(row), CLAIM_FIELDS),
          ),
        );
      });

      it('matches the whole order number only, every character as itself', async () => {
        await store(
          'claims',
          claim(1, { order_id: 'PRE-ORD.5' }),
          claim(2, { order_id: 'ORD.5-X' }),
          claim(3, { order_id: 'ORDX5' }),
          claim(4, { orderId: 'ORD 5', order_id: undefined }),
        );
        await expect(
          h.port().findClaims({ orderNumber: 'ORD.5' }, 5),
        ).resolves.toStrictEqual([]);
      });

      it('finds a claim through its id or through its number when given both', async () => {
        const byId = claim(1, { order_id: 'CLM-ID' });
        const byNumber = claim(2, { order_id: 'ORD-6' });
        await store('claims', byId, byNumber, claim(3));
        await expect(
          h
            .port()
            .findClaims({ claimId: hexOf(CLAIM, 1), orderNumber: 'ORD-6' }, 5),
        ).resolves.toStrictEqual(
          [byNumber, byId].map((row) => answerOf(clean(row), CLAIM_FIELDS)),
        );
      });

      it('answers plain rows with the asked fields, the ids as text, and an emptied offer snapshot kept', async () => {
        const full = claim(1, {
          orderId: 'LEG-1',
          partner_record_status: 'approved',
          partner_record_conversion_ids: ['640208001', ' ', 7],
        });
        const nameless = claim(2, {
          offer_snapshot: { logo: 'synthetic.png' },
        });
        await store('claims', full, nameless);
        const rows = await h.port().findClaims({ claimId: hexOf(CLAIM, 1) }, 5);
        expectExactPortRow(
          rows[0],
          keysOf(answerOf(clean(full), CLAIM_FIELDS)),
        );
        expect(rows[0]).toStrictEqual(answerOf(clean(full), CLAIM_FIELDS));
        expect(rows[0].offer_snapshot).toStrictEqual({
          name: 'Synthetic Shop',
        });
        const [emptied] = await h
          .port()
          .findClaims({ claimId: hexOf(CLAIM, 2) }, 5);
        expect(emptied.offer_snapshot).toStrictEqual({});
      });

      it('answers the newest claims first, at most the limit', async () => {
        const rows = [3, 8, 5].map((n) => claim(n, { order_id: 'ORD-9' }));
        await store('claims', ...rows);
        await expect(
          h.port().findClaims({ orderNumber: 'ORD-9' }, 2),
        ).resolves.toStrictEqual(
          [rows[1], rows[2]].map((row) => answerOf(clean(row), CLAIM_FIELDS)),
        );
      });
    });

    describe('findClaimsOfMembers', () => {
      it("finds each listed member's claims, through each id alone, and none of another member or with no member", async () => {
        const own = claim(1);
        const second = claim(2, { user_id: idOf(MEMBER, 2) });
        await store(
          'claims',
          own,
          second,
          claim(3, { user_id: idOf(MEMBER, 3) }),
          claim(4, { user_id: undefined }),
        );
        await expect(
          h
            .port()
            .findClaimsOfMembers(['not-an-id', memberHex(1), memberHex(2)], 20),
        ).resolves.toStrictEqual(
          [second, own].map((row) => answerOf(clean(row), CLAIM_FIELDS)),
        );
        await expect(
          h.port().findClaimsOfMembers([memberHex(2)], 20),
        ).resolves.toStrictEqual([answerOf(clean(second), CLAIM_FIELDS)]);
      });

      it('answers the newest claims first, at most the limit', async () => {
        await store('claims', claim(4), claim(9), claim(6));
        await expect(
          h.port().findClaimsOfMembers([memberHex(1)], 2),
        ).resolves.toStrictEqual(
          [claim(9), claim(6)].map((row) => answerOf(clean(row), CLAIM_FIELDS)),
        );
      });
    });

    describe('findTapById', () => {
      it('finds the tap with the id, in either case, as a plain row, and no other tap', async () => {
        await store('taps', tap(1), tap(2));
        const wanted = answerOf(clean(tap(1)), TAP_FIELDS);
        const [row] = await h.port().findTapById(hexOf(TAP, 1), 5);
        expectExactPortRow(row, TAP_FIELDS);
        expect(row).toStrictEqual(wanted);
        await expect(
          h.port().findTapById(hexOf(TAP, 1).toUpperCase(), 5),
        ).resolves.toStrictEqual([wanted]);
      });
    });

    describe('findTapsOfMembers', () => {
      it("finds each listed member's taps, through each id alone, and none of another member or with no member", async () => {
        const second = tap(2, { user_id: idOf(MEMBER, 2) });
        await store(
          'taps',
          tap(1),
          second,
          tap(3, { user_id: idOf(MEMBER, 3) }),
          tap(4, { user_id: undefined }),
        );
        await expect(
          h.port().findTapsOfMembers([memberHex(1), memberHex(2)], 20),
        ).resolves.toStrictEqual(
          [second, tap(1)].map((row) => answerOf(clean(row), TAP_FIELDS)),
        );
        await expect(
          h.port().findTapsOfMembers([memberHex(2)], 20),
        ).resolves.toStrictEqual([answerOf(clean(second), TAP_FIELDS)]);
      });

      it('answers the newest taps first, at most the limit', async () => {
        await store('taps', tap(3), tap(7), tap(5));
        await expect(
          h.port().findTapsOfMembers([memberHex(1)], 2),
        ).resolves.toStrictEqual(
          [tap(7), tap(5)].map((row) => answerOf(clean(row), TAP_FIELDS)),
        );
      });
    });

    describe('findPayoutById', () => {
      it('finds the payout with the id, in either case, as a plain row, and no other payout', async () => {
        const full = payout(1, { rejection_code: 'payout_details_expired' });
        await store('payouts', full, payout(2));
        const wanted = answerOf(clean(full), PAYOUT_FIELDS);
        const [row] = await h.port().findPayoutById(hexOf(PAYOUT, 1), 'all', 5);
        expectExactPortRow(row, PAYOUT_FIELDS);
        expect(row).toStrictEqual(wanted);
        await expect(
          h.port().findPayoutById(hexOf(PAYOUT, 1).toUpperCase(), 'all', 5),
        ).resolves.toStrictEqual([wanted]);
      });
    });

    describe('findPayoutsOfMembers', () => {
      it("finds each listed member's payouts, through each id alone, and no other member's", async () => {
        const second = payout(2, { user_id: idOf(MEMBER, 2) });
        await store(
          'payouts',
          payout(1),
          second,
          payout(3, { user_id: idOf(MEMBER, 3) }),
        );
        await expect(
          h
            .port()
            .findPayoutsOfMembers([memberHex(1), memberHex(2)], 'all', 20),
        ).resolves.toStrictEqual(
          [second, payout(1)].map((row) => answerOf(clean(row), PAYOUT_FIELDS)),
        );
        await expect(
          h.port().findPayoutsOfMembers(['not-an-id', memberHex(2)], 'all', 20),
        ).resolves.toStrictEqual([answerOf(clean(second), PAYOUT_FIELDS)]);
      });

      it('answers the newest payouts first, at most the limit', async () => {
        await store('payouts', payout(2), payout(9), payout(4));
        await expect(
          h.port().findPayoutsOfMembers([memberHex(1)], 'all', 2),
        ).resolves.toStrictEqual(
          [payout(9), payout(4)].map((row) =>
            answerOf(clean(row), PAYOUT_FIELDS),
          ),
        );
      });
    });

    describe('findCompensationsOfMembers', () => {
      it('finds credits of kind compensation, and no debit, no other kind and no other member', async () => {
        const second = compensation(2, { user_id: idOf(MEMBER, 2) });
        await store(
          'compensations',
          compensation(1),
          second,
          compensation(3, { type: 'debit' }),
          compensation(4, { reward_kind: 'goodwill' }),
          compensation(5, { user_id: idOf(MEMBER, 3) }),
        );
        await expect(
          h.port().findCompensationsOfMembers([memberHex(1), memberHex(2)], 20),
        ).resolves.toStrictEqual(
          [second, compensation(1)].map((row) =>
            answerOf(clean(row), COMPENSATION_FIELDS),
          ),
        );
        await expect(
          h.port().findCompensationsOfMembers([memberHex(2)], 20),
        ).resolves.toStrictEqual([
          answerOf(clean(second), COMPENSATION_FIELDS),
        ]);
      });

      it('answers the eight shown fields and the member id, never the reason, reference, admin or key', async () => {
        await store('compensations', compensation(1));
        const [row] = await h
          .port()
          .findCompensationsOfMembers([memberHex(1)], 20);
        expectExactPortRow(row, [
          '_id',
          'user_id',
          'amount',
          'currency',
          'createdAt',
          'compensation_order',
        ]);
        expect(row.compensation_order).toStrictEqual({
          partner: 'involve',
          shop_offer_id: 101,
          shop_name: 'Synthetic Shop',
          order_number: 'ORD-1',
        });
      });

      it('answers the newest compensations first, at most the limit', async () => {
        await store(
          'compensations',
          compensation(1),
          compensation(8),
          compensation(5),
        );
        await expect(
          h.port().findCompensationsOfMembers([memberHex(1)], 2),
        ).resolves.toStrictEqual(
          [compensation(8), compensation(5)].map((row) =>
            answerOf(clean(row), COMPENSATION_FIELDS),
          ),
        );
      });
    });

    describe('a store that is down', () => {
      const id = memberHex(1);
      const reads: Array<
        [string, (port: UniversalSearchPort) => Promise<unknown>]
      > = [
        [
          'findConversionsById',
          (p) => p.findConversionsById('640208001', 'all', 5),
        ],
        [
          'findConversionsByIds',
          (p) => p.findConversionsByIds([640208001], 'all', 20),
        ],
        [
          'findConversionsOfMembers',
          (p) => p.findConversionsOfMembers([id], 'all', 20),
        ],
        [
          'findConversionsByOrderKey',
          (p) => p.findConversionsByOrderKey('ORD-1', 'all', 20),
        ],
        [
          'findMemberConversionsForOrder',
          (p) => p.findMemberConversionsForOrder(id, 'ORD-1', 'all', 10),
        ],
        ['findClaims', (p) => p.findClaims({ orderNumber: 'ORD-1' }, 5)],
        ['findClaimsOfMembers', (p) => p.findClaimsOfMembers([id], 20)],
        ['findTapById', (p) => p.findTapById(hexOf(TAP, 1), 5)],
        ['findTapsOfMembers', (p) => p.findTapsOfMembers([id], 20)],
        ['findPayoutById', (p) => p.findPayoutById(hexOf(PAYOUT, 1), 'all', 5)],
        [
          'findPayoutsOfMembers',
          (p) => p.findPayoutsOfMembers([id], 'all', 20),
        ],
        [
          'findCompensationsOfMembers',
          (p) => p.findCompensationsOfMembers([id], 20),
        ],
      ];
      for (const [method, read] of reads) {
        it(`${method} rejects instead of answering no rows`, async () => {
          await expect(read(h.brokenPort())).rejects.toBeDefined();
        });
      }
    });
  });
}
