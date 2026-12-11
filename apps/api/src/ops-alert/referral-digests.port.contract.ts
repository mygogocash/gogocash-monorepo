import { REFERRAL_BONUS_DEFAULT_PERCENT } from 'src/point/referral-bonus';
import { friendOrderFor } from 'src/point/referral-bonus-settle';
import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';
import {
  conversionOfferJoin,
  type OfferMaxCapIndex,
} from 'src/withdraw/conversion-offer-identity.util';
import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';

import type {
  FriendOrders,
  MarkedPurchase,
  ReferralDigestsPort,
  WaitingReferralBonus,
} from './referral-digests.port';

/**
 * The contract every `ReferralDigestsPort` adapter keeps (#6401 Part 11). The
 * fake store runs it in CI (`referral-digests.port.contract.fake.spec.ts`), and
 * real MongoDB runs it locally (`referral-digests.port.contract.mongo.spec.ts`).
 *
 * Every filter predicate of every read has a decoy: a row that meets every
 * other condition and differs in that one alone, stored where it would sort
 * first. Every value of a list a read takes (a bonus, a purchase) has a row
 * that only it can match, and a value that is present but null has its own
 * row. The sort is shown on rows stored in an order that is neither the
 * sorted one nor its reverse, with ties on the first key. Each row is checked
 * for its exact keys. A store failure rejects with an error whose message is
 * not the unfinished-port sentinel, and every other test reads the port
 * through `answer`, which asserts that it answered: so the red run, which
 * points the port at a stub that throws the sentinel, fails every test on an
 * assertion. Data is synthetic.
 */
const UNBUILT_PORT_SENTINEL = 'referral-digests port is not built';

type Row = Record<string, unknown>;

export interface ReferralDigestsContractHarness {
  port(): ReferralDigestsPort;
  reset(): Promise<void>;
  /**
   * Conversions, written outside the port. `_id` and `user_id` are 24-digit
   * hex text, and the harness stores each in the store's own id kind. A key a
   * row lacks is absent, and a key set to null is stored as null.
   */
  storeConversions(rows: Row[]): Promise<void>;
  /** Fee singletons, written outside the port. `_id` is hex text. */
  storeFeeRates(rows: Row[]): Promise<void>;
  /** Offers, written outside the port. `_id` and `brand_id` are hex text. */
  storeOffers(rows: Row[]): Promise<void>;
  /** A port over a store whose every read fails. */
  brokenPort(): ReferralDigestsPort;
  /** False on Postgres where conversions.conversion_id has a unique index (conversion_id_1). */
  supportsDuplicateConversionId?: boolean;
}

/** A 24-digit hex id, the text of a row or member id. */
const hex = (n: number): string => `6552b${String(n).padStart(19, '0')}`;

/** `base` with `over` on top, and the keys in `omit` removed so they are absent. */
function row(base: Row, over: Row = {}, omit: string[] = []): Row {
  const merged = { ...base, ...over };
  for (const key of omit) delete merged[key];
  return merged;
}

/** The port's answer. A port that rejects fails here, on this assertion. */
async function answer<T>(pending: Promise<T>): Promise<T> {
  await expect(pending).resolves.toBeDefined();
  return pending;
}

async function expectStoreFailure(run: () => Promise<unknown>): Promise<void> {
  const pending = run();
  await expect(pending).rejects.toBeInstanceOf(Error);
  await pending.catch((caught: unknown) => {
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(TypeError);
    expect((caught as Error).message).not.toContain(UNBUILT_PORT_SENTINEL);
  });
}

/** `[label, fields to set, fields to remove]`: the wanted row with one condition broken. */
type Decoy = [string, Row, string[]];

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

// ---- the stored rows ----------------------------------------------------------

/** The digest's cutoff: 45 days before 08:00 on 18 Nov 2026 in Bangkok. */
const CUTOFF = new Date('2026-10-04T01:00:00.000Z');
const beforeCutoff = (ms: number): Date => new Date(CUTOFF.getTime() - ms);

/** The legacy payout key of a friend's purchase, and the bonus key minted from it. */
const friendKey = (conversionId: number, network = 'involve'): string =>
  `legacy:purchase:conversion:${network}:default:${conversionId}`;
const bonusKey = (conversionId: number, network = 'involve'): string =>
  `referral:bonus:v1:source:${friendKey(conversionId, network)}`;

/**
 * A pending referral bonus for friend purchase `9000 + n`, minted `n` hours
 * before the cutoff: a higher `n` is older.
 */
const bonusRow = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(100 + n),
      conversion_id: -(4_200_000 + n),
      offer_name: REFERRAL_BONUS_OFFER_NAME,
      source: 'involve',
      user_id: hex(900 + n),
      payout: 30,
      conversion_status: 'pending',
      referral_bonus_payout_key: bonusKey(9000 + n),
      referral_bonus_source_conversion_id: 9000 + n,
      datetime_conversion: beforeCutoff(n * HOUR_MS),
      updatedAt: beforeCutoff(n * HOUR_MS),
    },
    over,
    omit,
  );

const payoutKeys = (rows: WaitingReferralBonus[]): string[] =>
  rows.map((each) => each.referral_bonus_payout_key);

/** Friend purchase `9000 + n`, approved on Involve: the order bonus `n` names. */
const orderRow = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(300 + n),
      conversion_id: 9000 + n,
      offer_id: 5001,
      offer_name: 'Shopee TH - CPS',
      source: 'involve',
      user_id: hex(950 + n),
      payout: 200,
      conversion_status: 'approved',
      partner_status: 'approved',
      legacy_point_payout_key: friendKey(9000 + n),
      legacy_point_reconciliation_status: 'completed',
    },
    over,
    omit,
  );

/** Bonus `n` as the port hands it over, and as the digest hands it back. */
const waiting = (n: number, network = 'involve'): WaitingReferralBonus => ({
  referral_bonus_payout_key: bonusKey(9000 + n, network),
  referral_bonus_source_conversion_id: 9000 + n,
});

/** Every order in the answer, whatever its key. */
const everyOrder = (orders: FriendOrders) => [...orders.values()].flat();

/** The fee singleton: a 30% fee, a THB 1,000 global Max cap and a 20% inviter share. */
const feeRow = (over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(700),
      system: 30,
      store: 0,
      minimum_withdraw: 100,
      max_cap: 1000,
      global_max_cap_mode: 'percent',
      global_max_cap_percent: 5,
      withdraw_regions: [],
      referral_bonus_percent: 20,
      createdAt: new Date('2026-10-01T05:00:00.000Z'),
      updatedAt: new Date('2026-10-01T05:00:00.000Z'),
    },
    over,
    omit,
  );

/** The fields of a marked purchase the debt report reads. */
const MARKED_FIELDS = [
  'referral_bonus_dispatch_status',
  'referral_bonus_dispatch_outcome',
  'referral_bonus_dispatch_next_attempt_at',
  'referral_bonus_dispatch_percent',
  'conversion_status',
  'payout',
  'datetime_conversion',
  'createdAt',
  'updatedAt',
  'offer_id',
  'source',
  'catalog_offer_id',
  'catalog_offer_source',
  'attribution_source',
  'catalog_max_cap',
  'upsize_window_matched',
  'upsize_max_cap_snapshot',
  'terms_fee_percent',
  'terms_max_cap',
  'locked_cashback',
] as const;

/** A purchase the payout writer marked, carrying every field the report reads and more. */
const markedRow = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(400 + n),
      conversion_id: 7700 + n,
      user_id: hex(960 + n),
      offer_name: 'Shopee TH - CPS',
      legacy_point_payout_key: friendKey(7700 + n),
      legacy_point_reconciliation_status: 'completed',
      referral_bonus_dispatch_attempts: 2,
      referral_bonus_dispatch_settled_at: new Date('2026-11-17T20:00:00.000Z'),
      referral_bonus_dispatch_status: 'exhausted',
      referral_bonus_dispatch_outcome: 'paid',
      referral_bonus_dispatch_next_attempt_at: new Date(
        '2026-11-18T20:00:00.000Z',
      ),
      referral_bonus_dispatch_percent: 15,
      conversion_status: 'approved',
      payout: 2000 + n,
      datetime_conversion: new Date('2026-11-10T05:00:00.000Z'),
      createdAt: new Date('2026-11-10T06:00:00.000Z'),
      updatedAt: new Date('2026-11-17T20:00:00.000Z'),
      offer_id: 5001,
      source: 'involve',
      catalog_offer_id: 5001,
      catalog_offer_source: 'manual',
      attribution_source: 'shop_detail',
      catalog_max_cap: 50,
      upsize_window_matched: true,
      upsize_max_cap_snapshot: 80,
      terms_fee_percent: 10,
      terms_max_cap: 900,
      locked_cashback: 123.45,
    },
    over,
    omit,
  );

/** The report's window: the 24 hours before 08:00 on 18 Nov 2026 in Bangkok. */
const SINCE = new Date('2026-11-17T01:00:00.000Z');

/** A purchase whose reconciliation finished `n` hours after `SINCE`. */
const finishedRow = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(600 + n),
      conversion_id: 7800 + n,
      user_id: hex(980 + n),
      offer_id: 5001,
      offer_name: 'Shopee TH - CPS',
      source: 'involve',
      payout: 2000,
      conversion_status: 'approved',
      legacy_point_reconciliation_status: 'completed',
      updatedAt: new Date(SINCE.getTime() + n * HOUR_MS),
    },
    over,
    omit,
  );

/** The six live cap fields of an offer, as `loadOfferMaxCapIndex` keeps them. */
const OFFER_CAP_FIELDS = [
  'max_cap',
  'upsize_max_cap',
  'upsize_start_date',
  'upsize_end_date',
  'upsize_start_time',
  'upsize_end_time',
] as const;

/** Offer `5000 + n` on Involve, with a THB 50 cap and a November upsize window. */
const offerRow = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(800 + n),
      offer_id: 5000 + n,
      offer_name: `Shop ${n}`,
      source: 'involve',
      brand_id: hex(850 + n),
      max_cap: 50 + n,
      upsize_max_cap: 120 + n,
      upsize_start_date: '2026-11-01',
      upsize_end_date: '2026-11-30',
      upsize_start_time: '09:00',
      upsize_end_time: '21:00',
      cashback_rate: 7,
    },
    over,
    omit,
  );

/** A partner purchase of offer `5000 + n`, as the report hands it to the port. */
const purchaseOf = (n: number, over: Row = {}): MarkedPurchase => ({
  offer_id: 5000 + n,
  source: 'involve',
  ...over,
});

/** The caps the index holds for the offer `purchase` joins, or undefined. */
function capsFor(index: OfferMaxCapIndex, purchase: MarkedPurchase) {
  const join = conversionOfferJoin(purchase);
  return join === null ? undefined : index.get(join.key);
}

export function describeReferralDigestsPortContract(
  name: string,
  harness: () => ReferralDigestsContractHarness,
): void {
  describe(`ReferralDigestsPort contract: ${name}`, () => {
    let h: ReferralDigestsContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('waitingBonuses', () => {
      it('returns a waiting bonus with the two fields the digest reads and nothing else: no store id, no member, no amount', async () => {
        await h.storeConversions([
          bonusRow(1),
          bonusRow(2, {}, ['referral_bonus_source_conversion_id']),
          bonusRow(3, { referral_bonus_source_conversion_id: '9003' }),
          bonusRow(4, { referral_bonus_source_conversion_id: null }),
        ]);

        const found = await answer(h.port().waitingBonuses(CUTOFF));

        expectPlainRow(found);
        expect(payoutKeys(found)).toEqual([
          bonusKey(9004),
          bonusKey(9003),
          bonusKey(9002),
          bonusKey(9001),
        ]);
        expectExactPortRow(found[3], [
          'referral_bonus_payout_key',
          'referral_bonus_source_conversion_id',
        ]);
        expect(found[3]).toEqual({
          referral_bonus_payout_key: bonusKey(9001),
          referral_bonus_source_conversion_id: 9001,
        });
        // A purchase id the bonus lacks is absent; one stored as text or
        // null comes as stored.
        expectExactPortRow(found[2], ['referral_bonus_payout_key']);
        expect(found[1].referral_bonus_source_conversion_id).toBe('9003');
        expect(found[0].referral_bonus_source_conversion_id).toBeNull();
      });

      const WAITING_DECOYS: Decoy[] = [
        [
          'a purchase that is not a referral bonus',
          { offer_name: 'Shopee TH - CPS' },
          [],
        ],
        ['a conversion with no offer name', {}, ['offer_name']],
        [
          'a bonus that is no longer pending',
          { conversion_status: 'approved' },
          [],
        ],
        ['a bonus with no status', {}, ['conversion_status']],
        ['a bonus with no payout key', {}, ['referral_bonus_payout_key']],
        [
          'a bonus whose payout key is a number',
          { referral_bonus_payout_key: 9009 },
          [],
        ],
        [
          'a bonus whose payout key is null',
          { referral_bonus_payout_key: null },
          [],
        ],
        [
          'a bonus minted exactly at the cutoff',
          { datetime_conversion: CUTOFF },
          [],
        ],
        [
          'a bonus minted after the cutoff',
          { datetime_conversion: new Date(CUTOFF.getTime() + DAY_MS) },
          [],
        ],
        ['a bonus with no mint date', {}, ['datetime_conversion']],
        [
          'a bonus whose mint date is text',
          { datetime_conversion: '2026-09-01T00:00:00.000Z' },
          [],
        ],
      ];

      it.each(WAITING_DECOYS)(
        'leaves out %s, which meets every other condition',
        async (_label, over, omit) => {
          // The decoy is older than the wanted bonus, so it would come first.
          await h.storeConversions([bonusRow(1), bonusRow(9, over, omit)]);

          expect(
            payoutKeys(await answer(h.port().waitingBonuses(CUTOFF))),
          ).toEqual([bonusKey(9001)]);
        },
      );

      it('keeps a bonus minted a millisecond before the cutoff', async () => {
        await h.storeConversions([
          bonusRow(1, { datetime_conversion: new Date(CUTOFF.getTime() - 1) }),
        ]);

        expect(
          payoutKeys(await answer(h.port().waitingBonuses(CUTOFF))),
        ).toEqual([bonusKey(9001)]);
      });

      it('lists the oldest first, and bonuses minted at the same time in the order of their store ids', async () => {
        const oldest = beforeCutoff(10 * HOUR_MS);
        const tied = beforeCutoff(5 * HOUR_MS);
        const newest = beforeCutoff(1 * HOUR_MS);
        // Stored in an order that is neither the sorted one nor its reverse,
        // and the three tied bonuses not in the order of their ids.
        await h.storeConversions([
          bonusRow(1, { _id: hex(503), datetime_conversion: tied }),
          bonusRow(2, { _id: hex(505), datetime_conversion: newest }),
          bonusRow(3, { _id: hex(501), datetime_conversion: tied }),
          bonusRow(4, { _id: hex(510), datetime_conversion: oldest }),
          bonusRow(5, { _id: hex(502), datetime_conversion: tied }),
        ]);

        expect(
          payoutKeys(await answer(h.port().waitingBonuses(CUTOFF))),
        ).toEqual([
          bonusKey(9004),
          bonusKey(9003),
          bonusKey(9005),
          bonusKey(9001),
          bonusKey(9002),
        ]);
      });

      it('has no limit: every waiting bonus comes back, however many', async () => {
        await h.storeConversions(
          Array.from({ length: 250 }, (_, i) => bonusRow(i + 1)),
        );

        const found = await answer(h.port().waitingBonuses(CUTOFF));

        expect(found).toHaveLength(250);
        expect(found[0].referral_bonus_payout_key).toBe(bonusKey(9250));
        expect(found[249].referral_bonus_payout_key).toBe(bonusKey(9001));
      });

      it('answers an empty list when no bonus waits', async () => {
        await expect(answer(h.port().waitingBonuses(CUTOFF))).resolves.toEqual(
          [],
        );
        await h.storeConversions([
          bonusRow(1, { conversion_status: 'approved' }),
        ]);
        await expect(answer(h.port().waitingBonuses(CUTOFF))).resolves.toEqual(
          [],
        );
      });
    });

    describe('friendOrders', () => {
      it('returns the order each bonus names with its source and nothing else: no store id, no member, no amount', async () => {
        await h.storeConversions([
          orderRow(1),
          orderRow(2, { source: null }),
          orderRow(3, {}, ['source']),
          orderRow(4, { source: 'accesstrade' }),
        ]);

        const bonuses = [waiting(1), waiting(2), waiting(3), waiting(4)];
        const orders = await answer(h.port().friendOrders(bonuses));

        expectPlainRow(everyOrder(orders));
        expect(everyOrder(orders)).toHaveLength(4);
        const paired = bonuses.map((bonus) => friendOrderFor(bonus, orders));
        expectExactPortRow(paired[0], ['source']);
        expect(paired).toEqual([
          { source: 'involve' },
          { source: null },
          {},
          { source: 'accesstrade' },
        ]);
        expectExactPortRow(paired[1], ['source']);
        expectExactPortRow(paired[2], []);
      });

      it('finds the order of every bonus of the list, the first and the last included', async () => {
        await h.storeConversions([orderRow(3), orderRow(2), orderRow(1)]);

        const bonuses = [waiting(1), waiting(2), waiting(3)];
        const orders = await answer(h.port().friendOrders(bonuses));

        expect(bonuses.map((bonus) => friendOrderFor(bonus, orders))).toEqual([
          { source: 'involve' },
          { source: 'involve' },
          { source: 'involve' },
        ]);
      });

      const ORDER_DECOYS: Decoy[] = [
        [
          'an order with the same purchase id on another payout key',
          { legacy_point_payout_key: friendKey(9001, 'optimise') },
          [],
        ],
        [
          'an order with the same payout key and another purchase id',
          { conversion_id: 9901 },
          [],
        ],
        ['an order with no purchase id', {}, ['conversion_id']],
        ['an order whose purchase id is text', { conversion_id: '9001' }, []],
        ['an order with no payout key', {}, ['legacy_point_payout_key']],
      ];

      it.each(ORDER_DECOYS)(
        'leaves out %s, which meets every other condition',
        async (_label, over, omit) => {
          if (
            !(h.supportsDuplicateConversionId ?? true) &&
            !('conversion_id' in over) &&
            !omit.includes('conversion_id')
          ) {
            return;
          }
          // The wanted order with one condition broken, and a source of its
          // own, so a decoy let in shows in the answer.
          await h.storeConversions([
            orderRow(1, { _id: hex(390), source: 'decoy', ...over }, omit),
            orderRow(1),
          ]);

          const orders = await answer(h.port().friendOrders([waiting(1)]));

          expect(everyOrder(orders)).toEqual([{ source: 'involve' }]);
          expect(friendOrderFor(waiting(1), orders)).toEqual({
            source: 'involve',
          });
        },
      );

      it("keeps an order that matches one bonus's purchase id and another's payout key under its own pair, so it pairs with neither", async () => {
        if (!(h.supportsDuplicateConversionId ?? true)) return;
        await h.storeConversions([
          orderRow(1),
          orderRow(2),
          orderRow(9, {
            _id: hex(391),
            conversion_id: 9001,
            legacy_point_payout_key: friendKey(9002),
            source: 'decoy',
          }),
        ]);

        const orders = await answer(
          h.port().friendOrders([waiting(1), waiting(2)]),
        );

        expect(friendOrderFor(waiting(1), orders)).toEqual({
          source: 'involve',
        });
        expect(friendOrderFor(waiting(2), orders)).toEqual({
          source: 'involve',
        });
        expect(everyOrder(orders)).toHaveLength(3);
      });

      it('keeps two stored rows of one order as two, so the bonus pairs with neither', async () => {
        if (!(h.supportsDuplicateConversionId ?? true)) return;
        await h.storeConversions([
          orderRow(1),
          orderRow(1, { _id: hex(392), source: 'optimise' }),
        ]);

        const orders = await answer(h.port().friendOrders([waiting(1)]));

        expect(everyOrder(orders)).toHaveLength(2);
        expect(friendOrderFor(waiting(1), orders)).toBeNull();
      });

      it('reads nothing for a bonus whose purchase id is not a number or whose payout key is not a bonus key', async () => {
        await h.storeConversions([orderRow(1), orderRow(2)]);

        const orders = await answer(
          h.port().friendOrders([
            { ...waiting(1), referral_bonus_source_conversion_id: '9001' },
            {
              referral_bonus_payout_key: friendKey(9002),
              referral_bonus_source_conversion_id: 9002,
            },
          ]),
        );

        expect(orders.size).toBe(0);
      });

      it('answers an empty map for no bonus, and for bonuses whose orders are not stored', async () => {
        expect((await answer(h.port().friendOrders([]))).size).toBe(0);
        await h.storeConversions([orderRow(1)]);
        expect((await answer(h.port().friendOrders([waiting(2)]))).size).toBe(
          0,
        );
      });
    });

    describe('feeSettings', () => {
      it('returns the fee percent and the global Max cap and nothing else: no store id, no share, no other setting', async () => {
        await h.storeFeeRates([feeRow()]);

        const fee = await answer(h.port().feeSettings());

        expectExactPortRow(fee, ['system', 'max_cap']);
        expect(fee).toEqual({ system: 30, max_cap: 1000 });
      });

      it.each<[string, Row, string[], Row]>([
        ['a singleton with no Max cap', {}, ['max_cap'], { system: 30 }],
        ['a singleton with no fee', {}, ['system'], { max_cap: 1000 }],
        ['a singleton with neither', {}, ['system', 'max_cap'], {}],
        [
          'a Max cap stored as null',
          { max_cap: null },
          [],
          { system: 30, max_cap: null },
        ],
        [
          'a fee stored as text',
          { system: '30' },
          [],
          { system: '30', max_cap: 1000 },
        ],
      ])('answers %s as stored', async (_label, over, omit, expected) => {
        await h.storeFeeRates([feeRow(over, omit)]);

        const fee = await answer(h.port().feeSettings());

        expectExactPortRow(fee, Object.keys(expected));
        expect(fee).toEqual(expected);
      });

      it('answers null when there is no singleton', async () => {
        await expect(answer(h.port().feeSettings())).resolves.toBeNull();
      });
    });

    describe('referralBonusPercent', () => {
      it("answers the singleton's share", async () => {
        await h.storeFeeRates([feeRow()]);

        await expect(answer(h.port().referralBonusPercent())).resolves.toBe(20);
      });

      it.each<[string, Row, string[]]>([
        ['a singleton with no share', {}, ['referral_bonus_percent']],
        ['a share stored as null', { referral_bonus_percent: null }, []],
        ['a share stored as text', { referral_bonus_percent: '20' }, []],
      ])('answers the default share for %s', async (_label, over, omit) => {
        await h.storeFeeRates([feeRow(over, omit)]);

        await expect(answer(h.port().referralBonusPercent())).resolves.toBe(
          REFERRAL_BONUS_DEFAULT_PERCENT,
        );
      });

      it('answers the default share when there is no singleton', async () => {
        await expect(answer(h.port().referralBonusPercent())).resolves.toBe(
          REFERRAL_BONUS_DEFAULT_PERCENT,
        );
      });
    });

    describe('markedPurchases', () => {
      it('returns a marked purchase with every field the report reads and nothing else: no store id, no member, no attempt count', async () => {
        await h.storeConversions([
          markedRow(1),
          markedRow(2, {}, [...MARKED_FIELDS].slice(1)),
        ]);

        const found = await answer(h.port().markedPurchases());

        expectPlainRow(found);
        expect(found).toHaveLength(2);
        const full = found.find((each) => each.payout === 2001);
        expectExactPortRow(full, MARKED_FIELDS);
        expect(full).toEqual({
          referral_bonus_dispatch_status: 'exhausted',
          referral_bonus_dispatch_outcome: 'paid',
          referral_bonus_dispatch_next_attempt_at: new Date(
            '2026-11-18T20:00:00.000Z',
          ),
          referral_bonus_dispatch_percent: 15,
          conversion_status: 'approved',
          payout: 2001,
          datetime_conversion: new Date('2026-11-10T05:00:00.000Z'),
          createdAt: new Date('2026-11-10T06:00:00.000Z'),
          updatedAt: new Date('2026-11-17T20:00:00.000Z'),
          offer_id: 5001,
          source: 'involve',
          catalog_offer_id: 5001,
          catalog_offer_source: 'manual',
          attribution_source: 'shop_detail',
          catalog_max_cap: 50,
          upsize_window_matched: true,
          upsize_max_cap_snapshot: 80,
          terms_fee_percent: 10,
          terms_max_cap: 900,
          locked_cashback: 123.45,
        });
        // Every field the purchase lacks is absent.
        const bare = found.find((each) => each.payout === undefined);
        expectExactPortRow(bare, ['referral_bonus_dispatch_status']);
      });

      it.each<[string, unknown]>([
        ['pending', 'pending'],
        ['settled', 'settled'],
        ['failed', 'failed'],
        ['exhausted', 'exhausted'],
        ['stored as null', null],
      ])(
        'keeps a purchase whose mark is %s, because the mark is present',
        async (_label, status) => {
          await h.storeConversions([
            markedRow(1, { referral_bonus_dispatch_status: status }),
          ]);

          const found = await answer(h.port().markedPurchases());

          expect(found.map((each) => each.payout)).toEqual([2001]);
          expect(found[0].referral_bonus_dispatch_status).toBe(status);
        },
      );

      it('leaves out a purchase with no mark, which carries every other field', async () => {
        await h.storeConversions([
          markedRow(9, {}, ['referral_bonus_dispatch_status']),
          markedRow(1),
        ]);

        const found = await answer(h.port().markedPurchases());

        expect(found.map((each) => each.payout)).toEqual([2001]);
      });

      it('has no limit and promises no order: every marked purchase comes back', async () => {
        await h.storeConversions(
          Array.from({ length: 150 }, (_, i) => markedRow(i + 1)),
        );

        const found = await answer(h.port().markedPurchases());

        expect(
          found.map((each) => Number(each.payout)).sort((a, b) => a - b),
        ).toEqual(Array.from({ length: 150 }, (_, i) => 2001 + i));
      });

      it('answers an empty list when nothing is marked', async () => {
        await expect(answer(h.port().markedPurchases())).resolves.toEqual([]);
        await h.storeConversions([finishedRow(1)]);
        await expect(answer(h.port().markedPurchases())).resolves.toEqual([]);
      });
    });

    describe('countFinishedPurchases', () => {
      it('counts a purchase finished exactly at `since` and every later one', async () => {
        await h.storeConversions([
          finishedRow(0, { updatedAt: SINCE }),
          finishedRow(1),
          finishedRow(30),
        ]);

        await expect(
          answer(h.port().countFinishedPurchases(SINCE)),
        ).resolves.toBe(3);
      });

      const FINISHED_DECOYS: Decoy[] = [
        [
          'a purchase finished a millisecond before `since`',
          { updatedAt: new Date(SINCE.getTime() - 1) },
          [],
        ],
        ['a purchase with no write time', {}, ['updatedAt']],
        [
          'a purchase whose write time is text',
          { updatedAt: '2026-11-17T05:00:00.000Z' },
          [],
        ],
        [
          'a purchase still ready',
          { legacy_point_reconciliation_status: 'ready' },
          [],
        ],
        [
          'a quarantined purchase',
          { legacy_point_reconciliation_status: 'quarantined' },
          [],
        ],
        [
          'a purchase with no reconciliation status',
          {},
          ['legacy_point_reconciliation_status'],
        ],
      ];

      it.each(FINISHED_DECOYS)(
        'does not count %s, which meets every other condition',
        async (_label, over, omit) => {
          await h.storeConversions([
            finishedRow(1),
            finishedRow(9, over, omit),
          ]);

          await expect(
            answer(h.port().countFinishedPurchases(SINCE)),
          ).resolves.toBe(1);
        },
      );

      it('counts a marked purchase like any other', async () => {
        await h.storeConversions([
          finishedRow(1),
          markedRow(1, { updatedAt: new Date(SINCE.getTime() + HOUR_MS) }),
        ]);

        await expect(
          answer(h.port().countFinishedPurchases(SINCE)),
        ).resolves.toBe(2);
      });

      it('counts every one, however many', async () => {
        await h.storeConversions(
          Array.from({ length: 130 }, (_, i) =>
            finishedRow(i, { _id: hex(2000 + i) }),
          ),
        );

        await expect(
          answer(h.port().countFinishedPurchases(SINCE)),
        ).resolves.toBe(130);
      });

      it('answers zero when nothing finished', async () => {
        await expect(
          answer(h.port().countFinishedPurchases(SINCE)),
        ).resolves.toBe(0);
      });
    });

    describe('offerMaxCaps', () => {
      it('returns the six live cap fields of the offer a purchase joins and nothing else: no store id, no name, no rate', async () => {
        await h.storeOffers([offerRow(1), offerRow(2, {}, ['upsize_max_cap'])]);

        const index = await answer(
          h.port().offerMaxCaps([purchaseOf(1), purchaseOf(2)]),
        );

        expect(index.size).toBe(2);
        const first = capsFor(index, purchaseOf(1));
        expectExactPortRow(first, OFFER_CAP_FIELDS);
        expect(first).toEqual({
          max_cap: 51,
          upsize_max_cap: 121,
          upsize_start_date: '2026-11-01',
          upsize_end_date: '2026-11-30',
          upsize_start_time: '09:00',
          upsize_end_time: '21:00',
        });
        // A field the offer lacks stays a key, with no value.
        const second = capsFor(index, purchaseOf(2));
        expectExactPortRow(second, OFFER_CAP_FIELDS);
        expect(second?.upsize_max_cap).toBeUndefined();
        expect(second?.max_cap).toBe(52);
      });

      it('finds the offer of every purchase of the list, the first and the last included, and no offer no purchase joins', async () => {
        await h.storeOffers([
          offerRow(4),
          offerRow(3),
          offerRow(2),
          offerRow(1),
        ]);

        const purchases = [purchaseOf(1), purchaseOf(2), purchaseOf(3)];
        const index = await answer(h.port().offerMaxCaps(purchases));

        expect(index.size).toBe(3);
        expect(
          purchases.map((purchase) => capsFor(index, purchase)?.max_cap),
        ).toEqual([51, 52, 53]);
      });

      it('joins a purchase by its catalogue offer id before its own, and a purchase with no source to the Involve offer', async () => {
        await h.storeOffers([offerRow(1), offerRow(2)]);

        const byCatalogue = purchaseOf(9, { catalog_offer_id: 5001 });
        const noSource: MarkedPurchase = { offer_id: 5002 };
        const index = await answer(
          h.port().offerMaxCaps([byCatalogue, noSource]),
        );

        expect(capsFor(index, byCatalogue)?.max_cap).toBe(51);
        expect(capsFor(index, noSource)?.max_cap).toBe(52);
      });

      it("keeps each network's offer apart, and reads an offer with no source as an Involve offer", async () => {
        await h.storeOffers([
          offerRow(1, { source: 'accesstrade', max_cap: 5 }),
          offerRow(1, { _id: hex(890) }, ['source']),
        ]);

        const onInvolve = purchaseOf(1);
        const onAccesstrade = purchaseOf(1, { source: 'accesstrade' });
        const index = await answer(
          h.port().offerMaxCaps([onInvolve, onAccesstrade]),
        );

        expect(index.size).toBe(2);
        expect(capsFor(index, onInvolve)?.max_cap).toBe(51);
        expect(capsFor(index, onAccesstrade)?.max_cap).toBe(5);
      });

      it.each<[string, MarkedPurchase]>([
        [
          'a manual purchase',
          purchaseOf(1, { catalog_offer_source: 'manual' }),
        ],
        [
          'a purchase made from a manual shop link',
          purchaseOf(1, { attribution_source: 'shop_detail_manual' }),
        ],
        [
          'a purchase whose offer id is text',
          purchaseOf(1, { offer_id: '5001' }),
        ],
        ['a purchase with no offer id', { source: 'involve' }],
      ])('joins no offer for %s', async (_label, purchase) => {
        await h.storeOffers([offerRow(1)]);

        const index = await answer(h.port().offerMaxCaps([purchase]));

        expect(index.size).toBe(0);
      });

      it('answers an empty index for no purchase', async () => {
        await h.storeOffers([offerRow(1)]);

        expect((await answer(h.port().offerMaxCaps([]))).size).toBe(0);
      });
    });

    describe('a store failure', () => {
      it.each<[string, (port: ReferralDigestsPort) => Promise<unknown>]>([
        ['waitingBonuses', (p) => p.waitingBonuses(CUTOFF)],
        ['friendOrders', (p) => p.friendOrders([waiting(1)])],
        ['feeSettings', (p) => p.feeSettings()],
        ['referralBonusPercent', (p) => p.referralBonusPercent()],
        ['markedPurchases', (p) => p.markedPurchases()],
        ['countFinishedPurchases', (p) => p.countFinishedPurchases(SINCE)],
        ['offerMaxCaps', (p) => p.offerMaxCaps([purchaseOf(1)])],
      ])('rejects from %s and never answers empty', async (_name, call) => {
        await expectStoreFailure(() => call(h.brokenPort()));
      });
    });
  });
}
