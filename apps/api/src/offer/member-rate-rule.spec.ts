import { ConflictException } from '@nestjs/common';

import * as auditScript from '../../scripts/audit-member-rate-over-partner';
import {
  assertMemberRateForGoLive,
  classifyMemberRates,
  classifyXtraShopRates,
  DEFAULT_SYSTEM_FEE_PERCENT,
  hasMemberRate,
  isMemberRateAbovePartner,
  MEMBER_RATE_MISSING,
  memberCeiling,
  memberRateCheck,
  resolveMemberRateFeePercent,
  xtraMemberCashbackRate,
  xtraPartnerCashbackFloor,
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

describe('the read-only audit uses this rule (#3129)', () => {
  it('re-exports the same classifier and ceiling, so the audit and the admin cannot disagree', () => {
    expect(auditScript.classifyMemberRates).toBe(classifyMemberRates);
    expect(auditScript.memberCeiling).toBe(memberCeiling);
    expect(auditScript.DEFAULT_SYSTEM_FEE_PERCENT).toBe(
      DEFAULT_SYSTEM_FEE_PERCENT,
    );
  });
});

describe('Xtra shop rates after the fee (#3129 item 4 / OPEN-4)', () => {
  it('xtraMemberCashbackRate is partner fraction x (1 - fee), cut on the percent then back to a fraction', () => {
    // 5% partner (0.05) at 30% fee → 3.5% → 0.035
    expect(xtraMemberCashbackRate(0.05, 30)).toBe(0.035);
    // 1.5% → 1.05% → 0.0105
    expect(xtraMemberCashbackRate(0.015, 30)).toBe(0.0105);
    // 71.47% × 0.7 = 50.029 → cut 50.02 → 0.5002
    expect(xtraMemberCashbackRate(0.7147, 30)).toBe(0.5002);
    // 1.05% × 0.7 = 0.735 → cut 0.73 → 0.0073 (never 0.0074)
    expect(xtraMemberCashbackRate(0.0105, 30)).toBe(0.0073);
  });

  it('xtraPartnerCashbackFloor raises a member min so Mongo can filter on the stored partner rate', () => {
    // Want after-fee ≥ 2% (0.02) at 30% fee → stored partner ≥ 0.02 / 0.7
    expect(xtraPartnerCashbackFloor(0.02, 30)).toBeCloseTo(0.02 / 0.7, 10);
    expect(xtraPartnerCashbackFloor(0.035, 30)).toBeCloseTo(0.05, 10);
  });

  it('classifyXtraShopRates flags a raw boosted rate above partner x (1 - fee)', () => {
    // Stored Involve rate is the partner rate; showing it raw exceeds the ceiling.
    const result = classifyXtraShopRates(
      { shopId: 2422275, shopName: 'OPA Official', cashbackRate: 0.05 },
      30,
    );
    expect(result).toMatchObject({
      source: 'involve_shopeextra',
      offer_id: 2422275,
      name: 'OPA Official',
      status: 'over_ceiling',
      percent_ceiling: 3.5,
    });
    expect(result.findings).toEqual([
      {
        field: 'cashbackRate',
        member: '5%',
        ceiling: '3.5%',
        fix: 'Show at most 3.5% after the fee (do not show the raw Involve rate).',
      },
    ]);
    expect(isMemberRateAbovePartner(result)).toBe(true);
  });

  it('classifyXtraShopRates is ok when the shown rate is already the after-fee cut', () => {
    const result = classifyXtraShopRates(
      {
        shopId: 101,
        shopName: 'Cut shop',
        cashbackRate: 0.05,
        shownCashbackRate: 0.035,
      },
      30,
    );
    expect(result.status).toBe('ok');
    expect(result.findings).toEqual([]);
    expect(isMemberRateAbovePartner(result)).toBe(false);
  });
});

describe('upsize rates in the member-rate rule (#3129 item 4)', () => {
  it('flags an upsize percent above the partner ceiling', () => {
    const result = classifyMemberRates(
      {
        commission_store: 2.8,
        commissions: [{ Commission: '4%' }],
        upsize_special_commission: 3.5,
        upsize_product_types: [
          { name: 'Sneakers', commission_info: '3.2' },
          { name: 'Socks', commission_info: '2.5' },
        ],
      },
      30,
    );
    expect(result.status).toBe('over_ceiling');
    expect(result.percent_ceiling).toBe(2.8);
    expect(result.findings.map((f) => f.field)).toEqual([
      'upsize_special_commission',
      'upsize_product_types:Sneakers',
    ]);
  });

  it('flags an upsize cash row above the amount ceiling', () => {
    const result = classifyMemberRates(
      {
        commission_store: 0,
        commissions: [{ Plan: 'USD 9.10' }],
        upsize_product_types: [
          {
            name: 'Annual',
            pay_in: 'cash',
            amount: 9.1,
            currency: 'USD',
          },
        ],
      },
      30,
    );
    expect(result.status).toBe('over_ceiling');
    expect(result.findings).toEqual([
      expect.objectContaining({
        field: 'upsize_product_types:Annual',
        member: 'USD 9.10',
        ceiling: 'USD 6.37',
      }),
    ]);
  });

  it('memberRateCheck reports upsize findings for the save warning', () => {
    const check = memberRateCheck(
      {
        commission_store: 2.8,
        commissions: [{ Commission: '4%' }],
        upsize_product_types: [{ name: 'Boost', commission_info: '3' }],
      },
      30,
    );
    expect(check.above_partner).toBe(true);
    expect(check.findings.map((f) => f.field)).toEqual([
      'upsize_product_types:Boost',
    ]);
  });
});
