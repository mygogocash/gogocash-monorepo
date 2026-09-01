import {
  buildReferralSignupAttachedHook,
  buildReferralSignupAttributedHook,
} from './referral-analytics.hooks';

describe('buildReferralSignupAttributedHook', () => {
  it('emits referral_signup_attributed for the referrer with a banded cohort', async () => {
    const capture = jest.fn();
    const hook = buildReferralSignupAttributedHook({ capture });
    const referrerId = '68bf99fed9667685c1637607';

    await hook({
      referrerId,
      bonus: 20,
      idempotencyKey: 'referral:bonus:v1:source:x',
    });

    expect(capture).toHaveBeenCalledWith(
      'referral_signup_attributed',
      {
        userId: referrerId,
        distinctId: referrerId,
        platform: 'api',
      },
      { referrer_cohort: 'r7' },
    );
    const props = capture.mock.calls[0][2];
    expect(props).not.toHaveProperty('referee_id');
    expect(JSON.stringify(props)).not.toContain(referrerId);
  });
});

describe('buildReferralSignupAttachedHook (#2248)', () => {
  it('emits for the referrer and never the referee', async () => {
    const capture = jest.fn();
    const hook = buildReferralSignupAttachedHook({ capture });
    const referrerId = '68bf99fed9667685c1637607';

    hook({ referrerId, signupSource: 'google' });

    expect(capture).toHaveBeenCalledWith(
      'referral_signup_attached',
      {
        userId: referrerId,
        distinctId: referrerId,
        platform: 'api',
      },
      { referrer_cohort: 'r7', signup_source: 'google' },
    );
    const props = capture.mock.calls[0][2] as Record<string, unknown>;
    expect(props).not.toHaveProperty('referee_id');
    expect(JSON.stringify(props)).not.toContain(referrerId);
  });
});
