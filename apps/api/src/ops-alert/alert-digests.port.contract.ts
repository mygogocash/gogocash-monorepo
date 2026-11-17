import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';
import {
  QUEST_REWARD_OFFER_NAME,
  REFERRAL_BONUS_OFFER_NAME,
} from 'src/withdraw/synthetic-payout-conversion';

import type { AlertDigestsPort } from './alert-digests.port';

/**
 * The contract every `AlertDigestsPort` adapter keeps (#6401 Part 9). The
 * MongoDB adapter runs it now; a Postgres adapter runs the same suite.
 *
 * Every filter predicate of every read has a decoy: a row that meets every
 * other condition and differs in that one alone, stored newer or older than the
 * wanted row so it would sort ahead of it. Every value of a list a read takes
 * (a role, an offer id, a parent id, a partner source) has a row that only it
 * can match, and every branch of an either-or has a row that meets only that
 * branch. Every limit is shown with one more qualifying row than it allows,
 * stored in an order that is neither the sorted one nor its reverse, with rows
 * that fail a condition stored where they would sort first. Every sort key is
 * shown on rows that tie. A store failure rejects with an error whose message
 * is not the unfinished-port sentinel, so the red run, which points the port at
 * a stub that throws it, fails on the assertion. Data is synthetic.
 */
const UNBUILT_PORT_SENTINEL = 'alert-digests port is not built';

type Row = Record<string, unknown>;

export interface AlertDigestsContractHarness {
  port(): AlertDigestsPort;
  reset(): Promise<void>;
  /**
   * Conversions, written outside the port. `_id` and `user_id` are 24-digit
   * hex text here, and the harness stores each in the store's own id kind. A
   * key a row lacks is absent, and a key set to null is stored as null.
   */
  storeConversions(rows: Row[]): Promise<void>;
  /** Offers, written outside the port. `_id` and `brand_id` are hex text. */
  storeOffers(rows: Row[]): Promise<void>;
  /** Withdrawals, written outside the port. `_id`, `user_id` and `parent_withdraw_id` are hex text. */
  storeWithdrawals(rows: Row[]): Promise<void>;
  /** Admins, written outside the port. `_id` is hex text. */
  storeAdmins(rows: Row[]): Promise<void>;
  /** A port over a store whose every read fails. */
  brokenPort(): AlertDigestsPort;
}

/** A 24-digit hex id, the text of a row, member or parent id. */
const hex = (n: number): string => `6551e${String(n).padStart(19, '0')}`;

/** `base` with `over` on top, and the keys in `omit` removed so they are absent. */
function row(base: Row, over: Row = {}, omit: string[] = []): Row {
  const merged = { ...base, ...over };
  for (const key of omit) delete merged[key];
  return merged;
}

/** A day of November 2026, at 05:00 UTC. */
const day = (d: number): Date => new Date(Date.UTC(2026, 10, d, 5));

const HOUR_MS = 60 * 60 * 1000;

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

// ---- the stored rows ----------------------------------------------------------

/** A conversion frozen for a missing click record. Row `n` was bought on day `n`, so a higher `n` is newer. */
const onHoldRow = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(100 + n),
      conversion_id: 8842000 + n,
      offer_name: `Shopee TH ${n}`,
      source: 'involve',
      user_id: hex(900 + n),
      conversion_status: 'quarantined',
      flag_reason: 'unmatched_attribution',
      datetime_conversion: day(n),
      aff_sub1: `guest-${n}`,
      updatedAt: day(n),
    },
    over,
    omit,
  );

/** The cutoff of the overdue read: Monday 16 Nov 2026, 12:00 in Bangkok. */
const CUTOFF = new Date('2026-11-16T05:00:00.000Z');

/** A pending conversion bought on day 1, long before `CUTOFF`. */
const pendingRow = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(200 + n),
      conversion_id: 7000 + n,
      offer_id: 10,
      offer_name: 'Shopee TH - CPS',
      source: 'involve',
      user_id: hex(950 + n),
      conversion_status: 'pending',
      datetime_conversion: day(1),
      aff_sub1: `guest-${n}`,
    },
    over,
    omit,
  );

/** An offer whose partner offer id is `10 * n`. */
const offerRow = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(300 + n),
      offer_id: 10 * n,
      merchant_id: 500 + n,
      offer_name: `Shop ${n}`,
      offer_name_display: `Shop ${n} Display`,
      source: 'involve',
      brand_id: hex(400 + n),
      tracking_period_mode: 'manual',
      tracking_mode: 'manual',
      confirm_mode: 'manual',
      tracking_days: 30,
      confirm_days: 30,
      validation_terms: 14,
      payment_terms: 45,
      flow_type: 'three_step',
      tracking_subtitle: 'Tracking',
      confirm_subtitle: 'Confirm',
    },
    over,
    omit,
  );

const OFFER_WINDOW_KEYS = [
  'offer_id',
  'offer_name',
  'offer_name_display',
  'tracking_period_mode',
  'tracking_mode',
  'confirm_mode',
  'tracking_days',
  'confirm_days',
  'validation_terms',
  'payment_terms',
  'flow_type',
];

/** The bound of the payment-overdue reads: Tuesday 1 Sep 2026, 07:00 in Bangkok. */
const BY = new Date('2026-09-01T00:00:00.000Z');
const approvedAt = (hoursBefore: number): Date =>
  new Date(BY.getTime() - hoursBefore * HOUR_MS);

/** An approved Involve order the partner has not paid. A higher `n` was approved earlier. */
const paymentRow = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(500 + n),
      conversion_id: 9000 + n,
      offer_id: 77,
      offer_name: 'Shopee TH - CPS',
      source: 'involve',
      user_id: hex(960 + n),
      conversion_status: 'approved',
      partner_status: 'approved',
      partner_approved_at: approvedAt(48 + n),
    },
    over,
    omit,
  );

/** A pending bank-transfer withdrawal. Row `n` was created on day `n`, so a higher `n` is newer. */
const withdrawalRow = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(600 + n),
      user_id: hex(970 + n),
      status: 'pending',
      method: 'bank_transfer',
      currency: 'THB',
      amount_total: 500,
      withdraw_fee_final: 10,
      createdAt: day(n),
      sla_paused_bank_days: 2,
      payout_correction_requested_at: day(n),
      payout_correction_corrected_at: day(n + 1),
      account_number: `123-4-5678${n}`,
      account_name: `Member ${n}`,
      bank_name: 'Kasikorn',
      updatedAt: day(n),
    },
    over,
    omit,
  );

const WITHDRAWAL_KEYS = [
  '_id',
  'user_id',
  'method',
  'currency',
  'amount_total',
  'withdraw_fee_final',
  'createdAt',
  'status',
  'sla_paused_bank_days',
  'payout_correction_requested_at',
  'payout_correction_corrected_at',
];

/** The MyCashback half of withdrawal `parent`. */
const halfRow = (
  n: number,
  parent: number,
  over: Row = {},
  omit: string[] = [],
): Row =>
  row(
    {
      _id: hex(700 + n),
      parent_withdraw_id: hex(600 + parent),
      user_id: hex(970 + parent),
      method: 'mycashback',
      currency: 'THB',
      amount_total: 40,
      status: 'pending',
      createdAt: day(n),
    },
    over,
    omit,
  );

/** An admin holding the super-admin role (console spelling). */
const adminRow = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(800 + n),
      username: `admin${n}`,
      email: `admin${n}@gogocash.co`,
      role: 'super_admin',
      session_version: 0,
    },
    over,
    omit,
  );

const SUPER_ADMIN_ROLES = ['superadmin', 'super_admin'];

const conversionIds = (
  rows: Array<{ conversion_id?: number | string }>,
): Array<number | string | undefined> => rows.map((r) => r.conversion_id);

/** A sorted copy, for a read whose order the port does not promise. */
const sortedNumbers = (values: Array<number | string | undefined>): number[] =>
  values.map(Number).sort((a, b) => a - b);

export function describeAlertDigestsPortContract(
  name: string,
  harness: () => AlertDigestsContractHarness,
): void {
  describe(`AlertDigestsPort contract: ${name}`, () => {
    let h: AlertDigestsContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('onHoldConversions and countOnHoldConversions', () => {
      it('returns a frozen conversion with the fields the digest reads and nothing else: the member as text, no store id, no tag', async () => {
        await h.storeConversions([
          onHoldRow(1),
          onHoldRow(2, {}, ['source', 'offer_name', 'user_id']),
        ]);

        const found = await h.port().onHoldConversions(10);

        expectPlainRow(found);
        expect(found).toHaveLength(2);
        const byConversion = Object.fromEntries(
          found.map((each) => [String(each.conversion_id), each]),
        );
        expectExactPortRow(byConversion['8842001'], [
          'conversion_id',
          'offer_name',
          'source',
          'user_id',
          'datetime_conversion',
        ]);
        expect(byConversion['8842001']).toEqual({
          conversion_id: 8842001,
          offer_name: 'Shopee TH 1',
          source: 'involve',
          user_id: hex(901),
          datetime_conversion: day(1),
        });
        expectExactPortRow(byConversion['8842002'], [
          'conversion_id',
          'datetime_conversion',
        ]);
      });

      const ON_HOLD_DECOYS: Decoy[] = [
        [
          'a conversion frozen for another reason',
          { flag_reason: 'activation_mismatch' },
          [],
        ],
        ['a conversion with no freeze reason', {}, ['flag_reason']],
        [
          'a conversion in another status',
          { conversion_status: 'pending' },
          [],
        ],
        ['a conversion with no status', {}, ['conversion_status']],
      ];

      it.each(ON_HOLD_DECOYS)(
        'leaves out %s, which meets every other condition, from the list and from the count',
        async (_label, over, omit) => {
          await h.storeConversions([onHoldRow(1), onHoldRow(9, over, omit)]);

          expect(conversionIds(await h.port().onHoldConversions(10))).toEqual([
            8842001,
          ]);
          await expect(h.port().countOnHoldConversions()).resolves.toBe(1);
        },
      );

      it('lists the newest `limit` conversions, newest first, and counts every one that qualifies', async () => {
        // Five qualify for a limit of four, stored in an order that is
        // neither the sorted one nor its reverse. Two decoys newer than all
        // of them are out for one reason each, so the limit counts only
        // conversions that qualify.
        await h.storeConversions([
          onHoldRow(3),
          onHoldRow(5),
          onHoldRow(1),
          onHoldRow(4),
          onHoldRow(2),
          onHoldRow(8, { flag_reason: 'activation_mismatch' }),
          onHoldRow(9, { conversion_status: 'pending' }),
        ]);

        const found = await h.port().onHoldConversions(4);

        expect(conversionIds(found)).toEqual([
          8842005, 8842004, 8842003, 8842002,
        ]);
        await expect(h.port().countOnHoldConversions()).resolves.toBe(5);
      });

      it('counts every conversion that qualifies, however many, beyond the 50 the digest lists', async () => {
        await h.storeConversions(
          Array.from({ length: 55 }, (_, i) =>
            onHoldRow(1 + (i % 25), {
              _id: hex(1000 + i),
              conversion_id: 8850000 + i,
            }),
          ),
        );

        expect(await h.port().onHoldConversions(50)).toHaveLength(50);
        await expect(h.port().countOnHoldConversions()).resolves.toBe(55);
      });

      it('keeps conversions that were bought at the same time together, in no promised order', async () => {
        await h.storeConversions([
          onHoldRow(1),
          onHoldRow(4, { datetime_conversion: day(3) }),
          onHoldRow(3),
          onHoldRow(5),
        ]);

        const ids = conversionIds(await h.port().onHoldConversions(10));

        expect(ids.slice(0, 1)).toEqual([8842005]);
        expect(sortedNumbers(ids.slice(1, 3))).toEqual([8842003, 8842004]);
        expect(ids.slice(3)).toEqual([8842001]);
      });

      it('answers an empty list and a zero when nothing is frozen', async () => {
        await expect(h.port().onHoldConversions(10)).resolves.toEqual([]);
        await expect(h.port().countOnHoldConversions()).resolves.toBe(0);
        await h.storeConversions([
          onHoldRow(1, { conversion_status: 'approved' }),
        ]);
        await expect(h.port().onHoldConversions(10)).resolves.toEqual([]);
        await expect(h.port().countOnHoldConversions()).resolves.toBe(0);
      });
    });

    describe('overdueCandidateConversions', () => {
      it('returns a pending conversion with the fields the digest reads and nothing else: no member, no store id, no tag', async () => {
        await h.storeConversions([
          pendingRow(1),
          pendingRow(2, {}, [
            'offer_id',
            'offer_name',
            'source',
            'conversion_id',
          ]),
        ]);

        const found = await h.port().overdueCandidateConversions(CUTOFF);

        expectPlainRow(found);
        expect(found).toHaveLength(2);
        const rich = found.find((each) => each.conversion_id === 7001);
        const sparse = found.find((each) => each.conversion_id === undefined);
        expectExactPortRow(rich, [
          'conversion_id',
          'offer_id',
          'offer_name',
          'source',
          'datetime_conversion',
        ]);
        expect(rich).toEqual({
          conversion_id: 7001,
          offer_id: 10,
          offer_name: 'Shopee TH - CPS',
          source: 'involve',
          datetime_conversion: day(1),
        });
        expectExactPortRow(sparse, ['datetime_conversion']);
      });

      const OVERDUE_DECOYS: Decoy[] = [
        ['an approved conversion', { conversion_status: 'approved' }, []],
        ['a conversion with no status', {}, ['conversion_status']],
        ['a referral bonus', { offer_name: REFERRAL_BONUS_OFFER_NAME }, []],
        [
          'a conversion bought one millisecond after the cutoff',
          { datetime_conversion: new Date(CUTOFF.getTime() + 1) },
          [],
        ],
        ['a conversion with no purchase date', {}, ['datetime_conversion']],
        [
          'a conversion whose purchase date is null',
          { datetime_conversion: null },
          [],
        ],
      ];

      it.each(OVERDUE_DECOYS)(
        'leaves out %s, which meets every other condition',
        async (_label, over, omit) => {
          await h.storeConversions([pendingRow(1), pendingRow(9, over, omit)]);

          expect(
            conversionIds(await h.port().overdueCandidateConversions(CUTOFF)),
          ).toEqual([7001]);
        },
      );

      it('keeps a conversion bought exactly at the cutoff, one with no offer name, and a quest reward: only the referral bonus is left out by name', async () => {
        await h.storeConversions([
          pendingRow(1, { datetime_conversion: CUTOFF }),
          pendingRow(2, {}, ['offer_name']),
          pendingRow(3, { offer_name: QUEST_REWARD_OFFER_NAME }),
          pendingRow(4, { offer_name: 'Another shop' }),
        ]);

        const found = await h.port().overdueCandidateConversions(CUTOFF);

        expect(sortedNumbers(conversionIds(found))).toEqual([
          7001, 7002, 7003, 7004,
        ]);
      });

      it('has no limit and promises no order: every pending conversion that qualifies comes back', async () => {
        await h.storeConversions(
          Array.from({ length: 120 }, (_, i) => pendingRow(i + 1)),
        );

        const found = await h.port().overdueCandidateConversions(CUTOFF);

        expect(sortedNumbers(conversionIds(found))).toEqual(
          Array.from({ length: 120 }, (_, i) => 7001 + i),
        );
      });

      it('answers an empty list when nothing is pending', async () => {
        await expect(
          h.port().overdueCandidateConversions(CUTOFF),
        ).resolves.toEqual([]);
      });
    });

    describe('offerTrackingWindows', () => {
      it('returns the tracking-window fields of an offer and nothing else: no store id, source, brand or subtitle', async () => {
        await h.storeOffers([
          offerRow(1),
          offerRow(
            3,
            {},
            OFFER_WINDOW_KEYS.filter((key) => key !== 'offer_id'),
          ),
        ]);

        const found = await h.port().offerTrackingWindows([10, 30]);

        expectPlainRow(found);
        expect(found).toHaveLength(2);
        const full = found.find((each) => each.offer_id === 10);
        const bare = found.find((each) => each.offer_id === 30);
        expectExactPortRow(full, OFFER_WINDOW_KEYS);
        expect(full).toEqual({
          offer_id: 10,
          offer_name: 'Shop 1',
          offer_name_display: 'Shop 1 Display',
          tracking_period_mode: 'manual',
          tracking_mode: 'manual',
          confirm_mode: 'manual',
          tracking_days: 30,
          confirm_days: 30,
          validation_terms: 14,
          payment_terms: 45,
          flow_type: 'three_step',
        });
        expectExactPortRow(bare, ['offer_id']);
      });

      it('returns every offer of every listed id, under any source, and no offer of another id', async () => {
        await h.storeOffers([
          offerRow(1),
          offerRow(2, { offer_id: 10, source: 'optimise' }),
          offerRow(3),
          offerRow(4),
        ]);

        const found = await h.port().offerTrackingWindows([10, 30]);

        expect(
          found
            .map(
              (each) => `${String(each.offer_id)}:${String(each.offer_name)}`,
            )
            .sort(),
        ).toEqual(['10:Shop 1', '10:Shop 2', '30:Shop 3']);
      });

      it('finds an offer through the first id of the list and through the last', async () => {
        await h.storeOffers([
          offerRow(1),
          offerRow(2),
          offerRow(3),
          offerRow(4),
        ]);

        expect(
          (await h.port().offerTrackingWindows([10, 20, 30, 40]))
            .map((each) => each.offer_id)
            .sort(),
        ).toEqual([10, 20, 30, 40]);
        expect(
          (await h.port().offerTrackingWindows([40])).map(
            (each) => each.offer_id,
          ),
        ).toEqual([40]);
        expect(
          (await h.port().offerTrackingWindows([10])).map(
            (each) => each.offer_id,
          ),
        ).toEqual([10]);
      });

      it('answers an empty list for an empty list of ids, and for ids no offer has', async () => {
        await h.storeOffers([offerRow(1)]);

        await expect(h.port().offerTrackingWindows([])).resolves.toEqual([]);
        await expect(h.port().offerTrackingWindows([99])).resolves.toEqual([]);
      });
    });

    describe('countPaymentOverdueConversions and paymentOverdueConversions', () => {
      const PAYMENT_DECOYS: Decoy[] = [
        ['a pending conversion', { conversion_status: 'pending' }, []],
        ['a conversion with no status', {}, ['conversion_status']],
        ['a conversion from another partner', { source: 'optimise' }, []],
        ['a conversion whose id is zero', { conversion_id: 0 }, []],
        ['a conversion whose id is negative', { conversion_id: -5 }, []],
        ['a conversion with no id', {}, ['conversion_id']],
        [
          'a conversion the partner paid',
          { partner_paid_at: approvedAt(1) },
          [],
        ],
        ['a conversion the partner marks paid', { partner_status: 'paid' }, []],
        [
          'a conversion with an open reversal',
          { partner_reversal_open_at: approvedAt(1) },
          [],
        ],
        ['a synthetic reward', { quest_synthetic_reward: true }, []],
        ['a quest-reward payout', { offer_name: QUEST_REWARD_OFFER_NAME }, []],
        ['a referral bonus', { offer_name: REFERRAL_BONUS_OFFER_NAME }, []],
        [
          'a conversion approved one millisecond after the bound',
          { partner_approved_at: new Date(BY.getTime() + 1) },
          [],
        ],
        ['a conversion with no approval time', {}, ['partner_approved_at']],
        [
          'a conversion whose approval time is null',
          { partner_approved_at: null },
          [],
        ],
      ];

      it.each(PAYMENT_DECOYS)(
        'leaves out %s, which meets every other condition, from the list and from the count',
        async (_label, over, omit) => {
          // The decoy is approved earliest, so it would sort first.
          await h.storeConversions([paymentRow(1), paymentRow(9, over, omit)]);

          expect(
            conversionIds(await h.port().paymentOverdueConversions(BY, 10)),
          ).toEqual([9001]);
          await expect(
            h.port().countPaymentOverdueConversions(BY),
          ).resolves.toBe(1);
        },
      );

      // Each of these meets the conditions through a path of its own: either
      // spelling of a legacy source, the bound itself, the smallest id above
      // zero, and each way a stamp can be unset.
      const QUALIFYING: Array<[string, Row, string[]]> = [
        ['an Involve order', {}, []],
        ['a legacy order with no source', {}, ['source']],
        ['a legacy order whose source is null', { source: null }, []],
        [
          'an order approved exactly at the bound',
          { partner_approved_at: BY },
          [],
        ],
        ['an order whose id is 1', { conversion_id: 1 }, []],
        ['an order whose paid stamp is null', { partner_paid_at: null }, []],
        ['an order with no partner status', {}, ['partner_status']],
        [
          'an order the partner marks pending',
          { partner_status: 'pending' },
          [],
        ],
        [
          'an order whose reversal stamp is null',
          { partner_reversal_open_at: null },
          [],
        ],
        [
          'an order whose synthetic flag is false',
          { quest_synthetic_reward: false },
          [],
        ],
        ['an order with no offer name', {}, ['offer_name']],
      ];

      it.each(QUALIFYING)(
        'lists %s and counts it',
        async (_label, over, omit) => {
          await h.storeConversions([
            paymentRow(1, over, omit),
            // Approved earliest and failing a condition: it would sort first.
            paymentRow(9, { conversion_status: 'pending' }),
          ]);

          expect(
            conversionIds(await h.port().paymentOverdueConversions(BY, 10)),
          ).toEqual([over.conversion_id ?? 9001]);
          await expect(
            h.port().countPaymentOverdueConversions(BY),
          ).resolves.toBe(1);
        },
      );

      it('returns a conversion with the fields the digest reads and nothing else: no member, no partner state, no store id', async () => {
        // A conversion must have an id above zero to be overdue, so the
        // sparse row keeps its id and lacks the two fields that may be absent.
        await h.storeConversions([
          paymentRow(1),
          paymentRow(2, {}, ['offer_id', 'offer_name']),
        ]);

        const found = await h.port().paymentOverdueConversions(BY, 10);

        expectPlainRow(found);
        expect(found).toHaveLength(2);
        const rich = found.find((each) => each.conversion_id === 9001);
        const sparse = found.find((each) => each.conversion_id === 9002);
        expectExactPortRow(rich, [
          'conversion_id',
          'offer_id',
          'offer_name',
          'partner_approved_at',
        ]);
        expect(rich).toEqual({
          conversion_id: 9001,
          offer_id: 77,
          offer_name: 'Shopee TH - CPS',
          partner_approved_at: approvedAt(49),
        });
        expectExactPortRow(sparse, ['conversion_id', 'partner_approved_at']);
      });

      it('lists the `limit` oldest approvals, oldest first, and counts every one that qualifies', async () => {
        // Five qualify for a limit of four, stored in an order that is
        // neither the sorted one nor its reverse. Three decoys approved
        // earlier than all of them are out for one reason each, so the limit
        // counts only conversions that qualify.
        await h.storeConversions([
          paymentRow(3),
          paymentRow(1),
          paymentRow(5),
          paymentRow(2),
          paymentRow(4),
          paymentRow(20, { conversion_status: 'pending' }),
          paymentRow(21, { partner_status: 'paid' }),
          paymentRow(22, { source: 'optimise' }),
        ]);

        const found = await h.port().paymentOverdueConversions(BY, 4);

        expect(conversionIds(found)).toEqual([9005, 9004, 9003, 9002]);
        await expect(h.port().countPaymentOverdueConversions(BY)).resolves.toBe(
          5,
        );
      });

      it('counts every conversion that qualifies, however many, beyond the 50 the digest lists', async () => {
        await h.storeConversions(
          Array.from({ length: 55 }, (_, i) =>
            paymentRow(1 + (i % 25), {
              _id: hex(2000 + i),
              conversion_id: 9100000 + i,
            }),
          ),
        );

        expect(await h.port().paymentOverdueConversions(BY, 50)).toHaveLength(
          50,
        );
        await expect(h.port().countPaymentOverdueConversions(BY)).resolves.toBe(
          55,
        );
      });

      it('keeps orders approved at the same time together, in no promised order', async () => {
        // Rows 3 and 4 are both approved 51 hours before the bound.
        await h.storeConversions([
          paymentRow(1),
          paymentRow(4, { partner_approved_at: approvedAt(51) }),
          paymentRow(3),
          paymentRow(5),
        ]);

        const ids = conversionIds(
          await h.port().paymentOverdueConversions(BY, 10),
        );

        expect(ids.slice(0, 1)).toEqual([9005]);
        expect(sortedNumbers(ids.slice(1, 3))).toEqual([9003, 9004]);
        expect(ids.slice(3)).toEqual([9001]);
      });

      it('answers an empty list and a zero when nothing is overdue', async () => {
        await expect(
          h.port().paymentOverdueConversions(BY, 10),
        ).resolves.toEqual([]);
        await expect(h.port().countPaymentOverdueConversions(BY)).resolves.toBe(
          0,
        );
      });
    });

    describe('pendingBankWithdrawals', () => {
      it('returns a withdrawal with the fields the reminder reads and nothing else: the member as text, no bank detail', async () => {
        await h.storeWithdrawals([
          withdrawalRow(1),
          withdrawalRow(2, {}, [
            'user_id',
            'currency',
            'amount_total',
            'withdraw_fee_final',
          ]),
        ]);

        const found = await h.port().pendingBankWithdrawals(10);

        expectPlainRow(found);
        expect(found).toHaveLength(2);
        const full = found.find((each) => each._id === hex(601));
        const sparse = found.find((each) => each._id === hex(602));
        expectExactPortRow(full, WITHDRAWAL_KEYS);
        expect(full).toEqual({
          _id: hex(601),
          user_id: hex(971),
          method: 'bank_transfer',
          currency: 'THB',
          amount_total: 500,
          withdraw_fee_final: 10,
          createdAt: day(1),
          status: 'pending',
          sla_paused_bank_days: 2,
          payout_correction_requested_at: day(1),
          payout_correction_corrected_at: day(2),
        });
        expectExactPortRow(sparse, [
          '_id',
          'method',
          'createdAt',
          'status',
          'sla_paused_bank_days',
          'payout_correction_requested_at',
          'payout_correction_corrected_at',
        ]);
      });

      it('reads the pause fields of a withdrawal that never waited as missing or null', async () => {
        await h.storeWithdrawals([
          withdrawalRow(1, {}, [
            'sla_paused_bank_days',
            'payout_correction_requested_at',
            'payout_correction_corrected_at',
          ]),
          withdrawalRow(2, {
            sla_paused_bank_days: null,
            payout_correction_requested_at: null,
            payout_correction_corrected_at: null,
          }),
        ]);

        const found = await h.port().pendingBankWithdrawals(10);

        expect(found).toHaveLength(2);
        for (const each of found) {
          expect(each.sla_paused_bank_days ?? null).toBeNull();
          expect(each.payout_correction_requested_at ?? null).toBeNull();
          expect(each.payout_correction_corrected_at ?? null).toBeNull();
        }
      });

      const WITHDRAWAL_DECOYS: Decoy[] = [
        [
          'a withdrawal waiting for payout details',
          { status: 'awaiting_payout_details' },
          [],
        ],
        ['an approved withdrawal', { status: 'approved' }, []],
        ['a withdrawal with no status', {}, ['status']],
        ['a withdrawal whose status is padded', { status: ' pending ' }, []],
        ['a withdrawal by another method', { method: 'crypto' }, []],
        ['a withdrawal with no method', {}, ['method']],
        ['a MyCashback half', { parent_withdraw_id: hex(601) }, []],
        [
          'a withdrawal whose own MyCashback void stamp is set',
          { mycashback_voided_at: day(5) },
          [],
        ],
      ];

      it.each(WITHDRAWAL_DECOYS)(
        'leaves out %s, which meets every other condition',
        async (_label, over, omit) => {
          // The decoy is created first, so it would sort first.
          await h.storeWithdrawals([
            withdrawalRow(1, { createdAt: day(9) }),
            withdrawalRow(2, { ...over, createdAt: day(3) }, omit),
          ]);

          expect(
            (await h.port().pendingBankWithdrawals(10)).map((each) => each._id),
          ).toEqual([hex(601)]);
        },
      );

      // Each meets the conditions through a path of its own: no parent field,
      // a parent field that is null, a void stamp that is null, and one that
      // is missing.
      const WITHDRAWAL_QUALIFYING: Array<[string, Row, string[]]> = [
        ['a withdrawal with no parent field', {}, ['parent_withdraw_id']],
        ['a withdrawal whose parent is null', { parent_withdraw_id: null }, []],
        [
          'a withdrawal whose void stamp is null',
          { mycashback_voided_at: null },
          [],
        ],
        ['a withdrawal with no void stamp', {}, ['mycashback_voided_at']],
      ];

      it.each(WITHDRAWAL_QUALIFYING)('lists %s', async (_label, over, omit) => {
        await h.storeWithdrawals([
          withdrawalRow(1, over, omit),
          withdrawalRow(2, { status: 'approved', createdAt: day(0) }),
        ]);

        expect(
          (await h.port().pendingBankWithdrawals(10)).map((each) => each._id),
        ).toEqual([hex(601)]);
      });

      it('lists the `limit` oldest withdrawals, oldest first', async () => {
        // Four qualify for a limit of three, stored in an order that is
        // neither the sorted one nor its reverse. Three decoys created before
        // all of them are out for one reason each, so the limit counts only
        // withdrawals that qualify.
        await h.storeWithdrawals([
          withdrawalRow(3, { createdAt: day(13) }),
          withdrawalRow(1, { createdAt: day(11) }),
          withdrawalRow(4, { createdAt: day(14) }),
          withdrawalRow(2, { createdAt: day(12) }),
          withdrawalRow(7, { createdAt: day(2), status: 'approved' }),
          withdrawalRow(8, { createdAt: day(3), method: 'crypto' }),
          withdrawalRow(9, { createdAt: day(4), parent_withdraw_id: hex(601) }),
        ]);

        const found = await h.port().pendingBankWithdrawals(3);

        expect(found.map((each) => each._id)).toEqual([
          hex(601),
          hex(602),
          hex(603),
        ]);
      });

      it('keeps withdrawals created at the same time together, in no promised order', async () => {
        await h.storeWithdrawals([
          withdrawalRow(1, { createdAt: day(11) }),
          withdrawalRow(4, { createdAt: day(13) }),
          withdrawalRow(3, { createdAt: day(13) }),
          withdrawalRow(5, { createdAt: day(14) }),
        ]);

        const ids = (await h.port().pendingBankWithdrawals(10)).map(
          (each) => each._id,
        );

        expect(ids.slice(0, 1)).toEqual([hex(601)]);
        expect(ids.slice(1, 3).sort()).toEqual([hex(603), hex(604)]);
        expect(ids.slice(3)).toEqual([hex(605)]);
      });

      it('answers an empty list when nothing is pending', async () => {
        await expect(h.port().pendingBankWithdrawals(10)).resolves.toEqual([]);
      });
    });

    describe('liveCompanionWithdrawals', () => {
      it('returns a half with the fields the reminder reads and nothing else: its parent as text, no member, no method', async () => {
        await h.storeWithdrawals([
          halfRow(1, 1),
          halfRow(2, 2, { status: ' Pending ' }, ['amount_total']),
        ]);

        const found = await h
          .port()
          .liveCompanionWithdrawals([hex(601), hex(602)]);

        expectPlainRow(found);
        expect(found).toHaveLength(2);
        const first = found.find(
          (each) => each.parent_withdraw_id === hex(601),
        );
        const second = found.find(
          (each) => each.parent_withdraw_id === hex(602),
        );
        expectExactPortRow(first, [
          'parent_withdraw_id',
          'amount_total',
          'status',
        ]);
        expect(first).toEqual({
          parent_withdraw_id: hex(601),
          amount_total: 40,
          status: 'pending',
        });
        expectExactPortRow(second, ['parent_withdraw_id', 'status']);
        // The status comes as stored, padding and case included.
        expect(second?.status).toBe(' Pending ');
      });

      it('returns every half of every listed parent, and no half of a parent that is not listed', async () => {
        await h.storeWithdrawals([
          halfRow(1, 1),
          halfRow(2, 2),
          halfRow(3, 2, { amount_total: 15.5 }),
          halfRow(4, 3),
        ]);

        const found = await h
          .port()
          .liveCompanionWithdrawals([hex(601), hex(602)]);

        expect(
          found
            .map(
              (each) =>
                `${each.parent_withdraw_id}:${String(each.amount_total)}`,
            )
            .sort(),
        ).toEqual([`${hex(601)}:40`, `${hex(602)}:15.5`, `${hex(602)}:40`]);
      });

      it('finds a half through the first parent of the list and through the last', async () => {
        await h.storeWithdrawals([halfRow(1, 1), halfRow(2, 2), halfRow(3, 3)]);

        const ids = [hex(601), hex(602), hex(603)];
        expect(
          (await h.port().liveCompanionWithdrawals(ids))
            .map((each) => each.parent_withdraw_id)
            .sort(),
        ).toEqual(ids);
        expect(
          (await h.port().liveCompanionWithdrawals([hex(603)])).map(
            (each) => each.parent_withdraw_id,
          ),
        ).toEqual([hex(603)]);
        expect(
          (await h.port().liveCompanionWithdrawals([hex(601)])).map(
            (each) => each.parent_withdraw_id,
          ),
        ).toEqual([hex(601)]);
      });

      it('leaves out a half whose own MyCashback void stamp is set, and keeps one whose stamp is null or missing', async () => {
        await h.storeWithdrawals([
          halfRow(1, 1, { mycashback_voided_at: day(5) }),
          halfRow(2, 1, { mycashback_voided_at: null, amount_total: 11 }),
          halfRow(3, 1, { amount_total: 22 }),
        ]);

        const found = await h.port().liveCompanionWithdrawals([hex(601)]);

        expect(found.map((each) => each.amount_total).sort()).toEqual([11, 22]);
      });

      it('answers an empty list for an empty list of parents, and for parents with no half', async () => {
        await h.storeWithdrawals([halfRow(1, 1)]);

        await expect(h.port().liveCompanionWithdrawals([])).resolves.toEqual(
          [],
        );
        await expect(
          h.port().liveCompanionWithdrawals([hex(699)]),
        ).resolves.toEqual([]);
      });
    });

    describe('adminsWithRoles', () => {
      it('returns an admin with the address and the role and nothing else: no name, no password, no store id', async () => {
        await h.storeAdmins([
          adminRow(1),
          adminRow(2, { role: 'superadmin' }, ['email']),
        ]);

        const found = await h.port().adminsWithRoles(SUPER_ADMIN_ROLES);

        expectPlainRow(found);
        expect(found).toHaveLength(2);
        const withMail = found.find((each) => each.email !== undefined);
        const withoutMail = found.find((each) => each.email === undefined);
        expectExactPortRow(withMail, ['email', 'role']);
        expect(withMail).toEqual({
          email: 'admin1@gogocash.co',
          role: 'super_admin',
        });
        expectExactPortRow(withoutMail, ['role']);
        expect(withoutMail).toEqual({ role: 'superadmin' });
      });

      it('returns an admin holding either spelling of the role, each through a row of its own', async () => {
        await h.storeAdmins([
          adminRow(1, { role: 'super_admin' }),
          adminRow(2, { role: 'superadmin' }),
        ]);

        const found = await h.port().adminsWithRoles(SUPER_ADMIN_ROLES);

        expect(found.map((each) => each.role).sort()).toEqual([
          'super_admin',
          'superadmin',
        ]);
        expect(
          (await h.port().adminsWithRoles(['superadmin'])).map(
            (each) => each.role,
          ),
        ).toEqual(['superadmin']);
        expect(
          (await h.port().adminsWithRoles(['super_admin'])).map(
            (each) => each.role,
          ),
        ).toEqual(['super_admin']);
      });

      const ADMIN_DECOYS: Decoy[] = [
        ['an admin with a viewer role', { role: 'viewer' }, []],
        ['an admin of the approver tier', { role: 'admin' }, []],
        ['an admin with a custom role id', { role: 'custom_role_a1' }, []],
        ['an admin whose role is in another case', { role: 'SUPER_ADMIN' }, []],
        ['an admin with no role', {}, ['role']],
      ];

      it.each(ADMIN_DECOYS)(
        'leaves out %s, who is addressed to nobody here',
        async (_label, over, omit) => {
          await h.storeAdmins([adminRow(1), adminRow(9, over, omit)]);

          expect(
            (await h.port().adminsWithRoles(SUPER_ADMIN_ROLES)).map(
              (each) => each.email,
            ),
          ).toEqual(['admin1@gogocash.co']);
        },
      );

      it('returns every admin with the roles, however many, and whatever else is stored beside them', async () => {
        await h.storeAdmins([
          ...Array.from({ length: 105 }, (_, i) => adminRow(i + 1)),
          adminRow(200, {
            disabled: true,
            deleted_at: day(3),
            scope: { kind: 'hq' },
          }),
        ]);

        const found = await h.port().adminsWithRoles(SUPER_ADMIN_ROLES);

        expect(found).toHaveLength(106);
        expect(found.map((each) => each.email)).toContain(
          'admin200@gogocash.co',
        );
      });

      it('answers an empty list for an empty list of roles, and when no admin holds a role', async () => {
        await h.storeAdmins([adminRow(1)]);

        await expect(h.port().adminsWithRoles([])).resolves.toEqual([]);
        await expect(h.port().adminsWithRoles(['editor'])).resolves.toEqual([]);
      });
    });

    describe('a store failure', () => {
      const AT = new Date('2026-11-15T05:00:00.000Z');
      it.each<[string, (port: AlertDigestsPort) => Promise<unknown>]>([
        ['onHoldConversions', (p) => p.onHoldConversions(5)],
        ['countOnHoldConversions', (p) => p.countOnHoldConversions()],
        [
          'overdueCandidateConversions',
          (p) => p.overdueCandidateConversions(AT),
        ],
        ['offerTrackingWindows', (p) => p.offerTrackingWindows([10])],
        [
          'countPaymentOverdueConversions',
          (p) => p.countPaymentOverdueConversions(AT),
        ],
        [
          'paymentOverdueConversions',
          (p) => p.paymentOverdueConversions(AT, 5),
        ],
        ['pendingBankWithdrawals', (p) => p.pendingBankWithdrawals(5)],
        [
          'liveCompanionWithdrawals',
          (p) => p.liveCompanionWithdrawals([hex(601)]),
        ],
        ['adminsWithRoles', (p) => p.adminsWithRoles(['superadmin'])],
      ])('rejects from %s and never answers empty', async (_name, call) => {
        await expectStoreFailure(() => call(h.brokenPort()));
      });
    });
  });
}
