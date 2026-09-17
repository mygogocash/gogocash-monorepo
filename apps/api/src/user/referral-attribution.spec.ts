import {
  REFERRAL_EVIDENCE,
  resolveReferralAttribution,
} from './referral-attribution';

const INVITER = '6a78a0fa0b79a708a0801115';

function visit(over: Record<string, unknown> = {}) {
  return {
    converted_at: new Date('2026-09-10T00:00:00.000Z'),
    referral_code: 'K7M2QX',
    ...over,
  };
}

describe('referral attribution', () => {
  it('given the vocabulary > then it runs strongest evidence first', () => {
    expect(REFERRAL_EVIDENCE).toEqual([
      'route',
      'typed_code',
      'friend_named',
      'inviter_reported',
      'none',
    ]);
  });

  it('given a friend who already has an inviter > then nobody new is creditable', () => {
    const answer = resolveReferralAttribution({
      referredBy: INVITER,
      visits: [visit()],
    });

    expect(answer.inviterId).toBe(INVITER);
    expect(answer.candidate).toBeNull();
  });

  /*
   * The whole point of the backward check. The invite is remembered in two
   * places that fail independently — the friend's phone, and our own funnel —
   * so a route row beside an empty `referred_by` is the ordinary case, not a
   * contradiction.
   */
  it('given no inviter but a route row > then the route names a creditable candidate', () => {
    const answer = resolveReferralAttribution({
      referredBy: '',
      visits: [visit()],
    });

    expect(answer.inviterId).toBeNull();
    expect(answer.candidate).toEqual({
      evidence: 'route',
      inviterCode: 'K7M2QX',
    });
  });

  /*
   * The founder's rule for links since 2026-08-11 — most recent wins. The
   * backward check has to agree with it, or a friend would be credited to a
   * different inviter depending on which system answered.
   */
  it('given several invites opened > then the most recent one wins', () => {
    const answer = resolveReferralAttribution({
      referredBy: null,
      visits: [
        visit({
          converted_at: new Date('2026-09-01T00:00:00.000Z'),
          referral_code: 'OLDONE',
        }),
        visit({
          converted_at: new Date('2026-09-12T00:00:00.000Z'),
          referral_code: 'NEWONE',
        }),
      ],
    });

    expect(answer.candidate?.inviterCode).toBe('NEWONE');
  });

  /*
   * A code the friend typed themselves is the friend vouching, which the route
   * cannot be — but the route is the thing nobody can fabricate, so it still
   * leads. Both beat anything a third party asserts.
   */
  it('given a route and a typed code > then the route leads and both outrank a report', () => {
    const answer = resolveReferralAttribution({
      referredBy: null,
      typedCodes: [
        { at: new Date('2026-09-11T00:00:00.000Z'), code: 'TYPEDC' },
      ],
      visits: [visit()],
    });

    expect(answer.candidate).toEqual({
      evidence: 'route',
      inviterCode: 'K7M2QX',
    });
  });

  it('given only a typed code > then it is creditable on the weaker evidence', () => {
    const answer = resolveReferralAttribution({
      referredBy: null,
      typedCodes: [
        { at: new Date('2026-09-11T00:00:00.000Z'), code: 'TYPEDC' },
      ],
      visits: [],
    });

    expect(answer.candidate).toEqual({
      evidence: 'typed_code',
      inviterCode: 'TYPEDC',
    });
  });

  /*
   * A visit row that never converted belongs to somebody else's install. Using
   * it would credit an inviter for a friend who is not theirs.
   */
  it('given a visit that never converted > then it is not evidence', () => {
    const answer = resolveReferralAttribution({
      referredBy: null,
      visits: [visit({ converted_at: undefined })],
    });

    expect(answer.candidate).toBeNull();
  });

  it('given nothing at all > then there is no candidate and no evidence', () => {
    const answer = resolveReferralAttribution({ referredBy: null, visits: [] });

    expect(answer).toEqual({
      candidate: null,
      evidence: 'none',
      inviterId: null,
    });
  });

  it('given junk in the rows > then it is ignored rather than trusted', () => {
    const answer = resolveReferralAttribution({
      referredBy: '   ',
      visits: [visit({ referral_code: '' }), visit({ referral_code: 42 })],
    });

    expect(answer.candidate).toBeNull();
  });
});
