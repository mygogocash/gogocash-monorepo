import {
  decideReferralClaimEligibility,
  REFERRAL_CLAIM_METHODS,
  referralReportStatus,
} from './referral-claim';

const INVITER = '6a78a0fa0b79a708a0801115';
const FRIEND = '6a78a0fa0b79a708a0801222';

describe('decideReferralClaimEligibility', () => {
  it('given a findable friend with no inviter > then the claim may be filed', () => {
    expect(
      decideReferralClaimEligibility({
        friendId: FRIEND,
        friendReferredBy: null,
        hasPendingClaim: false,
        inviterId: INVITER,
      }),
    ).toEqual({ ok: true });
  });

  it('given the details match nobody > then not_found', () => {
    expect(
      decideReferralClaimEligibility({
        friendId: null,
        inviterId: INVITER,
      }),
    ).toEqual({ ok: false, reason: 'not_found' });
  });

  it('given no caller > then not_found rather than a claim with no filer', () => {
    expect(
      decideReferralClaimEligibility({ friendId: FRIEND, inviterId: '' }),
    ).toEqual({ ok: false, reason: 'not_found' });
  });

  it('given the inviter named themselves > then self_referral', () => {
    expect(
      decideReferralClaimEligibility({
        friendId: INVITER,
        inviterId: INVITER,
      }),
    ).toEqual({ ok: false, reason: 'self_referral' });
  });

  it('given the friend already has an inviter > then already_referred', () => {
    expect(
      decideReferralClaimEligibility({
        friendId: FRIEND,
        friendReferredBy: 'someone-else',
        inviterId: INVITER,
      }),
    ).toEqual({ ok: false, reason: 'already_referred' });
  });

  it('given a claim on that friend is already waiting > then already_pending', () => {
    expect(
      decideReferralClaimEligibility({
        friendId: FRIEND,
        friendReferredBy: null,
        hasPendingClaim: true,
        inviterId: INVITER,
      }),
    ).toEqual({ ok: false, reason: 'already_pending' });
  });

  /*
   * The order IS the message. Somebody who named a friend who already has an
   * inviter should hear that, not "a claim is already waiting" — the first is
   * the real answer and the second sends them back tomorrow for nothing.
   */
  it('given several rules fail at once > then the one that settles it wins', () => {
    expect(
      decideReferralClaimEligibility({
        friendId: FRIEND,
        friendReferredBy: 'someone-else',
        hasPendingClaim: true,
        inviterId: INVITER,
      }),
    ).toEqual({ ok: false, reason: 'already_referred' });

    // Naming yourself outranks even that: the account is yours, so "already
    // referred" would be describing your own row back at you.
    expect(
      decideReferralClaimEligibility({
        friendId: INVITER,
        friendReferredBy: 'someone-else',
        hasPendingClaim: true,
        inviterId: INVITER,
      }),
    ).toEqual({ ok: false, reason: 'self_referral' });
  });

  it('given whitespace around the ids > then it still recognises self-naming', () => {
    expect(
      decideReferralClaimEligibility({
        friendId: `  ${INVITER}  `,
        inviterId: INVITER,
      }),
    ).toEqual({ ok: false, reason: 'self_referral' });
  });

  /*
   * #2608 — A invited by B names B as a friend. B has no inviter, so every
   * rule above says yes, and recording it would make each the other's inviter:
   * both earn on each other. The chain walk (`referral-chain.ts`) answers it.
   */
  it('given the friend sits above the inviter in their own chain > then referral_cycle', () => {
    expect(
      decideReferralClaimEligibility({
        friendId: FRIEND,
        friendReferredBy: null,
        hasPendingClaim: false,
        inviterChainReachesFriend: true,
        inviterId: INVITER,
      }),
    ).toEqual({ ok: false, reason: 'referral_cycle' });
  });

  it('given the chain does not reach the friend > then the claim may be filed', () => {
    expect(
      decideReferralClaimEligibility({
        friendId: FRIEND,
        inviterChainReachesFriend: false,
        inviterId: INVITER,
      }),
    ).toEqual({ ok: true });
  });

  /*
   * Last on purpose, as on the friend's own path: it is the only rule that
   * reads beyond the friend's row, so the service walks only once every
   * cheaper answer has said yes.
   */
  it('given a loop and a cheaper refusal at once > then the cheaper refusal wins', () => {
    expect(
      decideReferralClaimEligibility({
        friendId: FRIEND,
        friendReferredBy: 'someone-else',
        inviterChainReachesFriend: true,
        inviterId: INVITER,
      }),
    ).toEqual({ ok: false, reason: 'already_referred' });
    expect(
      decideReferralClaimEligibility({
        friendId: INVITER,
        inviterChainReachesFriend: true,
        inviterId: INVITER,
      }),
    ).toEqual({ ok: false, reason: 'self_referral' });
  });

  /*
   * An empty-string `referred_by` is one of the three shapes an unreferred
   * member is stored as, and the settle path's filter already treats all three
   * alike. A claim refused here for a blank field would be unfileable forever.
   */
  it('given referred_by is blank > then it counts as having no inviter', () => {
    expect(
      decideReferralClaimEligibility({
        friendId: FRIEND,
        friendReferredBy: '   ',
        inviterId: INVITER,
      }),
    ).toEqual({ ok: true });
  });
});

describe('REFERRAL_CLAIM_METHODS', () => {
  it('given the three ways to name a friend > then no time-limit refusal remains', () => {
    expect([...REFERRAL_CLAIM_METHODS]).toEqual(['email', 'phone', 'user_id']);
  });
});

/*
 * #3672 — the member's list has three states: Under review, Account found and
 * Not found. A rejection reads as Not found, and anything undecided or unknown
 * reads as Under review.
 */
describe('referralReportStatus', () => {
  it.each([
    ['pending', 'pending'],
    ['unmatched', 'pending'],
    ['approved', 'approved'],
    ['rejected', 'not_found'],
    ['not_found', 'not_found'],
    ['something new', 'pending'],
    [undefined, 'pending'],
  ])('given a stored %p > then the member reads %p', (stored, shown) => {
    expect(referralReportStatus(stored)).toBe(shown);
  });
});
