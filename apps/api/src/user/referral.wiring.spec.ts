import {
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { StoredMediaService } from 'src/media/stored-media.service';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { ReferralProgramme } from 'src/point/schemas/referral-programme.schema';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';

import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import { ensureUserReferralCode } from './referral-code.util';
import { MongoReferralAdapter } from './referral.mongo.adapter';
import { REFERRAL_PORT_PROVIDER } from './referral.mongo.adapter';
import { ReferralPort } from './referral.port';
import { USER_SERVICE_AUX_PORT_PROVIDER } from './user-service-aux.mongo.adapter';
import { advanceReferralMemberSteps } from './referral-step-advance';
import { ReferralFunnelDay } from './schemas/referral-funnel-day.schema';
import { ReferralVisit } from './schemas/referral-visit.schema';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { User } from './schemas/user.schema';
import { UserAccountPort } from './user-account.port';
import { UserService } from './user.service';

const MEMBER = new Types.ObjectId('646704a00000000000000100');
const VIEW_ID = 'view-fixture';
const EXPIRES = new Date('2099-02-01T00:00:00.000Z');

jest.mock('./referral-view-id', () => ({
  ...jest.requireActual('./referral-view-id'),
  resolveReferralViewId: () => VIEW_ID,
}));

/** A model stand-in whose reads answer through `answer`, or throw. */
function readModel(name: string, calls: unknown[][], answer?: unknown) {
  const chain = (value: unknown) => {
    const query = {
      exec: async () => value,
      lean: () => query,
      select: () => query,
      then: (resolve: (v: unknown) => unknown) => resolve(value),
    };
    return query;
  };
  const read =
    (method: string) =>
    (...args: unknown[]) => {
      if (answer === undefined) {
        throw new Error(`Unexpected ${name}.${method}`);
      }
      calls.push([`${name}.${method}`, ...args]);
      return chain(answer);
    };
  return {
    distinct: async (...args: unknown[]) => read('distinct')(...args).exec(),
    find: read('find'),
    findOne: read('findOne'),
    updateMany: async () => {
      throw new Error(`Unexpected ${name}.updateMany`);
    },
    updateOne: async () => {
      throw new Error(`Unexpected ${name}.updateOne`);
    },
  };
}

async function build(inject: boolean, calls: unknown[][]) {
  const port = {
    findAnonymousVisitsOfView: async (viewId: string) => {
      calls.push(['port.findAnonymousVisitsOfView', viewId]);
      return [{ _id: MEMBER, expires_at: EXPIRES }];
    },
    findVisitsConvertedBy: async (userId: Types.ObjectId) => {
      calls.push(['port.findVisitsConvertedBy', userId]);
      return [];
    },
    listConvertedMemberIds: async () => {
      throw new Error('the service does not list converted members');
    },
    readProgrammePayoutHold: async () => {
      calls.push(['port.readProgrammePayoutHold']);
      return { _id: MEMBER, referral_bonus_paused: true };
    },
  };
  const answers = inject
    ? {}
    : {
        visits: [{ _id: MEMBER, expires_at: EXPIRES }],
        programme: { _id: MEMBER, referral_bonus_paused: true },
      };
  return Test.createTestingModule({
    providers: [
      UserService,
      { provide: getModelToken(User.name), useValue: {} },
      { provide: getModelToken(UserMyCashback.name), useValue: {} },
      { provide: getModelToken(QuestTaskActivity.name), useValue: {} },
      { provide: getModelToken(WithdrawMethod.name), useValue: {} },
      {
        provide: UserAccountPort,
        useValue: {
          findByIdSelect: async () => ({ referral_bonus_eligible: true }),
        },
      },
      { provide: StoredMediaService, useValue: {} },
      { provide: GoGoPassAccountLifecycleService, useValue: {} },
      {
        provide: getModelToken(ReferralVisit.name),
        useValue: readModel('visits', calls, answers.visits),
      },
      {
        provide: getModelToken(ReferralFunnelDay.name),
        useValue: readModel('funnel', calls),
      },
      {
        provide: getModelToken(ReferralProgramme.name),
        useValue: readModel('programme', calls, answers.programme),
      },
      ...(inject
        ? [{ provide: ReferralPort, useValue: port }]
        : [REFERRAL_PORT_PROVIDER]),
      USER_SERVICE_AUX_PORT_PROVIDER,
    ],
  }).compile();
}

describe('UserService referral port wiring (#6467 Part 4)', () => {
  it('reads the funnel and the hold through the injected port, never the models', async () => {
    const calls: unknown[][] = [];
    const module = await build(true, calls);
    try {
      const service = module.get(UserService);
      await service.recordReferralMemberStepFor(MEMBER, 'phone_verified');
      await expect(
        service.summariseReferralView({ consentId: 'c_fixture_consent' }),
      ).resolves.toEqual({ deletesOn: EXPIRES, held: 1 });
      await expect(
        service.ownReferralBonusEligible(MEMBER.toHexString()),
      ).resolves.toBe(false);
      expect(calls).toEqual([
        ['port.findVisitsConvertedBy', MEMBER],
        ['port.findAnonymousVisitsOfView', VIEW_ID],
        ['port.readProgrammePayoutHold'],
      ]);
    } finally {
      await module.close();
    }
  });

  it('falls back to the MongoDB adapter over the same models, with the same filters', async () => {
    const calls: unknown[][] = [];
    const module = await build(false, calls);
    try {
      const service = module.get(UserService);
      await expect(
        service.summariseReferralView({ consentId: 'c_fixture_consent' }),
      ).resolves.toEqual({ deletesOn: EXPIRES, held: 1 });
      await expect(
        service.ownReferralBonusEligible(MEMBER.toHexString()),
      ).resolves.toBe(false);
      expect(calls).toEqual([
        [
          'visits.find',
          { converted_user_id: { $exists: false }, view_id: VIEW_ID },
        ],
        ['programme.findOne'],
      ]);
    } finally {
      await module.close();
    }
  });

  it('advances member steps through the port it is given, never the visit model', async () => {
    const calls: unknown[][] = [];
    const port = {
      findVisitsConvertedBy: async (userId: Types.ObjectId) => {
        calls.push(['findVisitsConvertedBy', userId]);
        return [];
      },
      listConvertedMemberIds: async () => {
        calls.push(['listConvertedMemberIds']);
        return [MEMBER, null];
      },
      addConvertedVisitStep: async (...args: unknown[]) => {
        calls.push(['addConvertedVisitStep', ...args]);
      },
      appendConsentedConvertedTrail: async (...args: unknown[]) => {
        calls.push(['appendConsentedConvertedTrail', ...args]);
      },
      // #6467 Part 6: the day tally is on the port too.
      countFunnelStep: async () => {
        calls.push(['countFunnelStep']);
      },
    };
    const summary = await advanceReferralMemberSteps(
      {
        friendState: async () => ({ phoneVerified: true }),
        funnelModel: readModel('funnel', calls) as never,
        referrals: port,
        visitModel: readModel('visits', calls) as never,
      },
      { apply: true },
    );
    expect(summary).toEqual({ examined: 1, stepsClaimed: 1 });
    expect(calls).toEqual([
      ['listConvertedMemberIds'],
      ['findVisitsConvertedBy', MEMBER],
    ]);
  });

  it('declares the port token and binds the adapter to both models', () => {
    expect(
      Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, UserService),
    ).toContainEqual({ index: expect.any(Number), param: ReferralPort });
    expect(
      Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, MongoReferralAdapter),
    ).toEqual(
      expect.arrayContaining([
        { index: 0, param: getModelToken(ReferralVisit.name) },
        { index: 1, param: getModelToken(ReferralProgramme.name) },
      ]),
    );
  });
});

describe('UserService referral write wiring (#6467 Part 7)', () => {
  const JOINED = new Date('2099-01-05T00:00:00.000Z');
  const TRAIL_CAP = 50;

  /** A model stand-in whose every call is recorded; writes answer counts. */
  function writeModel(name: string, calls: unknown[][]) {
    const record =
      (method: string, answer: unknown) =>
      async (...args: unknown[]) => {
        calls.push([`${name}.${method}`, ...args]);
        return answer;
      };
    return {
      deleteMany: record('deleteMany', { deletedCount: 2 }),
      find: (...args: unknown[]) => {
        calls.push([`${name}.find`, ...args]);
        const rows = [{ _id: MEMBER, consent_granted: true, device: 'ios' }];
        return { lean: () => ({ exec: async () => rows }) };
      },
      updateMany: record('updateMany', { modifiedCount: 1 }),
      updateOne: record('updateOne', {}),
    };
  }

  async function buildWrites(inject: boolean, calls: unknown[][]) {
    const port = {
      addConvertedVisitStep: async (...args: unknown[]) => {
        calls.push(['port.addConvertedVisitStep', ...args]);
      },
      appendConsentedConvertedTrail: async (...args: unknown[]) => {
        calls.push(['port.appendConsentedConvertedTrail', ...args]);
      },
      // #6467 Part 6: the member step's day tally is on the port too.
      countFunnelStep: async (...args: unknown[]) => {
        calls.push(['port.countFunnelStep', ...args]);
      },
      convertAnonymousVisitsOfView: async (...args: unknown[]) => {
        calls.push(['port.convertAnonymousVisitsOfView', ...args]);
        return 1;
      },
      deleteAnonymousVisitsOfView: async (...args: unknown[]) => {
        calls.push(['port.deleteAnonymousVisitsOfView', ...args]);
        return 2;
      },
      findVisitsConvertedBy: async (userId: Types.ObjectId) => {
        calls.push(['port.findVisitsConvertedBy', userId]);
        return [{ _id: MEMBER, consent_granted: true, device: 'ios' }];
      },
    };
    const visits = inject
      ? readModel('visits', calls)
      : writeModel('visits', calls);
    return Test.createTestingModule({
      providers: [
        UserService,
        {
          provide: getModelToken(User.name),
          useValue: {
            findById: () => ({
              select: () => ({
                lean: () => ({ exec: async () => ({ createdAt: JOINED }) }),
              }),
            }),
          },
        },
        { provide: getModelToken(UserMyCashback.name), useValue: {} },
        { provide: getModelToken(QuestTaskActivity.name), useValue: {} },
        { provide: getModelToken(WithdrawMethod.name), useValue: {} },
        { provide: StoredMediaService, useValue: {} },
        { provide: GoGoPassAccountLifecycleService, useValue: {} },
        { provide: getModelToken(ReferralVisit.name), useValue: visits },
        {
          provide: getModelToken(ReferralFunnelDay.name),
          useValue: writeModel('funnel', calls),
        },
        ...(inject
          ? [{ provide: ReferralPort, useValue: port }]
          : [REFERRAL_PORT_PROVIDER]),
        USER_SERVICE_AUX_PORT_PROVIDER,
      ],
    }).compile();
  }

  async function drive(service: UserService) {
    await service.recordReferralMemberStepFor(MEMBER, 'phone_verified');
    await service.convertReferralVisitOnSignIn({
      consentId: 'c_fixture_consent',
      userId: MEMBER.toHexString(),
      userAgent: null,
    });
    return service.forgetReferralView({ consentId: 'c_fixture_consent' });
  }

  it('writes the step, the trail, the conversion and the forget through the injected port, never the visit model', async () => {
    const calls: unknown[][] = [];
    const module = await buildWrites(true, calls);
    try {
      await expect(drive(module.get(UserService))).resolves.toEqual({
        deleted: 2,
      });
      expect(
        calls.filter(([name]) => !String(name).startsWith('funnel.')),
      ).toEqual([
        ['port.findVisitsConvertedBy', MEMBER],
        [
          'port.addConvertedVisitStep',
          MEMBER,
          'phone_verified',
          expect.any(Date),
        ],
        [
          'port.appendConsentedConvertedTrail',
          MEMBER,
          { at: expect.any(Date), step: 'phone_verified' },
          TRAIL_CAP,
        ],
        [
          'port.countFunnelStep',
          {
            consent_granted: true,
            day: expect.any(String),
            device: 'ios',
            step: 'phone_verified',
          },
        ],
        [
          'port.convertAnonymousVisitsOfView',
          {
            at: expect.any(Date),
            joinedAt: JOINED,
            memberId: MEMBER,
            viewId: VIEW_ID,
          },
        ],
        [
          'port.countFunnelStep',
          {
            consent_granted: false,
            day: expect.any(String),
            device: 'unknown',
            step: 'signup_completed',
          },
        ],
        ['port.deleteAnonymousVisitsOfView', VIEW_ID],
      ]);
      // The injected port also writes the signup tally.
      expect(
        calls.filter(([name]) => name === 'funnel.updateOne'),
      ).toHaveLength(0);
    } finally {
      await module.close();
    }
  });

  it('falls back to the MongoDB adapter over the visit model, with the same filters', async () => {
    const calls: unknown[][] = [];
    const module = await buildWrites(false, calls);
    try {
      await expect(drive(module.get(UserService))).resolves.toEqual({
        deleted: 2,
      });
      expect(
        calls
          .filter(([name]) => String(name).startsWith('visits.'))
          .map(([name, filter]) => [name, filter]),
      ).toEqual([
        ['visits.find', { converted_user_id: MEMBER }],
        ['visits.updateMany', { converted_user_id: MEMBER }],
        [
          'visits.updateMany',
          { consent_granted: true, converted_user_id: MEMBER },
        ],
        [
          'visits.updateMany',
          {
            converted_user_id: { $exists: false },
            first_seen_at: { $lte: JOINED },
            view_id: VIEW_ID,
          },
        ],
        [
          'visits.deleteMany',
          { converted_user_id: { $exists: false }, view_id: VIEW_ID },
        ],
      ]);
    } finally {
      await module.close();
    }
  });
});

describe('referral code allocation wiring (#6467 Part 8)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** A user model whose write must never be reached from the helper. */
  function untouchedUserModel() {
    return {
      updateOne: jest.fn(async () => {
        throw new Error('Unexpected User.updateOne');
      }),
    };
  }

  it('allocates through the adapter over the model it is handed, never the model directly', async () => {
    const userModel = untouchedUserModel();
    const set = jest
      .spyOn(MongoReferralAdapter.prototype, 'setReferralCodeIfUnset')
      .mockResolvedValueOnce('duplicate')
      .mockResolvedValueOnce('set');

    const code = await ensureUserReferralCode(userModel as never, MEMBER);

    expect(set).toHaveBeenCalledTimes(2);
    expect(set.mock.calls[0][0]).toBe(MEMBER);
    expect(set.mock.calls[0][1]).not.toBe(code);
    expect(set.mock.calls[1]).toStrictEqual([MEMBER, code]);
    expect(code).not.toBe('');
    expect(userModel.updateOne).not.toHaveBeenCalled();
  });

  it("answers empty when the port answers 'unchanged', and when it rejects", async () => {
    const userModel = untouchedUserModel();
    const set = jest
      .spyOn(MongoReferralAdapter.prototype, 'setReferralCodeIfUnset')
      .mockResolvedValueOnce('unchanged')
      .mockRejectedValueOnce(new Error('store down'));

    await expect(
      ensureUserReferralCode(userModel as never, MEMBER),
    ).resolves.toBe('');
    await expect(
      ensureUserReferralCode(userModel as never, MEMBER),
    ).resolves.toBe('');

    expect(set).toHaveBeenCalledTimes(2);
    expect(userModel.updateOne).not.toHaveBeenCalled();
  });

  it("declares the User model as the adapter's third, optional model", () => {
    expect(
      Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, MongoReferralAdapter),
    ).toEqual(
      expect.arrayContaining([{ index: 2, param: getModelToken(User.name) }]),
    );
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, MongoReferralAdapter),
    ).toEqual(expect.arrayContaining([2]));
  });
});
