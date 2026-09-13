import { referrerCohortBand } from '@gogocash/analytics-schema';

import type { ReferralBonusAnalyticsHook } from 'src/point/referral-bonus-hook';

/**
 * Narrow seam the referral bonus writer depends on. The writer stays
 * dependency-free (no Nest AnalyticsService import); call sites compose this
 * adapter instead — same pattern as reward-notify.hooks.
 */
export interface AnalyticsCapture {
  capture(
    event: 'referral_signup_attributed',
    context: {
      userId: string;
      distinctId: string;
      platform: 'api';
    },
    properties: {
      referrer_cohort: string;
      bonus_amount?: number;
      currency?: string;
    },
  ): Promise<unknown> | void;
}

/**
 * Emit `referral_signup_attributed` for a freshly paid referral bonus.
 *
 * Distinct id = the referrer. The payload carries a banded cohort and the amount
 * paid — never the referee id or any other cross-subject identifier. The amount
 * is the referrer's own figure, so it does not weaken that rule, and without it
 * the event could say how many bonuses were paid but not how much (#2610).
 */
export type ReferralSignupAttachedInput = {
  referrerId: string;
  signupSource?: string;
};

export function buildReferralSignupAttachedHook(analytics: {
  capture(
    event: 'referral_signup_attached',
    context: {
      userId: string;
      distinctId: string;
      platform: 'api';
    },
    properties: {
      referrer_cohort: string;
      signup_source?: string;
    },
  ): Promise<unknown> | void;
}): (input: ReferralSignupAttachedInput) => void {
  return (input) => {
    void analytics.capture(
      'referral_signup_attached',
      {
        userId: input.referrerId,
        distinctId: input.referrerId,
        platform: 'api',
      },
      {
        referrer_cohort: referrerCohortBand(input.referrerId),
        ...(input.signupSource ? { signup_source: input.signupSource } : {}),
      },
    );
  };
}

export function buildReferralSignupAttributedHook(
  analytics: AnalyticsCapture,
): ReferralBonusAnalyticsHook {
  return (input) => {
    void analytics.capture(
      'referral_signup_attributed',
      {
        userId: input.referrerId,
        distinctId: input.referrerId,
        platform: 'api',
      },
      {
        referrer_cohort: referrerCohortBand(input.referrerId),
        bonus_amount: input.bonus,
        // Absent rather than guessed: a default would label another market's
        // money as baht, and an amount labelled wrong is worse than no label.
        ...(input.currency ? { currency: input.currency } : {}),
      },
    );
  };
}
