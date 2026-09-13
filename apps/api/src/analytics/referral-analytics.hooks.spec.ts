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
      currency: 'THB',
      idempotencyKey: 'referral:bonus:v1:source:x',
    });

    expect(capture).toHaveBeenCalledWith(
      'referral_signup_attributed',
      {
        userId: referrerId,
        distinctId: referrerId,
        platform: 'api',
      },
      { referrer_cohort: 'r7', bonus_amount: 20, currency: 'THB' },
    );
    const props = capture.mock.calls[0][2];
    expect(props).not.toHaveProperty('referee_id');
    expect(JSON.stringify(props)).not.toContain(referrerId);
  });

  /*
   * The whole point of #2610: the event could answer "how many bonuses were
   * paid" and could not answer "how much did we pay". The amount is the
   * referrer's own figure, not a cross-subject identifier, so the privacy rule
   * this hook keeps is untouched by carrying it.
   */
  it('carries the amount paid, so the spend can be totalled', async () => {
    const capture = jest.fn();
    const hook = buildReferralSignupAttributedHook({ capture });

    await hook({
      referrerId: '68bf99fed9667685c1637607',
      bonus: 32.5,
      currency: 'THB',
      idempotencyKey: 'referral:bonus:v1:source:y',
    });

    const props = capture.mock.calls[0][2];
    expect(props.bonus_amount).toBe(32.5);
    expect(props.currency).toBe('THB');
  });

  /*
   * An amount with no currency is a number nobody can add up. Absent rather
   * than guessed: a default would silently label another market's money as baht.
   */
  it('omits the currency rather than inventing one when it is unknown', async () => {
    const capture = jest.fn();
    const hook = buildReferralSignupAttributedHook({ capture });

    await hook({
      referrerId: '68bf99fed9667685c1637607',
      bonus: 10,
      currency: '',
      idempotencyKey: 'referral:bonus:v1:source:z',
    });

    const props = capture.mock.calls[0][2];
    expect(props.bonus_amount).toBe(10);
    expect(props).not.toHaveProperty('currency');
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
