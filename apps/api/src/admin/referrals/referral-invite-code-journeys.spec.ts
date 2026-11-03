import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';
import {
  ADMIN_V2_INVITE_CODE_BAD_MESSAGE,
  ADMIN_V2_INVITE_CODE_JOURNEYS_MAX,
  ADMIN_V2_INVITE_CODE_JOURNEYS_WINDOW_DAYS,
  ADMIN_V2_REFERRAL_JOURNEY_STEPS,
  type AdminV2ReferralLinkShape,
} from '@gogocash/contracts';

import { REFERRAL_LINK_SHAPES } from 'src/user/referral-link-open';
import { REFERRAL_VIEW_RETENTION_DAYS } from 'src/user/referral-view-id';
import { REFERRAL_VISIT_STEPS } from 'src/user/referral-visit';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { ReferralsService } from './referrals.service';

/*
 * #4971 (BE-19, page 46 board 1B): one invite code's journeys, joined
 * friends only (founder decision, 1 Nov 2026). These pin the read itself:
 * which rows it asks for, who it leaves out, and that a friend who did not
 * accept cookies shows no time. Who may call it, the access-log entry and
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

function chain(result: unknown) {
  const query = {
    exec: jest.fn().mockResolvedValue(result),
    lean: jest.fn(),
    limit: jest.fn(),
    select: jest.fn(),
    sort: jest.fn(),
  };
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
    inScope?: Types.ObjectId[];
    withVisits?: boolean;
  } = {},
) {
  const visitQuery = chain(options.visits ?? [VISIT_A, VISIT_VN, VISIT_B]);
  const friendQuery = chain(
    (options.inScope ?? [FRIEND_A, FRIEND_B]).map((_id) => ({ _id })),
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
  const visitModel = { find: jest.fn().mockReturnValue(visitQuery) };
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
      expect(userModel.findOne).not.toHaveBeenCalled();
      expect(userModel.find).not.toHaveBeenCalled();
    },
  );

  it('refuses an admin whose markets leave out Thailand, before anything is read', async () => {
    const { service, userModel, visitModel } = setup();
    await expect(
      service.getInviteCodeJourneys({ code: CODE }, VN_ACCESS, NOW),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(visitModel.find).not.toHaveBeenCalled();
    expect(userModel.findOne).not.toHaveBeenCalled();
  });

  it('answers no journeys to an admin with no markets, and reads nothing', async () => {
    const { service, userModel, visitModel } = setup();
    await expect(
      service.getInviteCodeJourneys({ code: CODE }, EMPTY_ACCESS, NOW),
    ).resolves.toEqual({
      code: CODE,
      window_days: 90,
      since: SINCE.toISOString(),
      total: 0,
      journeys: [],
    });
    expect(visitModel.find).not.toHaveBeenCalled();
    expect(userModel.findOne).not.toHaveBeenCalled();
  });

  it('answers no journeys when the visit records are not wired', async () => {
    const { service } = setup({ withVisits: false });
    await expect(
      service.getInviteCodeJourneys({ code: CODE }, HQ_ACCESS, NOW),
    ).resolves.toMatchObject({ total: 0, journeys: [] });
  });

  it("asks only for friends who JOINED through the code or its inviter's referral_id link, inside the window, most recent join first", async () => {
    const { service, userModel, visitModel, visitQuery } = setup();
    await service.getInviteCodeJourneys({ code: ' gg7-n2k ' }, TH_ACCESS, NOW);

    expect(userModel.findOne).toHaveBeenCalledWith({ referral_code: CODE });
    expect(visitModel.find).toHaveBeenCalledTimes(1);
    expect(visitModel.find).toHaveBeenCalledWith({
      referral_code: { $in: [CODE, INVITER.toHexString()] },
      converted_user_id: { $ne: null },
      converted_at: { $gte: SINCE },
    });
    expect(visitQuery.sort).toHaveBeenCalledWith({
      converted_at: -1,
      _id: -1,
    });
    // Never the view id: the pseudonymous thread stays in the collection.
    const fields = String(visitQuery.select.mock.calls[0]?.[0]);
    expect(fields).not.toContain('view_id');
    expect(fields).toContain('trail');
  });

  it("reads a member id (a referral_id link) as that member's invite, code included", async () => {
    const { service, userModel, visitModel } = setup();
    const answer = await service.getInviteCodeJourneys(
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
    const { service, userModel } = setup();
    const answer = await service.getInviteCodeJourneys(
      { code: CODE },
      HQ_ACCESS,
      NOW,
    );
    expect(userModel.find).toHaveBeenCalledWith({
      _id: { $in: [FRIEND_A, FRIEND_VN, FRIEND_B] },
      market: { $in: ['TH', null] },
    });
    expect(answer.journeys.map((journey) => journey.friend_id)).toEqual([
      FRIEND_A.toHexString(),
      FRIEND_B.toHexString(),
    ]);
    expect(answer.total).toBe(2);
  });

  it("answers the contract: each friend's id, join time, device, link and every step in order", async () => {
    const { service } = setup();
    const answer = await service.getInviteCodeJourneys(
      { code: CODE },
      TH_ACCESS,
      NOW,
    );
    expect(answer).toMatchObject({
      code: CODE,
      window_days: 90,
      since: SINCE.toISOString(),
      total: 2,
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
    const answer = await service.getInviteCodeJourneys(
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
    const { service } = setup({ visits, inScope: friends });
    const answer = await service.getInviteCodeJourneys(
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
    const answer = await service.getInviteCodeJourneys(
      { code: CODE },
      TH_ACCESS,
      NOW,
    );
    expect(answer).toMatchObject({ code: CODE, total: 0, journeys: [] });
    expect(userModel.find).not.toHaveBeenCalled();
  });
});
