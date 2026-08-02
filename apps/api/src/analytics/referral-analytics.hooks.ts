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
    },
  ): Promise<unknown> | void;
}

/**
 * Emit `referral_signup_attributed` for a freshly paid referral bonus.
 *
 * Distinct id = the referrer. Payload carries only a banded cohort — never the
 * referee id or any other cross-subject identifier.
 */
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
      },
    );
  };
}
