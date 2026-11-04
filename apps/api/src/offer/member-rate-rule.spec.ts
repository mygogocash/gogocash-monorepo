import { ConflictException } from '@nestjs/common';

import * as auditScript from '../../scripts/audit-member-rate-over-partner';
import {
  assertMemberRateForGoLive,
  classifyMemberRates,
  DEFAULT_SYSTEM_FEE_PERCENT,
  hasMemberRate,
  isMemberRateAbovePartner,
  MEMBER_RATE_MISSING,
  memberCeiling,
  memberRateCheck,
  partnerPercent,
  resolveMemberRateFeePercent,
  xtraMemberRate,
  xtraPartnerFractionFloor,
} from './member-rate-rule';

/*
 * #3112 S4, owner decision 2 Oct 2026: "One server member-rate rule: partner
 * rate x 70%, cut; a programme cannot go live without it; flag any admin rate
 * above partner x 70%." The 70% is 1 - Fee Structure's system fee (30% by
 * default), the same fee payouts take.
 */

describe('resolveMemberRateFeePercent (#3112 S4)', () => {
  it('uses Fee Structure`s system percent and falls back to 30 (members get 70%)', () => {
    expect(resolveMemberRateFeePercent(30)).toBe(30);
    expect(resolveMemberRateFeePercent(25)).toBe(25);
    expect(resolveMemberRateFeePercent('30')).toBe(30);
    expect(resolveMemberRateFeePercent(0)).toBe(0);
    for (const unusable of [undefined, null, '', 'n/a', -1, 100, 150, NaN]) {
      expect(resolveMemberRateFeePercent(unusable)).toBe(
        DEFAULT_SYSTEM_FEE_PERCENT,
      );
    }
    expect(DEFAULT_SYSTEM_FEE_PERCENT).toBe(30);
  });
});

describe('memberCeiling (#3112 S4)', () => {
  it('is partner x 70%, cut to 2 decimals with the shared money rule, never rounded', () => {
    expect(memberCeiling(4, 30)).toBe(2.8);
    expect(memberCeiling(4.2, 30)).toBe(2.94);
    // 1.05 x 0.7 = 0.735: rounding would give 0.74; the cut is 0.73.
    expect(memberCeiling(1.05, 30)).toBe(0.73);
    // 0.98 x 0.7 = 0.686 -> 0.68, never 0.69.
    expect(memberCeiling(0.98, 30)).toBe(0.68);
    // Binary noise (9.1 x 0.7 = 6.369999...) never loses a hundredth.
    expect(memberCeiling(9.1, 30)).toBe(6.37);
  });

  it('follows the Fee Structure fee, and an unusable fee counts as 30%', () => {
    expect(memberCeiling(4, 25)).toBe(3);
    expect(memberCeiling(4, Number.NaN)).toBe(2.8);
  });
});

/*
 * #5491: the partner percent the limit is taken from. Get best rate answers
 * with this same number (commission-partner.util.ts), so the two never read
 * a partner's rows differently.
 */
describe('partnerPercent (#5491)', () => {
  it('is the highest percent among the partner rows, exactly as read', () => {
    expect(
      partnerPercent([
        { Commission: '3.5%' },
        { Commission: '4.2857%' },
        { 'New users': '0.49% - 1.47%' },
      ]),
    ).toBe(4.2857);
  });

  it('reads each value whole: a range is its top, and a bare number is a percent', () => {
    expect(partnerPercent([{ Commission: '3-5%' }])).toBe(5);
    expect(partnerPercent([{ Commission: '7.25' }])).toBe(7.25);
    expect(partnerPercent(['6%', 2.5])).toBe(6);
  });

  it('a fixed amount, or a number inside other words, is not a percent', () => {
    expect(
      partnerPercent([{ Commission: '4.2857%' }, { 'New users': 'Up to 12%' }]),
    ).toBe(4.2857);
    expect(
      partnerPercent([
        { Single: 'USD 9.10' },
        '12% for new users',
        'Flat 10 THB',
      ]),
    ).toBeNull();
    expect(partnerPercent([])).toBeNull();
    expect(partnerPercent(undefined)).toBeNull();
  });

  it('is the number the limit is taken from', () => {
    const commissions = [
      { Commission: '4.2857%' },
      { 'New users': 'Up to 12%' },
      { Single: 'USD 9.10' },
    ];

    expect(memberCeiling(partnerPercent(commissions)!, 30)).toBe(2.99);
    expect(classifyMemberRates({ commissions }, 30).percent_ceiling).toBe(2.99);
  });
});

/*
 * #5491 review (H1): AccessTrade writes a percent reward with its sign
 * (`'5%'`) and a fixed reward as a plain number (`{ type: 'CPC', reward: 100
 * }`, the live item in accesstrade.mappers.spec.ts), and its mapper stores
 * that number as sent (`{ CPC: '100' }`). Read as a percent, it put Get best
 * rate at 100 and the limit at 70 at a 30% fee, so Auto suggested 70% where
 * the partner pays 5%, and the limit agreed.
 */
describe('partner rows from AccessTrade, which writes a percent with its sign (#5491 review)', () => {
  const STORED_LIVE_ROW = [{ CPA_SALES: '5%' }, { CPC: '100' }];

  it('a value without % is not a percent: the stored live row reads 5, never 100', () => {
    expect(partnerPercent(STORED_LIVE_ROW, 'accesstrade')).toBe(5);
    expect(partnerPercent([{ CPC: '100' }], 'accesstrade')).toBeNull();
    expect(partnerPercent([{ CPC: 100 }], 'accesstrade')).toBeNull();
    expect(partnerPercent([{ CPS: '3-5%' }], 'accesstrade')).toBe(5);
  });

  it('the limit reads the rows the same way: 3.50 at a 30% fee, so a saved 70% is above it', () => {
    const result = classifyMemberRates(
      {
        source: 'accesstrade',
        commissions: STORED_LIVE_ROW,
        commission_store: 70,
      },
      30,
    );

    expect(result.percent_ceiling).toBe(3.5);
    expect(result.status).toBe('over_ceiling');
  });

  it('a fixed reward written with its currency is an amount, and the percent limit is the same', () => {
    const result = classifyMemberRates(
      {
        source: 'accesstrade',
        commissions: [{ CPA_SALES: '5%' }, { CPC: 'THB 100' }],
      },
      30,
    );

    expect(result.percent_ceiling).toBe(3.5);
    expect(result.amount_ceilings).toEqual({ THB: 70 });
  });

  it('other networks still read a bare number as a percent', () => {
    const optimise = [{ payout: 'CPS 5%' }, { commission: '5' }];

    expect(partnerPercent(optimise, 'optimise')).toBe(5);
    expect(partnerPercent([{ Commission: '7.25' }], 'involve')).toBe(7.25);
    expect(partnerPercent([{ Commission: '7.25' }])).toBe(7.25);
    expect(
      classifyMemberRates({ source: 'optimise', commissions: optimise }, 30)
        .percent_ceiling,
    ).toBe(3.5);
  });
});

/*
 * #5491 review round 2 (M1): Impact writes a percent with its sign too. The
 * bulk CSV import stores `4.25%`, the seed `5%` or `35% - 45%`, and the
 * catalogue refresh `8%`; an amount is `USD 9.10`. Before #5176 the bulk
 * import stored a flat amount with no currency bare (`{ Commission: '5' }`),
 * and #5176 left those rows as they were. Read as a percent, that amount put
 * Get best rate at 5 and Auto at 3.50 on a programme that pays a flat
 * amount, and the limit agreed, so nothing flagged it.
 */
describe('partner rows from Impact, which writes a percent with its sign (#5491 review round 2)', () => {
  const LEGACY_FLAT_ROW = [{ Commission: '5' }];

  it('a flat amount the bulk import stored bare is not a percent: the row has no partner percent', () => {
    expect(partnerPercent(LEGACY_FLAT_ROW, 'impact')).toBeNull();
    expect(partnerPercent([{ Commission: 5 }], 'impact')).toBeNull();
  });

  it('every form an Impact writer stores still reads as it did', () => {
    expect(partnerPercent([{ Commission: '4.25%' }], 'impact')).toBe(4.25);
    expect(partnerPercent([{ Commission: '35% - 45%' }], 'impact')).toBe(45);
    expect(
      partnerPercent(
        [{ Commission: '8%' }, { Commission: 'USD 50.00' }],
        'impact',
      ),
    ).toBe(8);
    expect(
      classifyMemberRates(
        { source: 'impact', commissions: [{ Commission: 'USD 9.10' }] },
        30,
      ).amount_ceilings,
    ).toEqual({ USD: 6.37 });
  });

  it('the limit has no partner percent on that row either: a Cashback is checked by hand, never passed against 3.50', () => {
    const result = classifyMemberRates(
      { source: 'impact', commissions: LEGACY_FLAT_ROW, commission_store: 3.5 },
      30,
    );

    expect(result.percent_ceiling).toBeNull();
    expect(result.status).toBe('not_checkable');
  });
});

describe('hasMemberRate (#3112 S4)', () => {
  it('a headline rate above 0 is a member rate', () => {
    expect(hasMemberRate({ commission_store: 2.8 })).toBe(true);
    expect(hasMemberRate({ commission_store: '2.8' })).toBe(true);
  });

  it.each([
    ['missing', {}],
    ['null', { commission_store: null }],
    ['0', { commission_store: 0 }],
    ['text', { commission_store: 'n/a' }],
  ])('a headline rate that is %s is not', (_label, row) => {
    expect(hasMemberRate(row)).toBe(false);
  });

  it('percent product rows alone are not, while the headline is 0 (the shop page would show the partner rate)', () => {
    expect(
      hasMemberRate({
        commission_store: 0,
        product_type: [{ name: 'Hotels', commission_info: '2.8' }],
      }),
    ).toBe(false);
  });

  it('a fixed-amount programme has one through a cash row with an amount and currency', () => {
    expect(
      hasMemberRate({
        commission_store: 0,
        product_type: [
          { name: 'Plan', pay_in: 'cash', amount: 6.37, currency: 'USD' },
        ],
      }),
    ).toBe(true);
    expect(
      hasMemberRate({
        product_type: [
          { name: 'Plan', pay_in: 'cash', amount: 0, currency: 'USD' },
          { name: 'Plan', pay_in: 'cash', amount: 5, currency: '' },
          { name: 'Heading', is_tagline: true, pay_in: 'cash', amount: 5 },
        ],
      }),
    ).toBe(false);
  });

  it('a partner rate is never a member rate', () => {
    expect(
      hasMemberRate({ commissions: [{ Commission: '4%' }] } as never),
    ).toBe(false);
  });
});

describe('assertMemberRateForGoLive (#3112 S4)', () => {
  it('refuses with 409 MEMBER_RATE_MISSING and an admin-readable reason', () => {
    let refusal: unknown;
    try {
      assertMemberRateForGoLive({ commission_store: 0 });
    } catch (error) {
      refusal = error;
    }

    expect(refusal).toBeInstanceOf(ConflictException);
    expect((refusal as ConflictException).getStatus()).toBe(409);
    expect((refusal as ConflictException).getResponse()).toEqual({
      statusCode: 409,
      code: MEMBER_RATE_MISSING,
      message:
        "Set the member rate (Cashback) before this programme goes live. Without it customers see the partner's full rate.",
    });
  });

  it('lets a programme with a member rate through', () => {
    expect(() =>
      assertMemberRateForGoLive({ commission_store: 2.8 }),
    ).not.toThrow();
  });
});

describe('memberRateCheck (#3112 S4)', () => {
  const agoda = {
    source: 'involve',
    offer_id: 4883,
    offer_name: 'Agoda',
    commission_store: 4.9,
    commissions: [{ Commission: '4.2%' }, { Commission: '1.05%' }],
    product_type: [{ name: 'Hotels', commission_info: '2.94' }],
  };

  it('flags (never blocks) a member rate above partner x 70%', () => {
    expect(memberRateCheck(agoda, 30)).toEqual({
      fee_percent: 30,
      member_share_percent: 70,
      has_member_rate: true,
      above_partner: true,
      status: 'over_ceiling',
      percent_ceiling: 2.94,
      amount_ceilings: {},
      findings: [
        {
          field: 'commission_store',
          member: '4.9%',
          ceiling: '2.94%',
          fix: 'Set commission_store to at most 2.94%.',
        },
      ],
    });
  });

  it('a member rate at the cut ceiling is not above it', () => {
    const check = memberRateCheck({ ...agoda, commission_store: 2.94 }, 30);
    expect(check.above_partner).toBe(false);
    expect(check.status).toBe('ok');
  });

  it('an amount typed as a percent is above the partner', () => {
    const result = classifyMemberRates(
      {
        commission_store: 100,
        commissions: [{ Team: '21%' }, { Single: 'USD 9.10' }],
      },
      30,
    );
    expect(result.status).toBe('fixed_amount_shown_as_percent');
    expect(isMemberRateAbovePartner(result)).toBe(true);
  });

  it('nothing to compare with is not_checkable, never above and never ok', () => {
    const check = memberRateCheck({ commission_store: 2.8 }, 30);
    expect(check.status).toBe('not_checkable');
    expect(check.above_partner).toBe(false);
  });

  it('an unusable fee is read as the 30% fallback', () => {
    expect(memberRateCheck(agoda, Number.NaN).fee_percent).toBe(30);
  });
});

describe('xtraMemberRate (#3129 item 4)', () => {
  it('is the partner percent x (1 - fee), cut to 2 decimals, as a fraction, never rounded', () => {
    // 1.5% x 0.7 = 1.05. Stored fraction 0.015, member fraction 0.0105.
    expect(xtraMemberRate(0.015, 30)).toBe(0.0105);
    // 4.2% x 0.7 = 2.94.
    expect(xtraMemberRate(0.042, 30)).toBe(0.0294);
    // 1.05% x 0.7 = 0.735, cut to 0.73, never 0.74.
    expect(xtraMemberRate(0.0105, 30)).toBe(0.0073);
    expect(xtraMemberRate(0.0105, 30)).not.toBeCloseTo(0.0074, 4);
    // 71.47% x 0.7 = 50.029, cut to 50.02.
    expect(xtraMemberRate(0.7147, 30)).toBe(0.5002);
    expect(xtraMemberRate(0, 30)).toBe(0);
    expect(xtraMemberRate(Number.NaN, 30)).toBe(0);
  });

  it('follows Fee Structure, and an unusable fee counts as 30%', () => {
    expect(xtraMemberRate(0.04, 25)).toBe(0.03);
    expect(xtraMemberRate(0.04, Number.NaN)).toBe(xtraMemberRate(0.04, 30));
  });

  it('the min-rate floor is the lowest partner fraction that still shows that member rate', () => {
    expect(xtraPartnerFractionFloor(0.02, 30)).toBeCloseTo(0.02 / 0.7, 12);
    expect(xtraPartnerFractionFloor(0.02, 0)).toBe(0.02);
    expect(xtraPartnerFractionFloor(0, 30)).toBe(0);
    // A partner fraction at the floor shows at least the member minimum.
    const floor = xtraPartnerFractionFloor(0.02, 30);
    expect(xtraMemberRate(floor, 30)).toBeGreaterThanOrEqual(0.02);
    expect(xtraMemberRate(floor - 0.0000001, 30)).toBeLessThan(0.02);
  });
});

describe('classifyMemberRates upsize and Xtra (#3129 item 4)', () => {
  const partner = {
    source: 'involve',
    offer_id: 4883,
    offer_name: 'Agoda',
    commission_store: 2.94,
    commissions: [{ Commission: '4.2%' }],
  };

  it('flags an upsize above the ceiling and does not change the stored upsize', () => {
    const row = {
      ...partner,
      upsize_special_commission: 4.9,
      upsize_product_types: [{ name: 'Hotels', commission_info: '4.9' }],
    };
    const snapshot = JSON.stringify(row);
    const result = classifyMemberRates(row, 30);
    expect(result.status).toBe('over_ceiling');
    expect(result.findings).toEqual([
      expect.objectContaining({
        field: 'upsize_special_commission',
        member: '4.9%',
        ceiling: '2.94%',
      }),
      expect.objectContaining({
        field: 'upsize_product_type:Hotels',
        member: '4.9%',
        ceiling: '2.94%',
      }),
    ]);
    expect(JSON.stringify(row)).toBe(snapshot);
    expect(isMemberRateAbovePartner(result)).toBe(true);
    // Flag, not a go-live block. A programme with a member rate still goes live.
    expect(() => assertMemberRateForGoLive(row)).not.toThrow();
  });

  it('an upsize at the cut ceiling is not above it', () => {
    const result = classifyMemberRates(
      { ...partner, upsize_special_commission: 2.94 },
      30,
    );
    expect(result.status).toBe('ok');
    expect(result.findings).toEqual([]);
  });

  it('flags an Xtra shop whose stored fraction is above the partner rate, and leaves the fraction', () => {
    const shop = {
      shopId: 1001,
      shopName: 'Boosted',
      cashbackRate: 0.05,
      commissionRateRaw: '0.042',
    };
    const row = { ...partner, xtra_shops: [shop] };
    const result = classifyMemberRates(row, 30);
    expect(result.status).toBe('over_ceiling');
    expect(result.findings).toEqual([
      {
        field: 'xtra:Boosted',
        member: '3.5%',
        ceiling: '2.94%',
        fix: 'Leave the stored partner rate. Members should see at most 2.94%.',
      },
    ]);
    expect(shop.cashbackRate).toBe(0.05);
  });

  it('an Xtra shop in sync with its partner fraction is within the ceiling', () => {
    const result = classifyMemberRates(
      {
        ...partner,
        xtra_shops: [
          {
            shopId: 1001,
            shopName: 'Boosted',
            cashbackRate: 0.042,
            commissionRateRaw: '0.0420',
          },
        ],
      },
      30,
    );
    expect(result.status).toBe('ok');
    expect(result.findings).toEqual([]);
  });
});

describe('the read-only audit uses this rule (#3129)', () => {
  it('re-exports the same classifier and ceiling, so the audit and the admin cannot disagree', () => {
    expect(auditScript.classifyMemberRates).toBe(classifyMemberRates);
    expect(auditScript.memberCeiling).toBe(memberCeiling);
    expect(auditScript.DEFAULT_SYSTEM_FEE_PERCENT).toBe(
      DEFAULT_SYSTEM_FEE_PERCENT,
    );
  });
});
