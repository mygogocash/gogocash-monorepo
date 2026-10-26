import {
  accumulateMaxCapZeroBackpay,
  emptyMaxCapZeroBackpaySummary,
  FIX_ON_MAIN_NOTICE,
  formatBackpayCsv,
  formatMaxCapZeroBackpayReport,
  loadOfferMaxCapIndex,
  runMaxCapZeroBackpayAudit,
  warnOnSafetyLimit,
  type BackpayConversionRow,
} from '../../scripts/audit-max-cap-zero-backpay';
import type {
  ReadOnlyAuditDb,
  ReadOnlyCollection,
} from '../../scripts/read-only-audit-cli';
import {
  cappedConversionNet,
  DEFAULT_MAX_CAP_ENFORCE_FROM,
  effectiveMaxCap,
} from './withdraw-conversion-cap';

/*
 * #2837 / D1: the "Max cap 0 = Off" fix is on main, and the founder approved
 * the back-pay it releases. This counts that release: purchases since the
 * cutoff at a 0-cap shop were capped at 0 before the fix and are capped at the
 * global safety limit now. It is that count, per currency, in exact minor
 * units, read-only.
 */

const CUTOFF = DEFAULT_MAX_CAP_ENFORCE_FROM;
const POST = new Date('2026-09-01T00:00:00.000Z');
const PRE = new Date('2026-07-01T00:00:00.000Z');
const FEE = { system: 30, max_cap: 1000, referral_bonus_percent: 15 };

const OFFERS = [
  { offer_id: 201, source: 'involve', max_cap: 0 },
  { offer_id: 202, source: 'involve', max_cap: -5 },
  { offer_id: 203, source: 'involve', max_cap: 50 },
  { offer_id: 204, source: 'involve' },
  { offer_id: 201, source: 'optimise', max_cap: 80 },
];

function cursorOf(rows: Record<string, unknown>[]) {
  return Object.assign(
    (async function* () {
      yield* rows;
    })(),
    { toArray: async () => rows },
  );
}

const offersCollection: ReadOnlyCollection = {
  find: () => cursorOf(OFFERS),
  countDocuments: async () => 0,
};

let next = 1;
function conversion(
  over: Partial<BackpayConversionRow> = {},
): BackpayConversionRow {
  const id = next++;
  return {
    conversion_id: `c${id}`,
    user_id: `68bf99fed9667685c16376${String(id).padStart(2, '0')}`,
    offer_id: 201,
    source: 'involve',
    currency: 'THB',
    payout: 100,
    conversion_status: 'approved',
    datetime_conversion: POST,
    ...over,
  };
}

async function summarise(rows: BackpayConversionRow[], fee = FEE) {
  return accumulateMaxCapZeroBackpay(emptyMaxCapZeroBackpaySummary(), {
    conversions: rows,
    offerMaxCaps: await loadOfferMaxCapIndex(offersCollection, rows),
    cutoff: CUTOFF,
    fee,
    livePercent: 15,
    keepList: true,
  });
}

describe('accumulateMaxCapZeroBackpay (#2844)', () => {
  it('counts the net after fee as back-pay for an approved post-cutoff purchase at a 0-cap shop', async () => {
    const s = await summarise([conversion({ payout: 100 })]);
    // 100 - 30% = 70.00; main pays 0.00 today.
    expect(s.backpay.THB.withdrawable_now).toEqual({
      count: 1,
      payout_minor: 10000,
      extra_minor: 7000,
    });
    expect(s.list[0]).toMatchObject({
      old_minor: 0,
      new_minor: 7000,
      extra_minor: 7000,
      bucket: 'withdrawable_now',
    });
  });

  it('values old as main pays today and new as the fix would, to the wallet formula', async () => {
    for (const payout of [100, 12.34, 0.07, 5000]) {
      const s = await summarise([conversion({ payout })]);
      const row = s.list[0];
      // The rule before #2837: a cap of 0 paid min(net, 0).
      const today = cappedConversionNet(payout, FEE.system, 0);
      const fixed = cappedConversionNet(
        payout,
        FEE.system,
        effectiveMaxCap({
          datetimeConversion: POST,
          cutoff: CUTOFF,
          offerMaxCap: null,
          feeMaxCap: FEE.max_cap,
        }),
      );
      // The wallet works in floats; the audit is exact. At most 0.01 apart.
      expect(Math.abs(row.old_minor - today * 100)).toBeLessThanOrEqual(1);
      expect(Math.abs(row.new_minor - fixed * 100)).toBeLessThanOrEqual(1);
    }
  });

  it('caps the new amount at the global safety limit', async () => {
    const s = await summarise([conversion({ payout: 5000 })]);
    // 5000 - 30% = 3500, safety limit 1000.
    expect(s.backpay.THB.withdrawable_now.extra_minor).toBe(100000);
  });

  it('treats a negative cap as Off too, and removes the negative main produces today', async () => {
    const s = await summarise([conversion({ offer_id: 202, payout: 10 })]);
    // old: min(7, -5) = -5.00 ; new: 7.00 ; extra 12.00
    expect(s.backpay.THB.withdrawable_now.extra_minor).toBe(1200);
    expect(s.negative_cap_rows).toBe(1);
  });

  it('joins the offer by source as the wallet does, so another network reusing the id is not a 0-cap shop', async () => {
    const s = await summarise([conversion({ source: 'optimise' })]);
    expect(s.backpay).toEqual({});
    expect(s.skipped.not_zero_cap).toBe(1);
  });

  it('skips shops with a positive cap or no cap, pre-cutoff purchases, and quest/referral payouts', async () => {
    const s = await summarise([
      conversion({ offer_id: 203 }),
      conversion({ offer_id: 204 }),
      conversion({ datetime_conversion: PRE }),
      // SEC-9: an undated row is judged by when it was stored.
      conversion({ datetime_conversion: undefined, createdAt: PRE }),
      conversion({ offer_name: 'reward_conversion_quest' }),
      conversion({ offer_name: 'referral_bonus_conversion' }),
    ]);
    expect(s.backpay).toEqual({});
    expect(s.skipped).toMatchObject({
      not_zero_cap: 2,
      before_cutoff: 2,
      fee_exempt: 2,
    });
  });

  it('counts an undated row with no stored time, because main caps it (SEC-9)', async () => {
    const s = await summarise([conversion({ datetime_conversion: undefined })]);
    expect(s.backpay.THB.withdrawable_now.count).toBe(1);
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

  it('counts settled zero_bonus referral rows that would turn owed, at the pinned or live rate', async () => {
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
    expect(s.referral_owed.THB).toMatchObject({ count: 2, owed_minor: 1750 });
  });

  it('says which of those the daily debt note already shows as owed today', async () => {
    const s = await summarise([
      // Partner purchase: since #2847 the debt note values it at the shop's
      // live cap, as the wallet pays it, so a 0-cap shop owes nothing there.
      conversion({
        payout: 100,
        referral_bonus_dispatch_status: 'settled',
        referral_bonus_dispatch_outcome: 'zero_bonus',
      }),
      // Manual purchase: the debt note reads the 0 snapshot, so not yet.
      conversion({
        offer_id: 999,
        catalog_offer_source: 'manual',
        catalog_max_cap: 0,
        payout: 100,
        referral_bonus_dispatch_status: 'settled',
        referral_bonus_dispatch_outcome: 'zero_bonus',
      }),
    ]);
    // #2837 / D1: a 0 cap is Off, so the debt note now values both at the
    // global limit (100 after the 30% fee is 70, owed 15% of it) and shows them.
    expect(s.referral_owed.THB).toEqual({
      count: 2,
      owed_minor: 2100,
      already_in_debt_note: 2,
    });
  });

  it('warns when the safety limit is not positive, because Off would then still pay 0', async () => {
    const s = await summarise([conversion()], { ...FEE, max_cap: 0 });
    expect(s.warnings.join(' ')).toMatch(/feerates\.max_cap/);
  });

  it('warns once when there is no safety limit at all, even with no purchases', () => {
    const s = emptyMaxCapZeroBackpaySummary();
    warnOnSafetyLimit(s, {});
    warnOnSafetyLimit(s, {});
    expect(s.warnings).toHaveLength(1);
    expect(s.warnings[0]).toMatch(/pays nothing/);
  });

  it('a non-finite safety limit does not move a post-cutoff 0-cap purchase into before_cutoff, and Off pays nothing (#2837 / D1)', async () => {
    const s = await summarise([conversion({ payout: 100 })], {
      ...FEE,
      max_cap: null,
    });
    expect(s.skipped.before_cutoff).toBe(0);
    expect(s.backpay.THB.withdrawable_now.count).toBe(1);
    expect(s.backpay.THB.withdrawable_now.extra_minor).toBe(0);
  });
});

describe('formatMaxCapZeroBackpayReport', () => {
  it('says the fix is on main, prints exact 2 dp totals and the safety limit, and no member ids', async () => {
    const s = await summarise([conversion({ payout: 100 })]);
    s.list = [];
    const text = formatMaxCapZeroBackpayReport(s, {
      fee: FEE,
      zeroCapOffers: [
        { source: 'involve', offer_id: 201, name: 'Shop', max_cap: 0 },
      ],
      cutoff: CUTOFF,
    });
    expect(text).toContain(FIX_ON_MAIN_NOTICE);
    expect(text).toMatch(/is on main/);
    expect(text).toContain('safety limit Off would use): 1000');
    expect(text).toContain(
      'THB withdrawable at once: 1 purchase(s), extra 70.00',
    );
    expect(text).toContain('involve:201');
    expect(text).not.toMatch(/68bf99fed/);
  });

  it('masks member ids in the --list CSV and repeats the notice', async () => {
    const s = await summarise([conversion({ payout: 100 })]);
    const csv = formatBackpayCsv(s.list);
    expect(csv.split('\n')[0]).toContain('is on main');
    expect(csv).not.toMatch(/68bf99fed/);
    expect(csv).toMatch(/,\.\.\.6376\d{2},/);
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
          return cursorOf(
            rowsFor(name, filter) as unknown as Record<string, unknown>[],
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
