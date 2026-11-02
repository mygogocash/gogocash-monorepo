import { ConflictException, Logger } from '@nestjs/common';

import {
  enforceMemberRateCeiling,
  MEMBER_RATE_ABOVE_PARTNER,
  memberRateRefusalMessage,
  memberRateRefusals,
  memberRateRefuseMode,
  refusesAboveLimit,
} from './member-rate-refusal';
import { classifyMemberRates } from './member-rate-rule';

/*
 * #4939 (D10, from #3112): once the rate audit is clean, an admin save that
 * raises a member rate above partner x (1 - fee), cut to 2 decimals, is
 * refused. It sits behind MEMBER_RATE_CEILING_REFUSE_ENABLED, off by default.
 */

const ENV = 'MEMBER_RATE_CEILING_REFUSE_ENABLED';

describe('memberRateRefuseMode (#4939)', () => {
  const previous = process.env[ENV];
  afterEach(() => {
    if (previous === undefined) delete process.env[ENV];
    else process.env[ENV] = previous;
  });

  it('only the literal 1 refuses and only the literal dry-run reports', () => {
    expect(memberRateRefuseMode('1')).toBe('refuse');
    expect(memberRateRefuseMode('dry-run')).toBe('dry-run');
  });

  it.each([
    [undefined],
    [''],
    ['0'],
    ['true'],
    [' 1'],
    ['1 '],
    ['DRY-RUN'],
    ['yes'],
  ])('fails closed: %j is off', (raw) => {
    expect(memberRateRefuseMode(raw)).toBe('off');
  });

  it('reads the environment on every call, so a change needs no restart', () => {
    process.env[ENV] = '1';
    expect(memberRateRefuseMode()).toBe('refuse');
    process.env[ENV] = 'dry-run';
    expect(memberRateRefuseMode()).toBe('dry-run');
    delete process.env[ENV];
    expect(memberRateRefuseMode()).toBe('off');
  });
});

describe('memberRateRefusals (#4939)', () => {
  const agoda = {
    source: 'involve',
    offer_id: 4883,
    offer_name: 'Agoda',
    commissions: [{ Commission: '4.2%' }],
    commission_store: 2.94,
    product_type: [],
  };

  it('a Cashback raised above the limit is refused with a plain message (AC 1)', () => {
    const result = memberRateRefusals(
      agoda,
      { ...agoda, commission_store: 4.9 },
      30,
    );
    expect(result.refusals).toEqual([
      { field: 'commission_store', member: '4.9%', ceiling: '2.94%' },
    ]);
    expect(memberRateRefusalMessage(result)).toBe(
      'Cashback 4.9% is above what the partner pays after our 30% fee. Set it to at most 2.94%.',
    );
  });

  it('the limit itself saves, and the limit is cut, not rounded (AC 2)', () => {
    expect(
      memberRateRefusals(agoda, { ...agoda, commission_store: 2.94 }, 30)
        .refusals,
    ).toEqual([]);
    const low = {
      ...agoda,
      commissions: [{ Commission: '1.05%' }],
      commission_store: 0.5,
    };
    expect(
      memberRateRefusals(low, { ...low, commission_store: 0.73 }, 30).refusals,
    ).toEqual([]);
    expect(
      memberRateRefusals(low, { ...low, commission_store: 0.74 }, 30).refusals,
    ).toEqual([
      { field: 'commission_store', member: '0.74%', ceiling: '0.73%' },
    ]);
  });

  it('a cash amount is held to the partner amount after the fee (AC 2)', () => {
    const vpn = {
      source: 'involve',
      commissions: [{ Single: 'USD 9.10' }],
      product_type: [] as unknown[],
    };
    const plan = (amount: number) => ({
      ...vpn,
      product_type: [{ name: 'Plan', pay_in: 'cash', amount, currency: 'USD' }],
    });
    expect(memberRateRefusals(vpn, plan(6.37), 30).refusals).toEqual([]);
    expect(memberRateRefusals(vpn, plan(6.38), 30).refusals).toEqual([
      { field: 'product_type:Plan', member: 'USD 6.38', ceiling: 'USD 6.37' },
    ]);
    expect(
      memberRateRefusalMessage(memberRateRefusals(vpn, plan(6.38), 30)),
    ).toBe(
      'Plan USD 6.38 is above what the partner pays after our 30% fee. Set it to at most USD 6.37.',
    );
  });

  it('product, upsize headline and upsize rows are refused by name in one message (AC 3)', () => {
    const result = memberRateRefusals(
      agoda,
      {
        ...agoda,
        product_type: [{ name: 'Hotels', commission_info: '4.9' }],
        upsize_special_commission: 4.9,
        upsize_product_types: [{ name: 'Flights', commission_info: '3.1' }],
      },
      30,
    );
    expect(result.refusals.map((refusal) => refusal.field)).toEqual([
      'product_type:Hotels',
      'upsize_special_commission',
      'upsize_product_type:Flights',
    ]);
    expect(memberRateRefusalMessage(result)).toBe(
      'These rates are above what the partner pays after our 30% fee: Hotels 4.9% (at most 2.94%); Upsize 4.9% (at most 2.94%); Upsize Flights 3.1% (at most 2.94%).',
    );
  });

  it('a fixed amount typed as a percent is refused with the fixed-amount hint (AC 5)', () => {
    const expressVpn = {
      source: 'involve',
      offer_name: 'Express VPN',
      commissions: [{ Team: '21%' }, { Single: 'USD 9.10' }],
      commission_store: 14.7,
    };
    const result = memberRateRefusals(
      expressVpn,
      { ...expressVpn, commission_store: 100 },
      30,
    );
    expect(result.fixed_amounts).toBe(true);
    expect(memberRateRefusalMessage(result)).toBe(
      'Cashback 100% is above what the partner pays after our 30% fee. Set it to at most 14.7%. The partner pays fixed amounts: enter the member amount per plan.',
    );
  });

  it('lowering a rate that is still above the limit saves (AC 6)', () => {
    expect(
      memberRateRefusals(
        { ...agoda, commission_store: 4.9 },
        { ...agoda, commission_store: 3.5 },
        30,
      ).refusals,
    ).toEqual([]);
  });

  it('an unchanged value saves, even after a fee change lowered the limit (AC 6)', () => {
    const above = { ...agoda, commission_store: 4.9 };
    expect(memberRateRefusals(above, { ...above }, 30).refusals).toEqual([]);
    // 2.94 was the limit at 30%; at 40% the limit is 2.52.
    expect(memberRateRefusals(agoda, { ...agoda }, 40).refusals).toEqual([]);
  });

  it('a row the save does not raise never blocks the rest of the save (AC 6)', () => {
    const stored = {
      ...agoda,
      product_type: [{ name: 'Hotels', commission_info: '4.9' }],
    };
    expect(
      memberRateRefusals(stored, { ...stored, commission_store: 2.5 }, 30)
        .refusals,
    ).toEqual([]);
  });

  it('a renamed row is a new row (AC 6)', () => {
    const stored = {
      ...agoda,
      product_type: [{ name: 'Hotels', commission_info: '4.9' }],
    };
    expect(
      memberRateRefusals(
        stored,
        {
          ...stored,
          product_type: [{ name: 'Rooms', commission_info: '4.9' }],
        },
        30,
      ).refusals,
    ).toEqual([
      { field: 'product_type:Rooms', member: '4.9%', ceiling: '2.94%' },
    ]);
  });

  it('two rows with the same name: raising the lower one to the higher one is refused', () => {
    const stored = {
      ...agoda,
      product_type: [
        { name: 'Hotels', commission_info: '4.9' },
        { name: 'Hotels', commission_info: '2' },
      ],
    };
    expect(
      memberRateRefusals(
        stored,
        {
          ...stored,
          product_type: [
            { name: 'Hotels', commission_info: '4.9' },
            { name: 'Hotels', commission_info: '4.9' },
          ],
        },
        30,
      ).refusals,
    ).toEqual([
      { field: 'product_type:Hotels', member: '4.9%', ceiling: '2.94%' },
    ]);
  });

  it('a percent row turned into a cash row is a new value', () => {
    const stored = {
      source: 'involve',
      commissions: [{ Team: '21%' }, { Single: 'USD 9.10' }],
      product_type: [{ name: 'Plan', commission_info: '7' }],
    };
    expect(
      memberRateRefusals(
        stored,
        {
          ...stored,
          product_type: [
            { name: 'Plan', pay_in: 'cash', amount: 7, currency: 'USD' },
          ],
        },
        30,
      ).refusals,
    ).toEqual([
      { field: 'product_type:Plan', member: 'USD 7.00', ceiling: 'USD 6.37' },
    ]);
  });

  it('a new programme (nothing stored) is checked as raised from nothing', () => {
    expect(
      memberRateRefusals(null, { ...agoda, commission_store: 4.9 }, 30)
        .refusals,
    ).toEqual([
      { field: 'commission_store', member: '4.9%', ceiling: '2.94%' },
    ]);
  });

  it('a raise of less than 0.01 past the limit is refused, and the message shows the value as typed', () => {
    const result = memberRateRefusals(
      agoda,
      { ...agoda, commission_store: 2.944 },
      30,
    );
    expect(result.refusals).toEqual([
      { field: 'commission_store', member: '2.944%', ceiling: '2.94%' },
    ]);
    expect(memberRateRefusalMessage(result)).toBe(
      'Cashback 2.944% is above what the partner pays after our 30% fee. Set it to at most 2.94%.',
    );
  });

  it('for a new row, the refusals are exactly the values the brand page shows above the limit', () => {
    const row = {
      source: 'involve',
      commissions: [{ Team: '4.2%' }, { Single: 'USD 9.10' }],
      commission_store: 4.9,
      product_type: [
        { name: 'Hotels', commission_info: '4.9' },
        { name: 'Flights', minimum: '3.1%' },
        { name: 'Heading', is_tagline: true, commission_info: '9' },
        { name: 'Cars', commission_info: '1.5' },
        { name: ' ', commission_info: '3' },
        { name: 'Plan', pay_in: 'cash', amount: 6.38, currency: 'usd' },
        { name: 'Basic', pay_in: 'cash', amount: 6.37, currency: 'USD' },
      ],
      upsize_special_commission: '4.9%',
      upsize_product_types: [{ name: 'Hotels', commission_info: '3.1' }],
    };
    const shown = classifyMemberRates(row, 30)
      .findings.filter((finding) => finding.ceiling !== null)
      .map(({ field, member, ceiling }) => ({ field, member, ceiling }));

    expect(shown).toHaveLength(7);
    expect(memberRateRefusals(null, row, 30).refusals).toEqual(shown);
  });

  it('never refuses a Create Brand (manual) row (AC 7)', () => {
    const manual = { ...agoda, source: 'manual' };
    expect(
      memberRateRefusals(manual, { ...manual, commission_store: 4.9 }, 30)
        .refusals,
    ).toEqual([]);
  });

  it('never refuses a rate with no partner rate to compare with (AC 7, paste attach)', () => {
    const pasted = { source: 'impact', commissions: [], commission_store: 0 };
    expect(
      memberRateRefusals(pasted, { ...pasted, commission_store: 4.9 }, 30)
        .refusals,
    ).toEqual([]);
  });

  it('never refuses an Xtra shop finding (AC 7)', () => {
    const withShop = {
      ...agoda,
      xtra_shops: [
        {
          shopId: 1001,
          shopName: 'Boosted',
          cashbackRate: 0.05,
          commissionRateRaw: '0.042',
        },
      ],
    };
    expect(memberRateRefusals(agoda, withShop, 30).refusals).toEqual([]);
  });
});

describe('enforceMemberRateCeiling (#4939)', () => {
  const stored = {
    source: 'involve',
    offer_id: 4883,
    commissions: [{ Commission: '4.2%' }],
    commission_store: 2.94,
  };
  const raised = { ...stored, commission_store: 4.9 };
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
  });
  afterEach(() => logSpy.mockRestore());

  it('at 1, refuses with 409 MEMBER_RATE_ABOVE_PARTNER and the plain message', () => {
    let refusal: unknown;
    try {
      enforceMemberRateCeiling({
        mode: 'refuse',
        before: stored,
        after: raised,
        feePercent: 30,
        offerId: 'offer-1',
        path: 'update-offer',
      });
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(ConflictException);
    expect((refusal as ConflictException).getResponse()).toEqual({
      statusCode: 409,
      code: MEMBER_RATE_ABOVE_PARTNER,
      message:
        'Cashback 4.9% is above what the partner pays after our 30% fee. Set it to at most 2.94%.',
    });
    expect(MEMBER_RATE_ABOVE_PARTNER).toBe('MEMBER_RATE_ABOVE_PARTNER');
  });

  it('at 1, a save that raises nothing passes', () => {
    expect(
      enforceMemberRateCeiling({
        mode: 'refuse',
        before: stored,
        after: { ...stored },
        feePercent: 30,
        offerId: 'offer-1',
        path: 'update-offer',
      }),
    ).toBe(false);
  });

  it('at dry-run, saves and logs what it would refuse (ids and field names only)', () => {
    expect(
      enforceMemberRateCeiling({
        mode: 'dry-run',
        before: stored,
        after: raised,
        feePercent: 30,
        offerId: 'offer-1',
        path: 'integration-patch',
      }),
    ).toBe(true);
    expect(logSpy).toHaveBeenCalledWith(
      'member_rate_refuse_dry_run offer=offer-1 path=integration-patch fields=commission_store',
    );
  });

  it('off, nothing is checked or logged', () => {
    expect(
      enforceMemberRateCeiling({
        mode: 'off',
        before: stored,
        after: raised,
        feePercent: 30,
        offerId: 'offer-1',
        path: 'update-offer',
      }),
    ).toBe(false);
    expect(logSpy).not.toHaveBeenCalled();
  });
});

/*
 * #5176 (review L1 of #5142): the brand page's "New saves above it are
 * refused." must agree with the save. On each row, at `1`, it is true exactly
 * when raising that row's values from nothing would be refused.
 */
describe('refusesAboveLimit (#5176)', () => {
  const xtra = [
    { shopName: 'Boosted', cashbackRate: 0.05, commissionRateRaw: '0.042' },
  ];
  it.each([
    [
      'manual',
      {
        source: 'manual',
        commissions: [{ Commission: '4.2%' }],
        commission_store: 4.9,
      },
      false,
    ],
    [
      'Xtra shop only',
      {
        source: 'involve',
        commissions: [{ Commission: '4.2%' }],
        commission_store: 2.94,
        xtra_shops: xtra,
      },
      false,
    ],
    [
      'no partner rate',
      { source: 'impact', commissions: [], commission_store: 4.9 },
      false,
    ],
    [
      'at the limit',
      {
        source: 'involve',
        commissions: [{ Commission: '4.2%' }],
        commission_store: 2.94,
      },
      false,
    ],
    [
      'Cashback above',
      {
        source: 'involve',
        commissions: [{ Commission: '4.2%' }],
        commission_store: 4.9,
      },
      true,
    ],
    [
      'Cashback and an Xtra shop above',
      {
        source: 'involve',
        commissions: [{ Commission: '4.2%' }],
        commission_store: 4.9,
        xtra_shops: xtra,
      },
      true,
    ],
    [
      'USD amount above',
      {
        source: 'impact',
        commissions: [{ Commission: 'USD 9.10' }],
        product_type: [
          { name: 'Plan', pay_in: 'cash', amount: 6.38, currency: 'USD' },
        ],
      },
      true,
    ],
  ])(
    'given %s > then refusesAboveLimit at 1 agrees with the save, and dry-run and off never refuse',
    (_label, row, expected) => {
      const findings = classifyMemberRates(row, 30).findings;

      expect(refusesAboveLimit('refuse', row, findings)).toBe(expected);
      expect(memberRateRefusals(null, row, 30).refusals.length > 0).toBe(
        expected,
      );
      expect(refusesAboveLimit('dry-run', row, findings)).toBe(false);
      expect(refusesAboveLimit('off', row, findings)).toBe(false);
    },
  );
});
