import {
  REFERRAL_CLAIM_WINDOW_DAYS,
  decideReferralClaimEligibility,
} from './referral-claim';

const JOINED = new Date('2026-09-01T00:00:00.000Z');
const INVITER = '507f1f77bcf86cd799439011';
const CLAIMANT = '507f1f77bcf86cd799439022';

function input(extra: Record<string, unknown> = {}) {
  return {
    claimantId: CLAIMANT,
    claimantJoinedAt: JOINED,
    claimantReferredBy: null,
    hasPendingClaim: false,
    inviterId: INVITER,
    now: new Date('2026-09-10T00:00:00.000Z'),
    ...extra,
  };
}

describe('decideReferralClaimEligibility', () => {
  it('given a member with no inviter, inside the window > then the claim can be filed', () => {
    expect(decideReferralClaimEligibility(input())).toEqual({ ok: true });
  });

  /*
   * The single rule that protects the money. A member who already has an
   * inviter is already paying somebody; letting a claim move that would turn
   * this screen into a way to take another member's earnings.
   */
  it('given a member who already has an inviter > then the claim is refused', () => {
    expect(
      decideReferralClaimEligibility(
        input({ claimantReferredBy: '507f1f77bcf86cd799439033' }),
      ),
    ).toEqual({ ok: false, reason: 'already_referred' });
  });

  it('given a code that resolves to nobody > then the claim is refused', () => {
    expect(decideReferralClaimEligibility(input({ inviterId: null }))).toEqual({
      ok: false,
      reason: 'unknown_code',
    });
  });

  it('given a member naming themselves > then the claim is refused', () => {
    expect(
      decideReferralClaimEligibility(input({ inviterId: CLAIMANT })),
    ).toEqual({ ok: false, reason: 'self_referral' });
  });

  /*
   * A window, not forever. An invitation is a thing that happened at sign-up;
   * a claim filed a year later is a request to rewrite history, and nobody can
   * check it by then.
   */
  it('given a claim filed after the window closed > then it is refused', () => {
    const now = new Date(JOINED);
    now.setUTCDate(now.getUTCDate() + REFERRAL_CLAIM_WINDOW_DAYS + 1);

    expect(decideReferralClaimEligibility(input({ now }))).toEqual({
      ok: false,
      reason: 'window_closed',
    });
  });

  it('given a claim filed on the last day of the window > then it is allowed', () => {
    const now = new Date(JOINED);
    now.setUTCDate(now.getUTCDate() + REFERRAL_CLAIM_WINDOW_DAYS);

    expect(decideReferralClaimEligibility(input({ now }))).toEqual({
      ok: true,
    });
  });

  it('given a claim already waiting > then a second one is refused', () => {
    expect(
      decideReferralClaimEligibility(input({ hasPendingClaim: true })),
    ).toEqual({ ok: false, reason: 'already_pending' });
  });

  /*
   * Order matters for what the person is told. Someone who already has an
   * inviter should hear that, not "we cannot read your join date" — the first
   * is the real answer and the second sends them to support.
   */
  it('given several problems at once > then the member hears the one that matters', () => {
    expect(
      decideReferralClaimEligibility(
        input({
          claimantJoinedAt: null,
          claimantReferredBy: '507f1f77bcf86cd799439033',
          hasPendingClaim: true,
        }),
      ),
    ).toEqual({ ok: false, reason: 'already_referred' });
  });

  it('given no join date > then the window cannot be checked and the claim is refused', () => {
    expect(
      decideReferralClaimEligibility(input({ claimantJoinedAt: null })),
    ).toEqual({ ok: false, reason: 'window_closed' });
  });
});
