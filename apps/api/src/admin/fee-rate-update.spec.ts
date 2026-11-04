import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  assertFeeRateUpdate,
  assertReferralBonusWrite,
  buildFeeRateUpdate,
} from './fee-rate-update';
import type { AdminGeoAccess } from './scope/admin-geo-scope';

describe('buildFeeRateUpdate', () => {
  it('normalizes structured values and mirrors THB/USD legacy fields', () => {
    expect(
      buildFeeRateUpdate({
        system: 7,
        global_max_cap_mode: 'fixed',
        global_max_cap_amount: 500,
        global_max_cap_currency: 'thb',
        global_withdraw_fee: 25,
        global_minimum_withdraw: 100,
        global_withdraw_currency: 'thb',
        withdraw_regions: [
          {
            id: ' r-th ',
            countryCode: ' th ',
            currency: 'thb',
            feeWithdraw: 30,
            minimumWithdraw: 100,
            max_cap_mode: 'percent',
            max_cap_percent: 10,
            max_cap_amount: 0,
            max_cap_currency: 'thb',
          },
          {
            id: 'r-us',
            countryCode: 'US',
            currency: 'usd',
            feeWithdraw: 2,
            minimumWithdraw: 20,
          },
        ],
      }),
    ).toEqual({
      system: 7,
      global_max_cap_mode: 'fixed',
      global_max_cap_amount: 500,
      global_max_cap_currency: 'THB',
      global_withdraw_fee: 25,
      global_minimum_withdraw: 100,
      global_withdraw_currency: 'THB',
      withdraw_regions: [
        {
          id: 'r-th',
          countryCode: 'TH',
          currency: 'THB',
          feeWithdraw: 30,
          minimumWithdraw: 100,
          max_cap_mode: 'percent',
          max_cap_percent: 10,
          max_cap_amount: 0,
          max_cap_currency: 'THB',
        },
        {
          id: 'r-us',
          countryCode: 'US',
          currency: 'USD',
          feeWithdraw: 2,
          minimumWithdraw: 20,
          max_cap_mode: 'percent',
          max_cap_percent: 0,
          max_cap_amount: 0,
          max_cap_currency: 'USD',
        },
      ],
      fee_withdraw_thb: 30,
      minimum_withdraw_thb: 100,
      fee_withdraw_usd: 2,
      minimum_withdraw_usd: 20,
    });
  });

  it('preserves explicitly supplied legacy mirrors', () => {
    expect(
      buildFeeRateUpdate({
        fee_withdraw_thb: 99,
        minimum_withdraw_thb: 199,
        withdraw_regions: [
          {
            id: 'r-th',
            countryCode: 'TH',
            currency: 'THB',
            feeWithdraw: 30,
            minimumWithdraw: 100,
          },
        ],
      }),
    ).toMatchObject({
      fee_withdraw_thb: 99,
      minimum_withdraw_thb: 199,
    });
  });

  it('rejects duplicate markets and invalid cap values', () => {
    const region = {
      id: 'r-th',
      countryCode: 'TH',
      currency: 'THB',
      feeWithdraw: 30,
      minimumWithdraw: 100,
    };
    expect(() =>
      buildFeeRateUpdate({
        withdraw_regions: [region, { ...region, id: 'duplicate' }],
      }),
    ).toThrow(/duplicate fee region/i);
    expect(() => buildFeeRateUpdate({ global_max_cap_percent: 101 })).toThrow(
      /between 0 and 100/i,
    );
  });

  it('persists referral_bonus_percent within 0-100 (mirrors the system-fee clamp)', () => {
    expect(buildFeeRateUpdate({ referral_bonus_percent: 12 })).toEqual({
      referral_bonus_percent: 12,
    });
    expect(buildFeeRateUpdate({ referral_bonus_percent: 0 })).toEqual({
      referral_bonus_percent: 0,
    });
  });

  it('rejects a referral_bonus_percent outside 0-100 or non-finite', () => {
    expect(() => buildFeeRateUpdate({ referral_bonus_percent: 101 })).toThrow(
      /between 0 and 100/i,
    );
    expect(() => buildFeeRateUpdate({ referral_bonus_percent: -1 })).toThrow(
      /zero or greater/i,
    );
    expect(() =>
      buildFeeRateUpdate({ referral_bonus_percent: Number.NaN }),
    ).toThrow();
  });

  it('omits referral_bonus_percent from the update when not supplied', () => {
    expect(buildFeeRateUpdate({ system: 5 })).toEqual({ system: 5 });
  });

  describe('withdrawal processing days', () => {
    const both = (from: number, to: number) =>
      buildFeeRateUpdate({
        withdraw_processing_days_min: from,
        withdraw_processing_days_max: to,
      });
    const needBoth = 'withdrawal processing days need both from and to';

    it('sets both fields when both are whole numbers within range', () => {
      expect(both(3, 5)).toEqual({
        withdraw_processing_days_min: 3,
        withdraw_processing_days_max: 5,
      });
      expect(both(1, 2)).toEqual({
        withdraw_processing_days_min: 1,
        withdraw_processing_days_max: 2,
      });
      expect(both(30, 30)).toEqual({
        withdraw_processing_days_min: 30,
        withdraw_processing_days_max: 30,
      });
    });

    it('leaves both fields out when neither is sent', () => {
      expect(buildFeeRateUpdate({ system: 5 })).toEqual({ system: 5 });
    });

    it('refuses one of the pair sent without the other', () => {
      expect(() =>
        buildFeeRateUpdate({ withdraw_processing_days_min: 3 }),
      ).toThrow(new BadRequestException(needBoth));
      expect(() =>
        buildFeeRateUpdate({ withdraw_processing_days_max: 5 }),
      ).toThrow(new BadRequestException(needBoth));
    });

    it('refuses values that are not whole numbers', () => {
      const message = 'withdrawal processing days must be whole numbers';
      expect(() => both(2.5, 5)).toThrow(new BadRequestException(message));
      expect(() => both(3, 5.5)).toThrow(new BadRequestException(message));
    });

    it('refuses from outside 1 to 30', () => {
      const message =
        'withdrawal processing days from must be between 1 and 30';
      expect(() => both(0, 5)).toThrow(new BadRequestException(message));
      expect(() => both(31, 31)).toThrow(new BadRequestException(message));
    });

    it('refuses to outside 2 to 30', () => {
      const message = 'withdrawal processing days to must be between 2 and 30';
      expect(() => both(1, 1)).toThrow(new BadRequestException(message));
      expect(() => both(3, 31)).toThrow(new BadRequestException(message));
    });

    it('refuses from above to', () => {
      expect(() => both(6, 5)).toThrow(
        new BadRequestException(
          'withdrawal processing days from cannot be more than to',
        ),
      );
    });
  });
});

describe('assertFeeRateUpdate', () => {
  const thailand = {
    id: 'r-th',
    countryCode: 'TH',
    currency: 'THB',
    feeWithdraw: 20,
    minimumWithdraw: 50,
    max_cap_mode: 'percent' as const,
    max_cap_percent: 0,
    max_cap_amount: 0,
    max_cap_currency: 'THB',
  };

  it('accepts amounts and percents with at most 2 decimals when the minimum is above the fee', () => {
    expect(() =>
      assertFeeRateUpdate(
        {
          system: 28.5,
          global_max_cap_percent: 10.25,
          global_max_cap_amount: 500.5,
          global_withdraw_fee: 20.5,
          global_minimum_withdraw: 50,
          referral_bonus_percent: 15,
          fee_withdraw_usd: 1,
          minimum_withdraw_usd: 5,
          withdraw_regions: [thailand],
        },
        null,
      ),
    ).not.toThrow();
  });

  it('refuses more than 2 decimal places on a value this request changes', () => {
    expect(() => assertFeeRateUpdate({ system: 30.125 }, null)).toThrow(
      /system fee must have at most 2 decimal places/,
    );
    expect(() =>
      assertFeeRateUpdate(
        { referral_bonus_percent: 10.555 },
        { referral_bonus_percent: 10 },
      ),
    ).toThrow(/referral bonus percent must have at most 2 decimal places/);
    expect(() =>
      assertFeeRateUpdate(
        {
          withdraw_regions: [{ ...thailand, feeWithdraw: 20.005 }],
        },
        { withdraw_regions: [thailand] },
      ),
    ).toThrow(/TH THB withdrawal fee must have at most 2 decimal places/);
    expect(() =>
      assertFeeRateUpdate(
        {
          withdraw_regions: [{ ...thailand, max_cap_percent: 1.005 }],
        },
        { withdraw_regions: [thailand] },
      ),
    ).toThrow(/TH THB max cap percent must have at most 2 decimal places/);
  });

  it('refuses a minimum that is at or below the fee', () => {
    expect(() =>
      assertFeeRateUpdate(
        { global_withdraw_fee: 20, global_minimum_withdraw: 20 },
        null,
      ),
    ).toThrow(/global withdrawal minimum must be more than the fee/);
    expect(() =>
      assertFeeRateUpdate(
        { global_withdraw_fee: 20, global_minimum_withdraw: 10 },
        null,
      ),
    ).toThrow(/global withdrawal minimum must be more than the fee/);
    expect(() =>
      assertFeeRateUpdate(
        { fee_withdraw_thb: 100, minimum_withdraw_thb: 100 },
        { fee_withdraw_thb: 20, minimum_withdraw_thb: 100 },
      ),
    ).toThrow(/THB withdrawal minimum must be more than the fee/);
    expect(() =>
      assertFeeRateUpdate(
        { fee_withdraw_usd: 5, minimum_withdraw_usd: 5 },
        { fee_withdraw_usd: 1, minimum_withdraw_usd: 5 },
      ),
    ).toThrow(/USD withdrawal minimum must be more than the fee/);
    expect(() =>
      assertFeeRateUpdate(
        { withdraw_regions: [{ ...thailand, minimumWithdraw: 20 }] },
        null,
      ),
    ).toThrow(/TH THB minimum must be more than the fee/);
  });

  it('refuses a fee change that leaves a valid stored minimum at or below the fee', () => {
    expect(() =>
      assertFeeRateUpdate(
        { global_withdraw_fee: 50 },
        { global_withdraw_fee: 20, global_minimum_withdraw: 50 },
      ),
    ).toThrow(/global withdrawal minimum must be more than the fee/);
  });

  it('allows an untouched stored value that already breaks a rule', () => {
    const before = {
      system: 30,
      global_withdraw_fee: 20.005,
      global_minimum_withdraw: 5,
      withdraw_regions: [
        {
          id: 'r-us',
          countryCode: 'US',
          currency: 'USD',
          feeWithdraw: 1.234,
          minimumWithdraw: 1,
        },
      ],
    };

    expect(() =>
      assertFeeRateUpdate(
        {
          system: 28,
          global_withdraw_fee: 20.005,
          withdraw_regions: [
            {
              id: 'r-us',
              countryCode: 'US',
              currency: 'USD',
              feeWithdraw: 1.234,
              minimumWithdraw: 1,
              max_cap_percent: 0,
              max_cap_amount: 0,
            },
          ],
        },
        before,
      ),
    ).not.toThrow();
  });

  it('matches a regenerated region id by country and currency', () => {
    expect(() =>
      assertFeeRateUpdate(
        {
          withdraw_regions: [
            { ...thailand, id: 'new-id', feeWithdraw: 20.005 },
          ],
        },
        {
          withdraw_regions: [
            {
              ...thailand,
              id: 'old-id',
              countryCode: 'th',
              feeWithdraw: 20.005,
            },
          ],
        },
      ),
    ).not.toThrow();
  });

  it('still refuses a minimum this request moves to or below the fee on a legacy row', () => {
    expect(() =>
      assertFeeRateUpdate(
        { global_minimum_withdraw: 6 },
        { global_withdraw_fee: 10, global_minimum_withdraw: 5 },
      ),
    ).toThrow(/global withdrawal minimum must be more than the fee/);
  });

  it('allows a fee-only change when the stored minimum is already at or below the fee', () => {
    expect(() =>
      assertFeeRateUpdate(
        { global_withdraw_fee: 9 },
        { global_withdraw_fee: 10, global_minimum_withdraw: 5 },
      ),
    ).not.toThrow();
  });

  it('refuses a new region that repeats a stored violation instead of leaving it untouched', () => {
    expect(() =>
      assertFeeRateUpdate(
        {
          withdraw_regions: [
            thailand,
            {
              id: 'r-kh',
              countryCode: 'KH',
              currency: 'USD',
              feeWithdraw: 1.5,
              minimumWithdraw: 1.5,
            },
          ],
        },
        {
          global_withdraw_fee: 20.005,
          global_minimum_withdraw: 50,
          withdraw_regions: [thailand],
        },
      ),
    ).toThrow(/KH USD minimum must be more than the fee/);
  });
});

/*
 * #5366 (founder decision, 3 Nov 2026): the referral bonus is head office's,
 * like the referral offer card, whose rate falls back to it. A number the
 * record already holds is not a change, so a region lead's save of the other
 * fees can send it back; any other value from outside head office is refused
 * with the global-setting 403. Review round 2: creating the fee record is
 * head office's too, because a new record carries the schema's bonus (M1),
 * and a record that holds no bonus yet gets words that say head office must
 * set it first (L4).
 */
describe('assertReferralBonusWrite (#5366)', () => {
  const HEAD_OFFICE: Pick<AdminGeoAccess, 'scope'> = { scope: { kind: 'hq' } };
  const REGION_LEAD: Pick<AdminGeoAccess, 'scope'> = {
    scope: { kind: 'region', regionIds: ['sea'] },
  };
  const THAILAND_TEAM: Pick<AdminGeoAccess, 'scope'> = {
    scope: { kind: 'country', countryCodes: ['TH'] },
  };
  const STORED = { system: 30, referral_bonus_percent: 15 };
  const REFUSAL = {
    code: 'GLOBAL_SETTING_COUNTRY_SCOPED',
    message:
      'This setting applies to every country, so only head office can change it. Nothing was saved.',
  };
  const NOT_SET = {
    code: 'GLOBAL_SETTING_COUNTRY_SCOPED',
    message:
      'The referral bonus has not been set yet, and only head office can set it. Ask head office to set it first. Nothing was saved.',
  };

  function refusalOf(run: () => void): unknown {
    try {
      run();
    } catch (error) {
      return error;
    }
    return 'not refused';
  }

  it.each<[string, Pick<AdminGeoAccess, 'scope'>]>([
    ['a region lead', REGION_LEAD],
    ['a Thailand team', THAILAND_TEAM],
  ])(
    'given %s who changes the referral bonus > then 403 with the allowlisted code',
    (_label, access) => {
      const refusal = refusalOf(() =>
        assertReferralBonusWrite(
          { referral_bonus_percent: 12 },
          STORED,
          access,
        ),
      );

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getStatus()).toBe(403);
      expect((refusal as ForbiddenException).getResponse()).toEqual(REFUSAL);
    },
  );

  // Review round 2, L1: the smallest change the field allows still counts,
  // and a record with no number for the bonus has nothing to match: the admin
  // shows the schema's 10 there while the engine pays 15.
  it.each<[string, Record<string, unknown>, number]>([
    ['15.01, a hundredth over the stored 15', STORED, 15.01],
    ['14.99, a hundredth under it', STORED, 14.99],
    ['15.5, half a point over it', STORED, 15.5],
    ['15 to a record that holds no referral bonus', { system: 30 }, 15],
    [
      '10, the number the admin shows, to a record that holds no referral bonus',
      { system: 30 },
      10,
    ],
    [
      '15 to a record that holds it as text',
      { system: 30, referral_bonus_percent: '15' },
      15,
    ],
  ])(
    'given a region lead who sends %s > then it is a change, and it is refused',
    (_label, before, value) => {
      const refusal = refusalOf(() =>
        assertReferralBonusWrite(
          { referral_bonus_percent: value },
          before,
          REGION_LEAD,
        ),
      );

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getStatus()).toBe(403);
      expect((refusal as ForbiddenException).getResponse()).toMatchObject({
        code: 'GLOBAL_SETTING_COUNTRY_SCOPED',
      });
    },
  );

  // Review round 2, L4: on a record with no bonus, the refusal says why, in
  // words a region lead can act on (their classic save sends the shown 10).
  it.each<[string, Record<string, unknown>]>([
    ['holds no referral bonus', { system: 30 }],
    ['holds it as text', { system: 30, referral_bonus_percent: '15' }],
  ])(
    'given a region lead whose save changes a record that %s > then the words say head office must set it first',
    (_label, before) => {
      const refusal = refusalOf(() =>
        assertReferralBonusWrite(
          { system: 28, referral_bonus_percent: 10 },
          before,
          REGION_LEAD,
        ),
      );

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getResponse()).toEqual(NOT_SET);
    },
  );

  // Review round 2, M1: with no record under the id, the save would create
  // one, and a new record carries the schema's referral bonus.
  it.each<[string, Record<string, unknown>]>([
    ['another fee', { system: 28 }],
    ['nothing at all', {}],
    ['the engine default 15', { referral_bonus_percent: 15 }],
  ])(
    'given a region lead and no fee record > then a save of %s is refused, since creating the record writes the schema bonus',
    (_label, update) => {
      const refusal = refusalOf(() =>
        assertReferralBonusWrite(update, null, REGION_LEAD),
      );

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getResponse()).toEqual(REFUSAL);
    },
  );

  it('given a region lead who sends the stored number back with another fee > then it goes ahead', () => {
    expect(() =>
      assertReferralBonusWrite(
        { system: 28, referral_bonus_percent: 15 },
        STORED,
        REGION_LEAD,
      ),
    ).not.toThrow();
  });

  it('given a region lead whose save leaves the referral bonus out > then it goes ahead on an existing record, with or without a bonus', () => {
    expect(() =>
      assertReferralBonusWrite({ system: 28 }, STORED, REGION_LEAD),
    ).not.toThrow();
    expect(() =>
      assertReferralBonusWrite({ system: 28 }, { system: 30 }, REGION_LEAD),
    ).not.toThrow();
  });

  it('given head office > then a changed bonus, a first bonus and a new record all go ahead', () => {
    expect(() =>
      assertReferralBonusWrite(
        { referral_bonus_percent: 12 },
        STORED,
        HEAD_OFFICE,
      ),
    ).not.toThrow();
    expect(() =>
      assertReferralBonusWrite(
        { referral_bonus_percent: 15 },
        { system: 30 },
        HEAD_OFFICE,
      ),
    ).not.toThrow();
    expect(() =>
      assertReferralBonusWrite(
        { referral_bonus_percent: 15 },
        null,
        HEAD_OFFICE,
      ),
    ).not.toThrow();
    expect(() =>
      assertReferralBonusWrite({ system: 28 }, null, HEAD_OFFICE),
    ).not.toThrow();
  });
});
