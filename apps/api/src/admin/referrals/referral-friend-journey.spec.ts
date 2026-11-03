import { ForbiddenException, UnauthorizedException } from '@nestjs/common';

import { isAdminReadAction } from '../activity/admin-activity-read';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { ReferralsController } from './referrals.controller';
import { ReferralsService } from './referrals.service';

/*
 * #5392: GET /admin/referrals/:friendId/journey, the "how they got here"
 * panel on the classic Referral Management page. Three gaps, one block each:
 * the country check never saw the friend's market, a visit without consent
 * still answered its landing and step times, and the read wrote no
 * access-log entry.
 */

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const TH_FRIEND = '65f0000000000000000000a1';
const VN_FRIEND = '65f0000000000000000000b2';
const UNMARKED_FRIEND = '65f0000000000000000000c3';

/** Members as stored. A read gets only the fields it selects. */
const MEMBERS: Record<string, Record<string, unknown>> = {
  [TH_FRIEND]: {
    _id: TH_FRIEND,
    email: 'ann@example.com',
    market: 'TH',
    username: 'ann',
  },
  [VN_FRIEND]: {
    _id: VN_FRIEND,
    email: 'binh@example.com',
    market: 'VN',
    username: 'binh',
  },
  // Written before `market` existed: a lean read applies no default.
  [UNMARKED_FRIEND]: {
    _id: UNMARKED_FRIEND,
    email: 'cat@example.com',
    username: 'cat',
  },
};

const LANDED = new Date('2026-09-10T02:00:00.000Z');
const BANNER = new Date('2026-09-10T02:00:05.000Z');
const SIGNUP = new Date('2026-09-10T02:01:40.000Z');
const JOINED = new Date('2026-09-10T02:03:00.000Z');

/** One referralvisits row as stored, converted to `TH_FRIEND`. */
function visit(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    _id: '65f00000000000000000aa01',
    consent_granted: true,
    converted_at: JOINED,
    converted_user_id: TH_FRIEND,
    device: 'iphone',
    first_seen_at: LANDED,
    last_seen_at: SIGNUP,
    link_shape: 'ref',
    referral_code: 'K7M2QX',
    steps_reached: [
      'link_opened',
      'consent_shown',
      'consent_accepted',
      'signup_started',
    ],
    trail: [
      { at: LANDED, step: 'link_opened' },
      { at: BANNER, step: 'consent_shown' },
      { at: SIGNUP, step: 'signup_started' },
    ],
    view_id: 'view-thread-never-read',
    ...extra,
  };
}

/**
 * What Mongo answers for a projection: the fields named and `_id`, the
 * fields not excluded, or the whole document when nothing was selected. The
 * scope bug lived in a projection (the market was never selected), so a mock
 * that ignored it would pass with the bug in place.
 */
function project(
  doc: Record<string, unknown> | undefined,
  fields: unknown,
): Record<string, unknown> | null {
  if (!doc) return null;
  const spec: Array<[string, boolean]> =
    typeof fields === 'string'
      ? fields
          .split(/\s+/)
          .filter(Boolean)
          .map((name): [string, boolean] =>
            name.startsWith('-')
              ? [name.slice(1), false]
              : [name.replace(/^\+/, ''), true],
          )
      : fields && typeof fields === 'object'
        ? Object.entries(fields).map(([name, on]): [string, boolean] => [
            name,
            Boolean(on),
          ])
        : [];
  if (spec.length === 0) return { ...doc };
  const included = spec.filter(([, on]) => on).map(([name]) => name);
  if (included.length > 0) {
    const keep = new Set(['_id', ...included]);
    return Object.fromEntries(
      Object.entries(doc).filter(([name]) => keep.has(name)),
    );
  }
  const dropped = new Set(spec.map(([name]) => name));
  return Object.fromEntries(
    Object.entries(doc).filter(([name]) => !dropped.has(name)),
  );
}

/** A query chain that answers at `exec`, through whatever was selected. */
function readOf(answer: (fields: unknown) => unknown, fields?: unknown) {
  let selected = fields;
  const query = {
    exec: jest.fn(async () => answer(selected)),
    lean: jest.fn(() => query),
    select: jest.fn((next: unknown) => {
      selected = next;
      return query;
    }),
  };
  return query;
}

function serviceWith(visits: Record<string, unknown>[] = [visit()]) {
  const userModel = {
    findById: jest.fn((id: unknown) =>
      readOf((fields) => project(MEMBERS[String(id)], fields)),
    ),
  };
  const visitModel = {
    find: jest.fn((_filter: unknown, fields?: unknown) =>
      readOf((selected) => visits.map((row) => project(row, selected)), fields),
    ),
  };
  const service = new ReferralsService(
    userModel as never,
    // The receipt's payout ledger and reward settings, for the parity test:
    // nobody has earned anything yet, at the shipped limit.
    { find: jest.fn(() => readOf(() => [])) } as never,
    {
      rewardSettings: jest
        .fn()
        .mockResolvedValue({ inviter_max_conversions: 10 }),
    } as never,
    undefined,
    visitModel as never,
  );
  return { service, userModel, visitModel };
}

/** `refused` for the out-of-markets 403; any other failure fails the test. */
async function outcomeOf(read: Promise<unknown>): Promise<string> {
  try {
    await read;
    return 'allowed';
  } catch (error) {
    if (
      error instanceof ForbiddenException &&
      error.message === ADMIN_GEO_OUT_OF_SCOPE
    ) {
      return 'refused';
    }
    throw error;
  }
}

describe('#5392 a country admin reads the friends in their own markets', () => {
  it('a Thailand admin reads a Thailand friend', async () => {
    const { service, visitModel } = serviceWith();

    const { journeys } = await service.getFriendJourney(TH_FRIEND, TH_ACCESS);

    expect(journeys.map((journey) => journey.referral_code)).toEqual([
      'K7M2QX',
    ]);
    expect(visitModel.find).toHaveBeenCalledTimes(1);
  });

  it('a Thailand admin is refused a Vietnam friend, before any visit is read', async () => {
    const { service, visitModel } = serviceWith([
      visit({ converted_user_id: VN_FRIEND }),
    ]);

    await expect(
      outcomeOf(service.getFriendJourney(VN_FRIEND, TH_ACCESS)),
    ).resolves.toBe('refused');
    expect(visitModel.find).not.toHaveBeenCalled();
  });

  it('head office reads a friend in any market, as before', async () => {
    const { service } = serviceWith([visit({ converted_user_id: VN_FRIEND })]);

    const { journeys } = await service.getFriendJourney(VN_FRIEND, HQ_ACCESS);

    expect(journeys.map((journey) => journey.referral_code)).toEqual([
      'K7M2QX',
    ]);
  });

  /*
   * The method's own rule: scoped like the receipt it sits beside. The
   * receipt reads the whole member, so it always saw the market; the journey
   * selected a projection without it. A friend with no market on record is
   * refused by both: a missing market fails closed (`marketCodesOf`).
   */
  it.each([
    {
      admin: 'a Thailand admin',
      friend: 'a Thailand friend',
      access: TH_ACCESS,
      friendId: TH_FRIEND,
      expected: 'allowed',
    },
    {
      admin: 'a Thailand admin',
      friend: 'a Vietnam friend',
      access: TH_ACCESS,
      friendId: VN_FRIEND,
      expected: 'refused',
    },
    {
      admin: 'a Thailand admin',
      friend: 'a friend with no market on record',
      access: TH_ACCESS,
      friendId: UNMARKED_FRIEND,
      expected: 'refused',
    },
    {
      admin: 'head office',
      friend: 'a Vietnam friend',
      access: HQ_ACCESS,
      friendId: VN_FRIEND,
      expected: 'allowed',
    },
  ])(
    '$admin reading $friend gets the answer the receipt gives ($expected)',
    async ({ access, friendId, expected }) => {
      const { service } = serviceWith([]);

      const receipt = await outcomeOf(service.getReceipt(friendId, access));
      const journey = await outcomeOf(
        service.getFriendJourney(friendId, access),
      );

      expect(receipt).toBe(expected);
      expect(journey).toBe(receipt);
    },
  );
});

describe('#5392 a visit without consent answers no time on the way in', () => {
  /*
   * The writer sets `consent_granted` on every beacon but adds to the trail
   * only while it is on, so a friend who agreed and later said no keeps the
   * trail they made while agreeing. Every row also carries its landing times.
   * The read is what holds the line.
   */
  it('drops the landing and step times of a visit without consent, even with a trail on the row', async () => {
    const { service } = serviceWith([visit({ consent_granted: false })]);

    const { journeys } = await service.getFriendJourney(TH_FRIEND, HQ_ACCESS);

    expect(journeys).toHaveLength(1);
    const [journey] = journeys;
    expect(journey.consent_granted).toBe(false);
    expect(journey.first_seen_at).toBeNull();
    expect(journey.last_seen_at).toBeNull();
    expect(journey.steps.map((step) => step.reached_at)).toEqual(
      journey.steps.map(() => null),
    );
    for (const at of [LANDED, BANNER, SIGNUP]) {
      expect(JSON.stringify(journeys)).not.toContain(at.toISOString());
    }
  });

  it('keeps what a visit without consent may show: the invite, the device, the steps reached and the join', async () => {
    const { service } = serviceWith([visit({ consent_granted: false })]);

    const [journey] = (await service.getFriendJourney(TH_FRIEND, HQ_ACCESS))
      .journeys;

    expect(journey).toEqual(
      expect.objectContaining({
        device: 'iphone',
        link_shape: 'ref',
        referral_code: 'K7M2QX',
        stopped_at: 'signup_started',
      }),
    );
    expect(
      journey.steps.filter((step) => step.reached).map((step) => step.step),
    ).toEqual([
      'link_opened',
      'consent_shown',
      'consent_accepted',
      'signup_started',
    ]);
    // Becoming a member is a member fact, not a time on the way in.
    expect(journey.converted_at).toBe(JOINED.toISOString());
  });

  it('keeps every time of a visit with consent, as before', async () => {
    const { service } = serviceWith([visit()]);

    const [journey] = (await service.getFriendJourney(TH_FRIEND, HQ_ACCESS))
      .journeys;

    expect(journey.first_seen_at).toBe(LANDED.toISOString());
    expect(journey.last_seen_at).toBe(SIGNUP.toISOString());
    expect(
      Object.fromEntries(
        journey.steps.map((step) => [step.step, step.reached_at]),
      ),
    ).toEqual(
      expect.objectContaining({
        consent_shown: BANNER.toISOString(),
        link_opened: LANDED.toISOString(),
        signup_started: SIGNUP.toISOString(),
      }),
    );
    expect(journey.converted_at).toBe(JOINED.toISOString());
  });

  it('judges each visit by its own consent, and still puts the latest landing first', async () => {
    const older = visit({
      first_seen_at: new Date('2026-08-01T02:00:00.000Z'),
      referral_code: 'AAAAAA',
    });
    const latest = visit({ consent_granted: false });
    const { service } = serviceWith([older, latest]);

    const { journeys } = await service.getFriendJourney(TH_FRIEND, HQ_ACCESS);

    expect(
      journeys.map((journey) => [journey.referral_code, journey.first_seen_at]),
    ).toEqual([
      ['K7M2QX', null],
      ['AAAAAA', '2026-08-01T02:00:00.000Z'],
    ]);
  });
});

describe('#5392 each journey read writes one access-log entry', () => {
  const ADMIN_REQ = {
    user: { sub: 'admin-1', email: 'ops@gogocash.co', role: 'viewer' },
  };

  function controllerWith({
    access = HQ_ACCESS,
    appendRead = jest.fn().mockResolvedValue(undefined),
  }: { access?: AdminGeoAccess; appendRead?: jest.Mock } = {}) {
    const { service, userModel } = serviceWith();
    const read = jest.spyOn(service, 'getFriendJourney');
    const controller = new ReferralsController(
      service,
      { appendRead } as never,
      { resolveFromRequest: jest.fn(async () => access) } as never,
    );
    return { appendRead, controller, read, userModel };
  }

  it('names the friend, and nothing read about them', async () => {
    const { appendRead, controller } = controllerWith();

    const answer = await controller.getFriendJourney(
      TH_FRIEND,
      ADMIN_REQ as never,
    );

    expect(answer.journeys).toHaveLength(1);
    expect(appendRead).toHaveBeenCalledTimes(1);
    expect(appendRead).toHaveBeenCalledWith({
      actor_id: 'admin-1',
      actor_label: 'ops@gogocash.co',
      action: 'referral.friend_journey_viewed',
      entity_type: 'referral',
      entity_id: TH_FRIEND,
      summary: "Viewed an invited friend's journey",
      metadata: {
        result_count: 1,
        query_kind: 'empty',
        query_len: 0,
        subject_ids: [TH_FRIEND],
      },
    });
    // A name the access log does not know is refused when it is written.
    expect(isAdminReadAction(appendRead.mock.calls[0][0].action)).toBe(true);
    const logged = JSON.stringify(appendRead.mock.calls);
    for (const read of ['K7M2QX', 'iphone', LANDED.toISOString()]) {
      expect(logged).not.toContain(read);
    }
  });

  it('names the friend by the id as stored, even when the link spells it in capitals', async () => {
    const { appendRead, controller } = controllerWith();

    await controller.getFriendJourney(
      TH_FRIEND.toUpperCase(),
      ADMIN_REQ as never,
    );

    expect(appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        entity_id: TH_FRIEND,
        metadata: expect.objectContaining({ subject_ids: [TH_FRIEND] }),
      }),
    );
  });

  it('fails the read when its entry cannot be written', async () => {
    const { controller } = controllerWith({
      appendRead: jest.fn().mockRejectedValue(new Error('mongo down')),
    });

    await expect(
      controller.getFriendJourney(TH_FRIEND, ADMIN_REQ as never),
    ).rejects.toThrow('mongo down');
  });

  it('writes nothing when the read is refused', async () => {
    const { appendRead, controller } = controllerWith({ access: TH_ACCESS });

    await expect(
      controller.getFriendJourney(VN_FRIEND, ADMIN_REQ as never),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
    expect(appendRead).not.toHaveBeenCalled();
  });

  it('refuses a session with no admin identity before anything is read', async () => {
    const { appendRead, controller, read, userModel } = controllerWith();

    await expect(
      controller.getFriendJourney(TH_FRIEND, { user: {} } as never),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(read).not.toHaveBeenCalled();
    expect(userModel.findById).not.toHaveBeenCalled();
    expect(appendRead).not.toHaveBeenCalled();
  });
});
