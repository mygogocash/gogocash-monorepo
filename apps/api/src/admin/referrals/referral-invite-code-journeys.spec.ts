import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import {
  ADMIN_V2_INVITE_CODE_BAD_MESSAGE,
  ADMIN_V2_INVITE_CODE_JOURNEYS_MAX,
  ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX,
  ADMIN_V2_INVITE_CODE_JOURNEYS_WINDOW_DAYS,
  ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
  ADMIN_V2_REFERRAL_JOURNEY_STEPS,
  type AdminV2ReferralLinkShape,
} from '@gogocash/contracts';

import { REFERRAL_LINK_SHAPES } from 'src/user/referral-link-open';
import { REFERRAL_VIEW_RETENTION_DAYS } from 'src/user/referral-view-id';
import { REFERRAL_VISIT_STEPS } from 'src/user/referral-visit';
import {
  INVITE_CODE_JOURNEY_VISIT_SORT,
  REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX,
  REFERRAL_VISIT_CODE_CONVERTED_AT_KEY,
  REFERRAL_VISIT_CODE_CONVERTED_AT_PARTIAL,
  inviteCodeJourneyVisitFilter,
} from 'src/user/referral-visit-converted-index.migration';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { ReferralsService } from './referrals.service';

/*
 * #4971 (BE-19, page 46 board 1B): one invite code's journeys, joined
 * friends only (founder decision, 1 Nov 2026): members who opened the invite
 * before their account was made. These pin the read itself: which rows it
 * asks for, who it leaves out, and that a friend who did not accept cookies
 * shows no time. Who may call it, the access-log entry and
 * the 400 words are pinned in referral-invite-code-journeys.http.spec.ts and
 * admin-rbac-guards.spec.ts.
 */

const NOW = new Date('2026-11-03T05:00:00.000Z');
const SINCE = new Date(
  NOW.getTime() - ADMIN_V2_INVITE_CODE_JOURNEYS_WINDOW_DAYS * 86_400_000,
);
const CODE = 'GG7N2K';
const INVITER = new Types.ObjectId('665f0c0ffee00000000c0001');
const FRIEND_A = new Types.ObjectId('665f0c0ffee00000000c0101');
const FRIEND_B = new Types.ObjectId('665f0c0ffee00000000c0102');
const FRIEND_VN = new Types.ObjectId('665f0c0ffee00000000c0109');

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const VN_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};
const EMPTY_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

const at = (iso: string) => new Date(iso);

/** When each friend's account was made (`User.createdAt`). */
const A_JOINED = at('2026-11-01T03:00:00.000Z');
const B_JOINED = at('2026-10-20T08:00:00.000Z');

/** Friend A agreed to cookies: the trail has times. */
const VISIT_A = {
  _id: new Types.ObjectId(),
  consent_granted: true,
  converted_at: at('2026-11-01T03:00:00.000Z'),
  converted_user_id: FRIEND_A,
  device: 'iphone',
  first_seen_at: at('2026-11-01T02:48:00.000Z'),
  last_seen_at: at('2026-11-01T03:05:00.000Z'),
  link_shape: 'ref',
  referral_code: CODE,
  steps_reached: [
    'link_opened',
    'inviter_shown',
    'consent_shown',
    'consent_accepted',
    'signup_started',
    'signup_completed',
    'phone_verified',
  ],
  trail: [
    { step: 'link_opened', at: at('2026-11-01T02:48:00.000Z') },
    { step: 'inviter_shown', at: at('2026-11-01T02:48:01.000Z') },
    { step: 'consent_shown', at: at('2026-11-01T02:49:00.000Z') },
    { step: 'consent_accepted', at: at('2026-11-01T02:50:00.000Z') },
    { step: 'signup_started', at: at('2026-11-01T02:52:00.000Z') },
    { step: 'signup_completed', at: at('2026-11-01T03:00:00.000Z') },
    { step: 'phone_verified', at: at('2026-11-01T03:05:00.000Z') },
  ],
};

/**
 * Friend B said no to cookies, on the inviter's `referral_id` link. A trail
 * with times on such a row must still show none (founder rule, 15 Sep).
 */
const VISIT_B = {
  _id: new Types.ObjectId(),
  consent_granted: false,
  converted_at: at('2026-10-20T08:00:00.000Z'),
  converted_user_id: FRIEND_B,
  device: 'android',
  first_seen_at: at('2026-10-20T07:50:00.000Z'),
  last_seen_at: at('2026-10-20T08:00:00.000Z'),
  link_shape: 'referral_id',
  referral_code: INVITER.toHexString(),
  steps_reached: [
    'link_opened',
    'inviter_shown',
    'consent_shown',
    'consent_declined',
    'signup_started',
    'signup_completed',
  ],
  trail: [{ step: 'link_opened', at: at('2026-10-20T07:50:00.000Z') }],
};

/** A friend whose market is Vietnam: Thailand only, so left out. */
const VISIT_VN = {
  ...VISIT_A,
  _id: new Types.ObjectId(),
  converted_at: at('2026-10-25T08:00:00.000Z'),
  converted_user_id: FRIEND_VN,
};

const READY_CONVERTED_INDEX = {
  name: REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX,
  key: { ...REFERRAL_VISIT_CODE_CONVERTED_AT_KEY },
  partialFilterExpression: { ...REFERRAL_VISIT_CODE_CONVERTED_AT_PARTIAL },
};

const INDEX_NOT_READY =
  'Invite code search is not set up yet: the converted-visit index has not been built. Ask an engineer to run npm run migrate:referral-visit-converted-index.';

function chain(result: unknown) {
  const query = {
    exec: jest.fn().mockResolvedValue(result),
    hint: jest.fn(),
    lean: jest.fn(),
    limit: jest.fn(),
    select: jest.fn(),
    sort: jest.fn(),
  };
  query.hint.mockReturnValue(query);
  query.lean.mockReturnValue(query);
  query.limit.mockReturnValue(query);
  query.select.mockReturnValue(query);
  query.sort.mockReturnValue(query);
  return query;
}

function setup(
  options: {
    inviter?: unknown;
    visits?: unknown[];
    /** The friends the market filter keeps, as the member lookup answers. */
    members?: { _id: Types.ObjectId; createdAt?: unknown }[];
    withVisits?: boolean;
  } = {},
) {
  const visitQuery = chain(options.visits ?? [VISIT_A, VISIT_VN, VISIT_B]);
  const friendQuery = chain(
    options.members ?? [
      { _id: FRIEND_A, createdAt: A_JOINED },
      { _id: FRIEND_B, createdAt: B_JOINED },
    ],
  );
  const inviterQuery = chain(
    options.inviter === undefined
      ? { _id: INVITER, referral_code: CODE }
      : options.inviter,
  );
  const userModel = {
    find: jest.fn().mockReturnValue(friendQuery),
    findById: jest.fn().mockReturnValue(inviterQuery),
    findOne: jest.fn().mockReturnValue(inviterQuery),
  };
  const visitModel = {
    find: jest.fn().mockReturnValue(visitQuery),
    collection: {
      indexes: jest.fn().mockResolvedValue([READY_CONVERTED_INDEX]),
    },
  };
  const service = new ReferralsService(
    userModel as never,
    { find: jest.fn().mockReturnValue(chain([])) } as never,
    { rewardSettings: jest.fn() } as never,
    undefined,
    options.withVisits === false ? undefined : (visitModel as never),
  );
  return { service, userModel, visitModel, visitQuery, friendQuery };
}

describe('BE-19 contract pins (#4971)', () => {
  it("the contract's step list is the API's REFERRAL_VISIT_STEPS, in order", () => {
    expect([...ADMIN_V2_REFERRAL_JOURNEY_STEPS]).toEqual([
      ...REFERRAL_VISIT_STEPS,
    ]);
  });

  it("the window is the visitor record's 90 days", () => {
    expect(ADMIN_V2_INVITE_CODE_JOURNEYS_WINDOW_DAYS).toBe(
      REFERRAL_VIEW_RETENTION_DAYS,
    );
  });

  it('every link shape the API records is one the contract names', () => {
    const shapes: readonly AdminV2ReferralLinkShape[] = REFERRAL_LINK_SHAPES;
    expect([...shapes].sort()).toEqual(['liff_state', 'ref', 'referral_id']);
  });
});

describe('ReferralsService.getInviteCodeJourneys (#4971)', () => {
  it.each([
    ['five characters', 'GG7N2'],
    ['seven characters', 'GG7N2KX'],
    ['only dashes', '---'],
    ['nothing', ''],
  ])(
    'refuses %s with 400 and the contract words, before anything is read',
    async (_label, code) => {
      const { service, userModel, visitModel } = setup();
      await expect(
        service.getInviteCodeJourneys({ code }, HQ_ACCESS, NOW),
      ).rejects.toThrow(
        new BadRequestException(ADMIN_V2_INVITE_CODE_BAD_MESSAGE),
      );
      expect(visitModel.find).not.toHaveBeenCalled();
      expect(visitModel.collection.indexes).not.toHaveBeenCalled();
      expect(userModel.findOne).not.toHaveBeenCalled();
      expect(userModel.find).not.toHaveBeenCalled();
    },
  );

  it('refuses an admin whose markets leave out Thailand with 403 and the contract words, before anything is read', async () => {
    const { service, userModel, visitModel } = setup();
    const refused = service.getInviteCodeJourneys(
      { code: CODE },
      VN_ACCESS,
      NOW,
    );
    await expect(refused).rejects.toBeInstanceOf(ForbiddenException);
    // Review round 2, L2: the words the contract promises and the admin
    // mock's refused state answers, not merely some 403.
    await expect(refused).rejects.toThrow(
      new ForbiddenException(ADMIN_V2_OUT_OF_SCOPE_MESSAGE),
    );
    expect(visitModel.find).not.toHaveBeenCalled();
    // A missing index never hides a refusal: the 403 comes first.
    expect(visitModel.collection.indexes).not.toHaveBeenCalled();
    expect(userModel.findOne).not.toHaveBeenCalled();
  });

  it('answers no journeys to an admin with no markets, and reads nothing', async () => {
    const { service, userModel, visitModel } = setup();
    await expect(
      service.getInviteCodeJourneys({ code: CODE }, EMPTY_ACCESS, NOW),
    ).resolves.toEqual({
      answer: {
        code: CODE,
        window_days: 90,
        since: SINCE.toISOString(),
        total: 0,
        total_capped: false,
        journeys: [],
      },
      inviterId: null,
    });
    expect(visitModel.find).not.toHaveBeenCalled();
    expect(visitModel.collection.indexes).not.toHaveBeenCalled();
    expect(userModel.findOne).not.toHaveBeenCalled();
  });

  it('answers no journeys when the visit records are not wired', async () => {
    const { service } = setup({ withVisits: false });
    await expect(
      service.getInviteCodeJourneys({ code: CODE }, HQ_ACCESS, NOW),
    ).resolves.toEqual({
      answer: expect.objectContaining({ total: 0, journeys: [] }),
      inviterId: null,
    });
  });

  it("asks only for rows that turned into a member, on the code or its inviter's referral_id link, inside the window, most recent first, and reads a bounded number", async () => {
    const { service, userModel, visitModel, visitQuery } = setup();
    await service.getInviteCodeJourneys({ code: ' gg7-n2k ' }, TH_ACCESS, NOW);

    expect(userModel.findOne).toHaveBeenCalledWith({ referral_code: CODE });
    expect(visitModel.find).toHaveBeenCalledTimes(1);
    const filter = {
      referral_code: { $in: [CODE, INVITER.toHexString()] },
      converted_user_id: { $ne: null },
      converted_at: { $gte: SINCE, $exists: true },
    };
    expect(
      inviteCodeJourneyVisitFilter([CODE, INVITER.toHexString()], SINCE),
    ).toEqual(filter);
    expect(visitModel.find).toHaveBeenCalledWith(filter);
    expect(visitQuery.sort).toHaveBeenCalledWith(
      INVITE_CODE_JOURNEY_VISIT_SORT,
    );
    expect(visitQuery.hint).toHaveBeenCalledWith(
      REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX,
    );
    // One more than the read keeps, so a longer history is known to exist.
    expect(visitQuery.limit).toHaveBeenCalledWith(
      ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX + 1,
    );
    // Never the view id: the pseudonymous thread stays in the collection.
    const fields = String(visitQuery.select.mock.calls[0]?.[0]);
    expect(fields).not.toContain('view_id');
    expect(fields).toContain('trail');
  });

  it('answers 503 and reads no visits or members when the converted index is missing', async () => {
    const { service, userModel, visitModel } = setup();
    visitModel.collection.indexes.mockResolvedValue([]);
    const error = await service
      .getInviteCodeJourneys({ code: CODE }, HQ_ACCESS, NOW)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getResponse()).toEqual({
      code: 'INVITE_CODE_JOURNEYS_INDEX_NOT_READY',
      message: INDEX_NOT_READY,
    });
    expect(visitModel.find).not.toHaveBeenCalled();
    expect(userModel.findOne).not.toHaveBeenCalled();
    expect(userModel.find).not.toHaveBeenCalled();
  });

  it('answers 503 when the index key is in another order, and does not hint that index', async () => {
    const { service, visitModel } = setup();
    visitModel.collection.indexes.mockResolvedValue([
      {
        name: REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX,
        key: { converted_at: -1, referral_code: 1, _id: -1 },
        partialFilterExpression: {
          ...REFERRAL_VISIT_CODE_CONVERTED_AT_PARTIAL,
        },
      },
    ]);
    await expect(
      service.getInviteCodeJourneys({ code: CODE }, HQ_ACCESS, NOW),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(visitModel.find).not.toHaveBeenCalled();
  });

  it('checks the index again after a refusal, so the migration takes effect without a restart', async () => {
    const { service, visitModel } = setup();
    visitModel.collection.indexes.mockResolvedValueOnce([]);
    await expect(
      service.getInviteCodeJourneys({ code: CODE }, HQ_ACCESS, NOW),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    await service.getInviteCodeJourneys({ code: CODE }, HQ_ACCESS, NOW);
    expect(visitModel.collection.indexes).toHaveBeenCalledTimes(2);
    expect(visitModel.find).toHaveBeenCalledTimes(1);
  });

  it('reads the index list once, then trusts it', async () => {
    const { service, visitModel } = setup();
    await service.getInviteCodeJourneys({ code: CODE }, HQ_ACCESS, NOW);
    await service.getInviteCodeJourneys({ code: CODE }, HQ_ACCESS, NOW);
    expect(visitModel.collection.indexes).toHaveBeenCalledTimes(1);
    expect(visitModel.find).toHaveBeenCalledTimes(2);
  });

  it('does not call a failed index listing "not ready": it rethrows, reads nothing, and the next search checks again', async () => {
    const { service, userModel, visitModel } = setup();
    const denied = Object.assign(new Error('not authorised'), { code: 13 });
    visitModel.collection.indexes.mockRejectedValueOnce(denied);
    await expect(
      service.getInviteCodeJourneys({ code: CODE }, HQ_ACCESS, NOW),
    ).rejects.toBe(denied);
    expect(visitModel.find).not.toHaveBeenCalled();
    expect(userModel.findOne).not.toHaveBeenCalled();

    await service.getInviteCodeJourneys({ code: CODE }, HQ_ACCESS, NOW);
    expect(visitModel.collection.indexes).toHaveBeenCalledTimes(2);
    expect(visitModel.find).toHaveBeenCalledTimes(1);
  });

  it("reads a member id (a referral_id link) as that member's invite, code included", async () => {
    const { service, userModel, visitModel } = setup();
    const { answer } = await service.getInviteCodeJourneys(
      { code: INVITER.toHexString().toUpperCase() },
      HQ_ACCESS,
      NOW,
    );
    expect(answer.code).toBe(INVITER.toHexString());
    expect(userModel.findById).toHaveBeenCalledWith(INVITER.toHexString());
    expect(visitModel.find).toHaveBeenCalledWith(
      expect.objectContaining({
        referral_code: { $in: [INVITER.toHexString(), CODE] },
      }),
    );
  });

  it('a code no member holds still finds the friends recorded under it', async () => {
    const { service, visitModel } = setup({ inviter: null });
    await service.getInviteCodeJourneys({ code: CODE }, HQ_ACCESS, NOW);
    expect(visitModel.find).toHaveBeenCalledWith(
      expect.objectContaining({ referral_code: { $in: [CODE] } }),
    );
  });

  it('lists Thailand friends only (unset reads as Thailand), even for head office', async () => {
    const { service, userModel, friendQuery } = setup();
    const { answer } = await service.getInviteCodeJourneys(
      { code: CODE },
      HQ_ACCESS,
      NOW,
    );
    expect(userModel.find).toHaveBeenCalledWith({
      _id: { $in: [FRIEND_A, FRIEND_VN, FRIEND_B] },
      market: { $in: ['TH', null] },
    });
    // The creation time is read to judge each row against (#2819).
    expect(friendQuery.select).toHaveBeenCalledWith('_id createdAt');
    expect(answer.journeys.map((journey) => journey.friend_id)).toEqual([
      FRIEND_A.toHexString(),
      FRIEND_B.toHexString(),
    ]);
    expect(answer.total).toBe(2);
  });

  it("answers the contract: each friend's id, join time, device, link and every step in order", async () => {
    const { service } = setup();
    const { answer } = await service.getInviteCodeJourneys(
      { code: CODE },
      TH_ACCESS,
      NOW,
    );
    expect(answer).toMatchObject({
      code: CODE,
      window_days: 90,
      since: SINCE.toISOString(),
      total: 2,
      total_capped: false,
    });
    const [a, b] = answer.journeys;
    expect(Object.keys(a).sort()).toEqual(
      [
        'consent_granted',
        'device',
        'first_seen_at',
        'friend_id',
        'joined_at',
        'last_seen_at',
        'link_shape',
        'steps',
        'stopped_at',
      ].sort(),
    );
    expect(a).toMatchObject({
      friend_id: FRIEND_A.toHexString(),
      joined_at: '2026-11-01T03:00:00.000Z',
      device: 'iphone',
      link_shape: 'ref',
      consent_granted: true,
      first_seen_at: '2026-11-01T02:48:00.000Z',
      last_seen_at: '2026-11-01T03:05:00.000Z',
      stopped_at: 'phone_verified',
    });
    expect(a.steps.map((row) => row.step)).toEqual([
      ...ADMIN_V2_REFERRAL_JOURNEY_STEPS,
    ]);
    expect(a.steps.find((row) => row.step === 'consent_accepted')).toEqual({
      step: 'consent_accepted',
      reached: true,
      reached_at: '2026-11-01T02:50:00.000Z',
    });
    expect(a.steps.find((row) => row.step === 'first_activation')).toEqual({
      step: 'first_activation',
      reached: false,
      reached_at: null,
    });
    expect(b).toMatchObject({
      friend_id: FRIEND_B.toHexString(),
      link_shape: 'referral_id',
      consent_granted: false,
      stopped_at: 'signup_completed',
    });
  });

  it('shows no time before the join for a friend who did not accept cookies, even when one was kept', async () => {
    const { service } = setup();
    const { answer } = await service.getInviteCodeJourneys(
      { code: CODE },
      TH_ACCESS,
      NOW,
    );
    const refused = answer.journeys.find(
      (journey) => journey.friend_id === FRIEND_B.toHexString(),
    );
    expect(refused?.steps.filter((row) => row.reached)).toHaveLength(6);
    expect(refused?.steps.every((row) => row.reached_at === null)).toBe(true);
    // The landing times every row carries stay off the screen too; the join
    // is a member fact and shows.
    expect(refused).toMatchObject({
      first_seen_at: null,
      last_seen_at: null,
      joined_at: '2026-10-20T08:00:00.000Z',
    });
  });

  it(`lists at most ${ADMIN_V2_INVITE_CODE_JOURNEYS_MAX} journeys, most recent join first, and counts them all`, async () => {
    const friends = Array.from(
      { length: ADMIN_V2_INVITE_CODE_JOURNEYS_MAX + 1 },
      () => new Types.ObjectId(),
    );
    const visits = friends.map((friend, index) => ({
      ...VISIT_A,
      _id: new Types.ObjectId(),
      converted_user_id: friend,
      converted_at: new Date(NOW.getTime() - (index + 1) * 60_000),
    }));
    const { service } = setup({
      visits,
      members: visits.map((visit) => ({
        _id: visit.converted_user_id,
        createdAt: visit.converted_at,
      })),
    });
    const { answer } = await service.getInviteCodeJourneys(
      { code: CODE },
      TH_ACCESS,
      NOW,
    );
    expect(answer.total).toBe(ADMIN_V2_INVITE_CODE_JOURNEYS_MAX + 1);
    expect(answer.journeys).toHaveLength(ADMIN_V2_INVITE_CODE_JOURNEYS_MAX);
    expect(answer.journeys.map((journey) => journey.friend_id)).toEqual(
      friends
        .slice(0, ADMIN_V2_INVITE_CODE_JOURNEYS_MAX)
        .map((friend) => friend.toHexString()),
    );
  });

  it('a code nobody joined through answers no journeys and asks for no member', async () => {
    const { service, userModel } = setup({ visits: [] });
    const { answer } = await service.getInviteCodeJourneys(
      { code: CODE },
      TH_ACCESS,
      NOW,
    );
    expect(answer).toMatchObject({ code: CODE, total: 0, journeys: [] });
    expect(userModel.find).not.toHaveBeenCalled();
  });

  /*
   * Review round 1, M1. Before #2826 (26 Sep 2026) a sign-in converted every
   * row on the install, including a link an existing member opened after
   * their account was made. Those rows are still in the collection; the
   * reconciler and the report form's route check refuse them, and so must
   * this search.
   */
  it('leaves out a link opened after the account was made, and a row with no first-seen time', async () => {
    const MEMBER = new Types.ObjectId('665f0c0ffee00000000c0201');
    const NO_FIRST_SEEN = new Types.ObjectId('665f0c0ffee00000000c0202');
    const tappedLater = {
      ...VISIT_A,
      _id: new Types.ObjectId(),
      converted_user_id: MEMBER,
      converted_at: at('2026-09-20T10:05:00.000Z'),
      first_seen_at: at('2026-09-20T10:00:00.000Z'),
    };
    const noFirstSeen = {
      ...VISIT_A,
      _id: new Types.ObjectId(),
      converted_user_id: NO_FIRST_SEEN,
      converted_at: at('2026-10-02T00:00:00.000Z'),
      first_seen_at: undefined,
    };
    const { service } = setup({
      visits: [VISIT_A, noFirstSeen, tappedLater],
      members: [
        { _id: FRIEND_A, createdAt: A_JOINED },
        // Both accounts were made inside the window.
        { _id: MEMBER, createdAt: at('2026-09-01T00:00:00.000Z') },
        { _id: NO_FIRST_SEEN, createdAt: at('2026-10-01T00:00:00.000Z') },
      ],
    });
    const { answer } = await service.getInviteCodeJourneys(
      { code: CODE },
      TH_ACCESS,
      NOW,
    );
    expect(answer.journeys.map((journey) => journey.friend_id)).toEqual([
      FRIEND_A.toHexString(),
    ]);
    expect(answer.total).toBe(1);
  });

  it('leaves out a friend whose account has no readable creation time: nothing can be judged against it', async () => {
    const { service } = setup({
      members: [
        { _id: FRIEND_A, createdAt: A_JOINED },
        { _id: FRIEND_B, createdAt: undefined },
      ],
    });
    const { answer } = await service.getInviteCodeJourneys(
      { code: CODE },
      TH_ACCESS,
      NOW,
    );
    expect(answer.journeys.map((journey) => journey.friend_id)).toEqual([
      FRIEND_A.toHexString(),
    ]);
  });

  /*
   * Review round 1, L1. `converted_at` is the sign-in that proved the install
   * belongs to the member, which can come days after the account was made
   * (for example when the account was made on another phone).
   */
  it('dates each join by when the account was made, keeps the window on it, and lists the most recent account first', async () => {
    const LATE_SIGN_IN = new Types.ObjectId('665f0c0ffee00000000c0301');
    const OLD_ACCOUNT = new Types.ObjectId('665f0c0ffee00000000c0302');
    const RECENT = new Types.ObjectId('665f0c0ffee00000000c0303');
    const row = (
      friend: Types.ObjectId,
      firstSeen: string,
      converted: string,
    ) => ({
      ...VISIT_A,
      _id: new Types.ObjectId(),
      converted_user_id: friend,
      first_seen_at: at(firstSeen),
      converted_at: at(converted),
    });
    const { service } = setup({
      // As the read sorts them: latest conversion first.
      visits: [
        row(
          LATE_SIGN_IN,
          '2026-10-09T23:50:00.000Z',
          '2026-10-28T00:00:00.000Z',
        ),
        row(RECENT, '2026-10-19T23:50:00.000Z', '2026-10-20T00:10:00.000Z'),
        row(
          OLD_ACCOUNT,
          '2026-06-30T23:50:00.000Z',
          '2026-09-10T00:00:00.000Z',
        ),
      ],
      members: [
        { _id: LATE_SIGN_IN, createdAt: at('2026-10-10T00:00:00.000Z') },
        { _id: RECENT, createdAt: at('2026-10-20T00:00:00.000Z') },
        // Made before the window opened, converted inside it.
        { _id: OLD_ACCOUNT, createdAt: at('2026-07-01T00:00:00.000Z') },
      ],
    });
    const { answer } = await service.getInviteCodeJourneys(
      { code: CODE },
      TH_ACCESS,
      NOW,
    );
    expect(
      answer.journeys.map((journey) => [journey.friend_id, journey.joined_at]),
    ).toEqual([
      [RECENT.toHexString(), '2026-10-20T00:00:00.000Z'],
      [LATE_SIGN_IN.toHexString(), '2026-10-10T00:00:00.000Z'],
    ]);
    expect(answer.total).toBe(2);
  });

  /*
   * Review round 1, L3. The search reveals who one member invited, so the
   * access log names that member too. The inviter goes to the controller
   * beside the answer, never inside it.
   */
  describe('names the inviter whose invite was searched, beside the answer', () => {
    it('a code: the member who holds it', async () => {
      const { service } = setup();
      const search = await service.getInviteCodeJourneys(
        { code: CODE },
        TH_ACCESS,
        NOW,
      );
      expect(search.inviterId).toBe(INVITER.toHexString());
      expect(JSON.stringify(search.answer)).not.toContain(
        INVITER.toHexString(),
      );
    });

    it('a member id: that member, when one exists', async () => {
      const { service } = setup();
      const search = await service.getInviteCodeJourneys(
        { code: INVITER.toHexString() },
        TH_ACCESS,
        NOW,
      );
      expect(search.inviterId).toBe(INVITER.toHexString());
    });

    it('a code nobody joined through still names its inviter', async () => {
      const { service } = setup({ visits: [] });
      const search = await service.getInviteCodeJourneys(
        { code: CODE },
        TH_ACCESS,
        NOW,
      );
      expect(search.answer.journeys).toEqual([]);
      expect(search.inviterId).toBe(INVITER.toHexString());
    });

    it.each([
      ['a code no member holds', CODE],
      ['a member id no member has', '665f0c0ffee00000000c0999'],
    ])('%s: nobody', async (_label, code) => {
      const { service } = setup({ inviter: null });
      const search = await service.getInviteCodeJourneys(
        { code },
        TH_ACCESS,
        NOW,
      );
      expect(search.inviterId).toBeNull();
    });
  });

  /*
   * Review round 1, L4. A popular code must not load its whole history: the
   * read stops at ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX rows, and the answer
   * says when it did, so the count reads "N or more".
   */
  /** `count` joined friends on the code, one row each, the latest first. */
  function busyCode(count: number) {
    const visits = Array.from({ length: count }, (_, index) => ({
      ...VISIT_A,
      _id: new Types.ObjectId(),
      converted_user_id: new Types.ObjectId(),
      converted_at: new Date(NOW.getTime() - (index + 1) * 60_000),
    }));
    return setup({
      visits,
      members: visits.map((visit) => ({
        _id: visit.converted_user_id,
        createdAt: visit.converted_at,
      })),
    });
  }

  it(`reads at most ${ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX} rows and says the total is a floor when more are on record`, async () => {
    const { service, userModel } = busyCode(
      ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX + 1,
    );
    const { answer } = await service.getInviteCodeJourneys(
      { code: CODE },
      TH_ACCESS,
      NOW,
    );
    expect(answer.total_capped).toBe(true);
    expect(answer.total).toBe(ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX);
    expect(answer.journeys).toHaveLength(ADMIN_V2_INVITE_CODE_JOURNEYS_MAX);
    // The extra row only proves there is more; nobody is looked up for it.
    expect(userModel.find).toHaveBeenCalledTimes(1);
    const [filter] = userModel.find.mock.calls[0] as [
      { _id: { $in: unknown[] } },
    ];
    expect(filter._id.$in).toHaveLength(ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX);
  });

  /*
   * Review round 2, L1: the boundary. A code with exactly
   * ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX joined rows has no row past the
   * read, so its total is exact: "500", never "500 or more".
   */
  it(`reads exactly ${ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX} rows as the whole history: the total is exact, not a floor`, async () => {
    const { service, userModel } = busyCode(
      ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX,
    );
    const { answer } = await service.getInviteCodeJourneys(
      { code: CODE },
      TH_ACCESS,
      NOW,
    );
    expect(answer.total_capped).toBe(false);
    expect(answer.total).toBe(ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX);
    expect(answer.journeys).toHaveLength(ADMIN_V2_INVITE_CODE_JOURNEYS_MAX);
    const [filter] = userModel.find.mock.calls[0] as [
      { _id: { $in: unknown[] } },
    ];
    expect(filter._id.$in).toHaveLength(ADMIN_V2_INVITE_CODE_JOURNEYS_READ_MAX);
  });
});
