import { BadRequestException } from '@nestjs/common';
import { ADMIN_V2_REWARD_CAP_MINOR } from '@gogocash/contracts';

import { assertRewardWithinCap } from './reward-cap';

/**
 * #3504 S0, founder decision A (1 Nov 2026): one reward pays at most
 * 10,000.00 THB or 300.00 USD, compared in whole satang or cents. Create
 * Reward's old path accepts 6 decimals, so a fraction of a minor unit counts
 * as one more.
 */
describe('assertRewardWithinCap (#3504 S0)', () => {
  it('reads the cap from the contract: 1,000,000 satang and 30,000 cents', () => {
    expect(ADMIN_V2_REWARD_CAP_MINOR).toEqual({ THB: 1_000_000, USD: 30_000 });
  });

  it.each<['THB' | 'USD', number]>([
    ['THB', 10000],
    ['THB', 9999.99],
    ['USD', 300],
    ['USD', 299.99],
    ['USD', 299.999999],
  ])('%s %s is within the cap', (currency, amount) => {
    expect(() => assertRewardWithinCap(amount, currency)).not.toThrow();
  });

  it.each<['THB' | 'USD', number, string]>([
    ['THB', 10000.01, '10,000.00 THB'],
    ['THB', 10000.001, '10,000.00 THB'],
    ['THB', 10000.000001, '10,000.00 THB'],
    ['USD', 300.01, '300.00 USD'],
    ['USD', 300.000001, '300.00 USD'],
  ])('%s %s > 400 REWARD_OVER_CAP naming the cap', (currency, amount, cap) => {
    let refusal: unknown;
    try {
      assertRewardWithinCap(amount, currency);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(BadRequestException);
    expect((refusal as BadRequestException).getResponse()).toEqual({
      code: 'REWARD_OVER_CAP',
      message: `A reward can be at most ${cap}. Nothing was credited.`,
    });
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, 1e21])(
    'an amount it cannot read as a plain decimal (%p) is refused, so a bad value never passes',
    (amount) => {
      expect(() => assertRewardWithinCap(amount, 'THB')).toThrow(
        BadRequestException,
      );
    },
  );
});
