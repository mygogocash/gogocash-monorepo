import {
  REFERRAL_NAME_INVITER_WINDOW_DAYS,
  decideNameInviter,
} from './referral-name-inviter';

const FRIEND = '6a78a0fa0b79a708a0801115';
const INVITER = '6a78a0fa0b79a708a0801999';
const NOW = new Date('2026-09-17T04:00:00.000Z');
const JOINED = new Date('2026-09-10T04:00:00.000Z');

function base(over: Record<string, unknown> = {}) {
  return {
    accountCreatedAt: JOINED,
    friendId: FRIEND,
    now: NOW,
    referredBy: '',
    resolvedInviterId: INVITER,
    ...over,
  };
}

describe('the friend naming their own inviter', () => {
  /*
   * Matches the founder's link attribution window of 2026-08-11 rather than
   * inventing a second number. Two windows for the same question would credit
   * the same friend differently depending on which door they came through.
   */
  it('given the window > then it is the same thirty days links already get', () => {
    expect(REFERRAL_NAME_INVITER_WINDOW_DAYS).toBe(30);
  });

  it('given a friend with no inviter inside the window > then it is allowed', () => {
    expect(decideNameInviter(base())).toEqual({ ok: true });
  });

  /*
   * The strongest evidence we can get: the one person with nothing to gain is
   * the one saying it. It still never overwrites an existing inviter — that
   * would move a bonus from one member to another with no record of why.
   */
  it('given the friend already has an inviter > then it refuses rather than replaces', () => {
    expect(decideNameInviter(base({ referredBy: INVITER }))).toEqual({
      ok: false,
      reason: 'already_referred',
    });
  });

  it('given a code nobody owns > then it is not found', () => {
    expect(decideNameInviter(base({ resolvedInviterId: null }))).toEqual({
      ok: false,
      reason: 'not_found',
    });
  });

  it('given the friend naming themselves > then it refuses', () => {
    expect(decideNameInviter(base({ resolvedInviterId: FRIEND }))).toEqual({
      ok: false,
      reason: 'self_referral',
    });
  });

  it('given an account older than the window > then the door has closed', () => {
    expect(
      decideNameInviter(
        base({ accountCreatedAt: new Date('2026-07-01T00:00:00.000Z') }),
      ),
    ).toEqual({ ok: false, reason: 'window_closed' });
  });

  it('given the last moment of the window > then it is still open', () => {
    const joined = new Date(NOW.getTime() - 30 * 86_400_000 + 1_000);
    expect(decideNameInviter(base({ accountCreatedAt: joined }))).toEqual({
      ok: true,
    });
  });

  /*
   * An account with no readable creation date must not get an unlimited door
   * by accident. Refusing is the safe direction: nobody is harmed by being
   * told to use the inviter's report instead.
   */
  it('given no readable join date > then the window is treated as closed', () => {
    expect(decideNameInviter(base({ accountCreatedAt: undefined }))).toEqual({
      ok: false,
      reason: 'window_closed',
    });
  });

  /*
   * Check order is message priority. "We do not know that code" is the one the
   * friend can act on, so it is answered before anything about their account.
   */
  it('given several problems at once > then the code is answered first', () => {
    expect(
      decideNameInviter(base({ referredBy: INVITER, resolvedInviterId: null })),
    ).toEqual({ ok: false, reason: 'not_found' });
  });
});
