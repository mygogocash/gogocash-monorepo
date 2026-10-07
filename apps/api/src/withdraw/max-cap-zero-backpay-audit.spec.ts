import {
  accumulateMaxCapZeroBackpay,
  emptyMaxCapZeroBackpaySummary,
  formatMaxCapZeroBackpayReport,
  runMaxCapZeroBackpayAudit,
  warnOnSafetyLimit,
  type BackpayConversionRow,
} from '../../scripts/audit-max-cap-zero-backpay';
import type { ReadOnlyAuditDb } from '../../scripts/read-only-audit-cli';
import { loadOfferMaxCapIndex } from './conversion-offer-identity.util';

/*
 * #2844: before the Max cap 0 = Off fix (#2837/#2850) reaches production, the
 * owner needs the back-pay it releases: purchases since the cutoff at a 0-cap
 * shop stop being capped at 0 and are capped at the global safety limit
 * instead. This is the count, per currency, in exact minor units.
 */

const CUTOFF = new Date('2026-07-26T16:02:40.000Z');
const POST = new Date('2026-09-01T00:00:00.000Z');
const PRE = new Date('2026-07-01T00:00:00.000Z');
const FEE = { system: 30, max_cap: 1000, referral_bonus_percent: 15 };

const OFFERS = [
  { offer_id: 201, source: 'involve', max_cap: 0 },
  { offer_id: 202, source: 'involve', max_cap: -5 },
  { offer_id: 203, source: 'involve', max_cap: 50 },
  { offer_id: 204, source: 'involve' },
];

let next = 1;
function conversion(
  over: Partial<BackpayConversionRow> = {},
): BackpayConversionRow {
  const id = next++;
  return {
    conversion_id: `c${id}`,
    user_id: `u${id}`,
    offer_id: 201,
    source: 'involve',
    currency: 'THB',
    payout: 100,
    // #3107: Confirmed / withdrawable_now is partner paid only.
    conversion_status: 'paid',
    datetime_conversion: POST,
    ...over,
  };
}

async function summarise(rows: BackpayConversionRow[], fee = FEE) {
  const offerMaxCaps = await loadOfferMaxCapIndex(
    { find: () => ({ lean: async () => OFFERS }) },
    rows,
  );
  return accumulateMaxCapZeroBackpay(emptyMaxCapZeroBackpaySummary(), {
    conversions: rows,
    offerMaxCaps,
    cutoff: CUTOFF,
    fee,
    livePercent: 15,
    keepList: true,
  });
}

describe('accumulateMaxCapZeroBackpay (#2844)', () => {
  it('counts the net after fee as back-pay for a paid (Confirmed) post-cutoff purchase at a 0-cap shop', async () => {
    const s = await summarise([conversion({ payout: 100 })]);
    // 100 - 30% = 70.00; old cap 0 paid 0.00.
    expect(s.backpay.THB.withdrawable_now).toEqual({
      count: 1,
      payout_minor: 10000,
      extra_minor: 7000,
    });
    expect(s.list[0]).toMatchObject({
      conversion_id: 'c' + (next - 1),
      old_minor: 0,
      new_minor: 7000,
      extra_minor: 7000,
      bucket: 'withdrawable_now',
    });
  });

  it('buckets partner-approved-not-paid as pending_later (#3107)', async () => {
    const s = await summarise([
      conversion({ conversion_status: 'approved', payout: 10 }),
    ]);
    expect(s.backpay.THB.pending_later.extra_minor).toBe(700);
    expect(s.backpay.THB.withdrawable_now?.extra_minor ?? 0).toBe(0);
  });

  it('caps the new amount at the global safety limit', async () => {
    const s = await summarise([conversion({ payout: 5000 })]);
    // 5000 - 30% = 3500, safety limit 1000.
    expect(s.backpay.THB.withdrawable_now.extra_minor).toBe(100000);
  });

  it('treats a negative cap as Off too, and removes the negative the old rule produced', async () => {
    const s = await summarise([conversion({ offer_id: 202, payout: 10 })]);
    // old: min(7, -5) = -5.00 ; new: 7.00 ; extra 12.00
    expect(s.backpay.THB.withdrawable_now.extra_minor).toBe(1200);
    expect(s.negative_cap_rows).toBe(1);
  });

  it('skips shops with a positive cap or no cap, pre-cutoff purchases, and quest/referral payouts', async () => {
    const s = await summarise([
      conversion({ offer_id: 203 }),
      conversion({ offer_id: 204 }),
      conversion({ datetime_conversion: PRE }),
      conversion({ datetime_conversion: undefined }),
      conversion({ offer_name: 'reward_conversion_quest' }),
    ]);
    expect(s.backpay).toEqual({});
    expect(s.skipped).toMatchObject({
      not_zero_cap: 2,
      before_cutoff: 2,
      fee_exempt: 1,
    });
  });

  it('splits pending from withdrawable, and never sums rejected purchases', async () => {
    const s = await summarise([
      conversion({ conversion_status: 'pending', payout: 10 }),
      conversion({ conversion_status: 'Paid', payout: 10 }),
      conversion({ conversion_status: 'rejected', payout: 10 }),
    ]);
    expect(s.backpay.THB.pending_later.extra_minor).toBe(700);
    expect(s.backpay.THB.withdrawable_now.extra_minor).toBe(700);
    expect(s.backpay.THB.not_payable).toEqual({
      count: 1,
      payout_minor: 1000,
      extra_minor: 0,
    });
  });

  it('includes manual-link purchases whose click-time snapshot was 0, by currency', async () => {
    const s = await summarise([
      conversion({
        offer_id: 999,
        catalog_offer_source: 'manual',
        catalog_max_cap: 0,
        currency: 'usd',
        payout: 1.01,
      }),
    ]);
    // 1.01 - 30% = 0.707 -> 0.71 USD
    expect(s.backpay.USD.withdrawable_now.extra_minor).toBe(71);
    expect(s.manual_rows).toBe(1);
  });

  it('adds up in integer minor units without float drift', async () => {
    const rows = Array.from({ length: 10 }, () => conversion({ payout: 0.1 }));
    const s = await summarise(rows);
    // each: 0.07 -> 7 minor; 10 rows -> 70 exactly
    expect(s.backpay.THB.withdrawable_now.extra_minor).toBe(70);
    expect(Number.isInteger(s.backpay.THB.withdrawable_now.payout_minor)).toBe(
      true,
    );
  });

  it('rounds each amount once, half-up, from exact integer arithmetic (not float)', async () => {
    // 50.05 x 0.70 = 35.035 exactly -> 35.04. Float gives 35.034999... -> 35.03.
    const s = await summarise([conversion({ payout: 50.05 })]);
    expect(s.backpay.THB.withdrawable_now.extra_minor).toBe(3504);
    // Referral on 35.04 at 15% = 5.256 -> 5.26.
    const r = await summarise([
      conversion({
        payout: 50.05,
        referral_bonus_dispatch_status: 'settled',
        referral_bonus_dispatch_outcome: 'zero_bonus',
      }),
    ]);
    expect(r.referral_owed.THB.owed_minor).toBe(526);
  });

  it('counts settled zero_bonus referral rows that become owed, at the pinned or live rate', async () => {
    const s = await summarise([
      conversion({
        payout: 100,
        referral_bonus_dispatch_status: 'settled',
        referral_bonus_dispatch_outcome: 'zero_bonus',
      }),
      conversion({
        payout: 100,
        referral_bonus_dispatch_status: 'settled',
        referral_bonus_dispatch_outcome: 'zero_bonus',
        referral_bonus_dispatch_percent: 10,
      }),
      conversion({
        payout: 100,
        referral_bonus_dispatch_status: 'settled',
        referral_bonus_dispatch_outcome: 'paid',
      }),
    ]);
    // net 70.00: 15% -> 10.50 ; 10% -> 7.00
    expect(s.referral_owed.THB).toEqual({ count: 2, owed_minor: 1750 });
  });

  it('warns when the safety limit is not positive, because Off would then still pay 0', async () => {
    const s = await summarise([conversion()], { ...FEE, max_cap: 0 });
    expect(s.warnings.join(' ')).toMatch(/feerates\.max_cap/);
  });

  it('warns when there is no safety limit at all, even with no purchases', () => {
    const s = emptyMaxCapZeroBackpaySummary();
    warnOnSafetyLimit(s, {});
    warnOnSafetyLimit(s, {});
    expect(s.warnings).toHaveLength(1);
    expect(s.warnings[0]).toMatch(/uncapped/);
  });
});

describe('formatMaxCapZeroBackpayReport', () => {
  it('prints exact 2 dp totals, the safety limit, and no member ids without --list', async () => {
    const s = await summarise([conversion({ payout: 100 })]);
    s.list = [];
    const text = formatMaxCapZeroBackpayReport(s, {
      fee: FEE,
      zeroCapOffers: [
        { source: 'involve', offer_id: 201, name: 'Shop', max_cap: 0 },
      ],
      cutoff: CUTOFF,
    });
    expect(text).toContain('feerates.max_cap (safety limit): 1000');
    expect(text).toContain('THB withdrawable now: 1 purchase(s), extra 70.00');
    expect(text).toContain('involve:201');
    expect(text).not.toMatch(/\bu\d+\b/);
  });
});

describe('runMaxCapZeroBackpayAudit', () => {
  it('reads feerates, offers and conversions only, and finds 0-cap offers by a numeric filter', async () => {
    const calls: Array<{ name: string; filter: Record<string, unknown> }> = [];
    const rowsFor = (name: string, filter: Record<string, unknown>) => {
      if (name === 'feerates') return [FEE];
      if (name === 'offers' && 'max_cap' in filter)
        return [
          { offer_id: 201, source: 'involve', max_cap: 0, offer_name: 'Shop' },
        ];
      if (name === 'offers') return OFFERS;
      if (name === 'conversions') return [conversion({ payout: 100 })];
      return [];
    };
    const db: ReadOnlyAuditDb = {
      collection: (name) => ({
        find: (filter) => {
          calls.push({ name, filter });
          const rows = rowsFor(name, filter);
          return Object.assign(
            (async function* () {
              yield* rows;
            })(),
            { toArray: async () => rows },
          );
        },
        countDocuments: async () => 0,
      }),
    };
    const { summary, zeroCapOffers } = await runMaxCapZeroBackpayAudit(db, {
      cutoff: CUTOFF,
      keepList: false,
    });
    expect(zeroCapOffers).toHaveLength(1);
    expect(summary.backpay.THB.withdrawable_now.extra_minor).toBe(7000);
    expect(new Set(calls.map((c) => c.name))).toEqual(
      new Set(['feerates', 'offers', 'conversions']),
    );
    expect(calls.find((c) => c.name === 'offers')!.filter).toEqual({
      max_cap: { $type: 'number', $lte: 0 },
    });
  });
});
