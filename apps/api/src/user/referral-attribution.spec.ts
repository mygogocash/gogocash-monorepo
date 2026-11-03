import { Types } from 'mongoose';

import {
  openedBeforeJoining,
  REFERRAL_EVIDENCE,
  resolveReferralAttribution,
  routeConfirmsInviter,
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
          last_seen_at: new Date('2026-09-01T00:00:00.000Z'),
          referral_code: 'OLDONE',
        }),
        visit({
          converted_at: new Date('2026-09-12T00:00:00.000Z'),
          last_seen_at: new Date('2026-09-12T00:00:00.000Z'),
          referral_code: 'NEWONE',
        }),
      ],
    });

    expect(answer.candidate?.inviterCode).toBe('NEWONE');
  });

  /*
   * "Most recent" means the most recent CLICK. One sign-in converts every row
   * on the install in a single write, so every row carries the same
   * converted_at — ranking by it was a tie, and the tie went to whatever order
   * the database returned, usually the oldest link. converted_at still decides
   * WHETHER a row counts; it no longer decides which one wins.
   */
  it('given two links converted in the same sign-in > then the one clicked last wins, whatever order the rows arrive in', () => {
    const signedIn = new Date('2026-09-12T08:00:00.000Z');
    const older = visit({
      converted_at: signedIn,
      first_seen_at: new Date('2026-09-02T00:00:00.000Z'),
      last_seen_at: new Date('2026-09-02T00:00:00.000Z'),
      referral_code: 'OLDONE',
    });
    const newer = visit({
      converted_at: signedIn,
      first_seen_at: new Date('2026-09-11T00:00:00.000Z'),
      last_seen_at: new Date('2026-09-11T00:00:00.000Z'),
      referral_code: 'NEWONE',
    });

    for (const visits of [
      [older, newer],
      [newer, older],
    ]) {
      expect(
        resolveReferralAttribution({ referredBy: null, visits }).candidate
          ?.inviterCode,
      ).toBe('NEWONE');
    }
  });

  it('given a link opened first but clicked again last > then that last click wins over a link opened later', () => {
    // A friend opens A, then B, then taps A again and signs up. Both rows are
    // converted by that one sign-in, so converted_at cannot separate them, and
    // first-opened order points at B. The click time is what says A.
    const signedIn = new Date('2026-09-12T08:00:00.000Z');
    const reclicked = visit({
      converted_at: signedIn,
      first_seen_at: new Date('2026-09-01T00:00:00.000Z'),
      last_seen_at: new Date('2026-09-12T07:55:00.000Z'),
      referral_code: 'AAGAIN',
    });
    const openedLater = visit({
      converted_at: signedIn,
      first_seen_at: new Date('2026-09-05T00:00:00.000Z'),
      last_seen_at: new Date('2026-09-05T00:00:00.000Z'),
      referral_code: 'BLATER',
    });

    for (const visits of [
      [reclicked, openedLater],
      [openedLater, reclicked],
    ]) {
      expect(
        resolveReferralAttribution({ referredBy: null, visits }).candidate
          ?.inviterCode,
      ).toBe('AAGAIN');
    }
  });

  /*
   * A member step after sign-up (a phone verified, a first purchase) stamps
   * the same last_seen_at on every one of the friend's rows, so a tie on the
   * click time is ordinary rather than rare. The link first opened most
   * recently is the next-best reading of "most recent".
   */
  it('given the click times tie > then the link first opened most recently wins', () => {
    const stepped = new Date('2026-09-14T00:00:00.000Z');
    const older = visit({
      first_seen_at: new Date('2026-09-02T00:00:00.000Z'),
      last_seen_at: stepped,
      referral_code: 'OLDONE',
    });
    const newer = visit({
      first_seen_at: new Date('2026-09-11T00:00:00.000Z'),
      last_seen_at: stepped,
      referral_code: 'NEWONE',
    });

    for (const visits of [
      [older, newer],
      [newer, older],
    ]) {
      expect(
        resolveReferralAttribution({ referredBy: null, visits }).candidate
          ?.inviterCode,
      ).toBe('NEWONE');
    }
  });

  /*
   * Two rows that agree on every timestamp still have to produce one answer.
   * Letting the database's return order decide would credit different
   * inviters on different nights for the same friend.
   */
  it('given a complete tie > then the answer does not depend on row order', () => {
    const at = new Date('2026-09-11T00:00:00.000Z');
    const a = visit({
      _id: new Types.ObjectId('6a78a0fa0b79a708a0800001'),
      converted_at: at,
      first_seen_at: at,
      last_seen_at: at,
      referral_code: 'AAAAAA',
    });
    const b = visit({
      _id: new Types.ObjectId('6a78a0fa0b79a708a0800002'),
      converted_at: at,
      first_seen_at: at,
      last_seen_at: at,
      referral_code: 'BBBBBB',
    });

    const forward = resolveReferralAttribution({
      referredBy: null,
      visits: [a, b],
    });
    const backward = resolveReferralAttribution({
      referredBy: null,
      visits: [b, a],
    });

    expect(forward.candidate).toEqual(backward.candidate);
    // The later row id: the row that was written last.
    expect(forward.candidate?.inviterCode).toBe('BBBBBB');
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

  /*
   * The report form's own check. An inviter naming a friend is the one kind of
   * attribution nobody vouches for, so before it is written down as trusted we
   * ask whether our own funnel happened to watch it happen.
   */
  describe('routeConfirmsInviter', () => {
    it('given a converted row carrying the inviter code > then the route confirms it', () => {
      expect(
        routeConfirmsInviter({
          inviterCode: 'K7M2QX',
          inviterId: INVITER,
          visits: [visit()],
        }),
      ).toBe(true);
    });

    /*
     * Older `?referral_id=` links carry the inviter's raw id instead of a code,
     * and plenty are still in circulation. Reading only the code form would
     * file every one of those arrivals as unproven.
     */
    it('given a legacy row carrying the raw inviter id > then the route still confirms it', () => {
      expect(
        routeConfirmsInviter({
          inviterCode: 'K7M2QX',
          inviterId: INVITER,
          visits: [visit({ referral_code: INVITER })],
        }),
      ).toBe(true);
    });

    it('given a row naming somebody else > then the route confirms nothing', () => {
      expect(
        routeConfirmsInviter({
          inviterCode: 'K7M2QX',
          inviterId: INVITER,
          visits: [visit({ referral_code: 'AAAAAA' })],
        }),
      ).toBe(false);
    });

    it('given a matching row that never converted > then it is not confirmation', () => {
      expect(
        routeConfirmsInviter({
          inviterCode: 'K7M2QX',
          inviterId: INVITER,
          visits: [visit({ converted_at: undefined })],
        }),
      ).toBe(false);
    });

    it('given no rows or no code > then it confirms nothing', () => {
      expect(routeConfirmsInviter({ inviterId: INVITER, visits: [] })).toBe(
        false,
      );
      expect(
        routeConfirmsInviter({
          inviterCode: '',
          inviterId: '',
          visits: [visit()],
        }),
      ).toBe(false);
    });
  });

  /*
   * #4971: the one rule every reader of converted rows shares (the reconciler,
   * the report form's route check and the admin invite code search). Before
   * #2826 a sign-in converted every row on the install, including links an
   * existing member opened after their account was made.
   */
  describe('openedBeforeJoining', () => {
    const joined = new Date('2026-09-20T10:00:00.000Z');

    it('given a link opened before or at the moment the account was made > then it could have brought them in', () => {
      expect(
        openedBeforeJoining(
          { first_seen_at: new Date('2026-09-20T09:48:00.000Z') },
          joined,
        ),
      ).toBe(true);
      expect(openedBeforeJoining({ first_seen_at: joined }, joined)).toBe(true);
    });

    it('given a link opened after the account was made > then it is an existing member tapping a share', () => {
      expect(
        openedBeforeJoining(
          { first_seen_at: new Date('2026-09-20T10:00:00.001Z') },
          joined,
        ),
      ).toBe(false);
    });

    it('given stored strings > then they are read as the dates they hold', () => {
      expect(
        openedBeforeJoining(
          { first_seen_at: '2026-09-20T09:00:00.000Z' },
          '2026-09-20T10:00:00.000Z',
        ),
      ).toBe(true);
    });

    it.each([
      ['no first-seen time', {}, joined],
      [
        'an unreadable first-seen time',
        { first_seen_at: 'not a date' },
        joined,
      ],
      [
        'no creation time',
        { first_seen_at: new Date('2026-09-20T09:00:00.000Z') },
        undefined,
      ],
      [
        'an unreadable creation time',
        { first_seen_at: new Date('2026-09-20T09:00:00.000Z') },
        new Date(Number.NaN),
      ],
      ['no row', null, joined],
    ])('given %s > then nothing is proven', (_label, row, joinedAt) => {
      expect(openedBeforeJoining(row, joinedAt)).toBe(false);
    });
  });
});
