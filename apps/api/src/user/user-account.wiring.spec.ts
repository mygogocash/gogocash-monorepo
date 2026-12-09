import { SELF_DECLARED_DEPS_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { QuestOutboxPort } from 'src/quest-task-engine/quest-outbox.port';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { ReferralProgramme } from 'src/point/schemas/referral-programme.schema';
import { StoredMediaService } from 'src/media/stored-media.service';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';

import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import { RETIRED_PASSWORD_UIDS_INDEX } from './retired-password-uids-index.migration';
import { ReferralShare } from './schemas/referral-share.schema';
import { ReferralVisit } from './schemas/referral-visit.schema';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { User } from './schemas/user.schema';
import { REFERRAL_PORT_PROVIDER } from './referral.mongo.adapter';
import {
  MongoUserAccountAdapter,
  USER_ACCOUNT_PORT_PROVIDER,
} from './user-account.mongo.adapter';
import { UserAccountPort } from './user-account.port';
import { USER_SERVICE_AUX_PORT_PROVIDER } from './user-service-aux.mongo.adapter';
import { UserService } from './user.service';
import { SpendDataErasureService } from './spend-data-erasure.service';
import { MERGED_LIST_PROJECTION } from './merged-account';
import { FakeUserErasure } from './user-erasure.fake';
import { UserErasurePort } from './user-erasure.port';

jest.mock('src/analytics/actor-key', () => ({
  actorKeyForUserId: () => 'fixture-actor-key',
}));
jest.mock('src/auth/firebase-admin.provider', () => ({
  ...jest.requireActual('src/auth/firebase-admin.provider'),
  hasFirebasePrivilegedCredential: () => true,
  getAdminAuth: () => {
    throw new Error('Unexpected Firebase call in erasure wiring');
  },
}));

/**
 * #6399 Part 7a, fix round 1 (M3): each of the 17 member identity methods
 * calls the account port it is given, and nothing else. The service is built
 * by Nest, as production builds it, with a recording port and a User model
 * that throws on any call: a method that calls the model again, or a port
 * call made unreachable, fails its case here, in PR CI.
 *
 * The cases also pin the arguments each method hands the port. They are the
 * filters, updates and options main's model calls sent, which PR A's
 * recording (`user-p7.recorded.mongo.spec.ts`) holds at the command level.
 */
const MEMBER = new Types.ObjectId('639907a00000000000000001');
const MEMBER_HEX = MEMBER.toHexString();
const NOW = new Date('2026-11-28T03:00:00.000Z');
const RETIRED_FLAG = 'RETIRED_PASSWORD_UIDS_INDEX_READY';
const QUEST_V2_FLAG = 'QUEST_TASK_V2_ENABLED';

/** Keys Nest or Jest may read on a provider value; none is a model call. */
const NOT_A_MODEL_CALL = new Set([
  'then',
  'constructor',
  'onModuleInit',
  'onApplicationBootstrap',
  'onModuleDestroy',
  'beforeApplicationShutdown',
  'onApplicationShutdown',
  'asymmetricMatch',
  'nodeType',
  'toJSON',
]);

/** A User model whose every method throws and records its name. */
function throwingUserModel() {
  const touched: string[] = [];
  const model = new Proxy(
    {},
    {
      get(_target, key) {
        if (typeof key === 'symbol' || NOT_A_MODEL_CALL.has(key)) {
          return undefined;
        }
        touched.push(key);
        return () => {
          throw new Error(
            `User.${key} was called; a moved method must use the account port`,
          );
        };
      },
    },
  );
  return { model, touched };
}

type PortAnswers = Partial<Record<keyof UserAccountPort, unknown[]>>;

/** A port that records each call and answers from `answers`, in order. */
function recordingPort(answers: PortAnswers) {
  const calls: unknown[][] = [];
  const answer = (method: keyof PortAnswers) => {
    const queue = [...(answers[method] ?? [])];
    return jest.fn((...args: unknown[]) => {
      calls.push([method, ...args]);
      const result = queue.shift() ?? null;
      return result instanceof Error
        ? Promise.reject(result)
        : Promise.resolve(result);
    });
  };
  const port = {
    findMany: answer('findMany'),
    findManyLean: answer('findManyLean'),
    findByIdLean: answer('findByIdLean'),
    updateOne: answer('updateOne'),
    updateMany: answer('updateMany'),
    findOne: answer('findOne'),
    findById: answer('findById'),
    findByIdSelect: answer('findByIdSelect'),
    findByIdProject: answer('findByIdProject'),
    findOneSelect: answer('findOneSelect'),
    findPage: answer('findPage'),
    countAll: answer('countAll'),
    findFirst: answer('findFirst'),
    count: answer('count'),
    exists: answer('exists'),
    modifyById: answer('modifyById'),
    modifyOne: answer('modifyOne'),
    clearMemberAddressUndeliverable: answer('clearMemberAddressUndeliverable'),
  };
  return { port, calls };
}

async function built(answers: PortAnswers = {}) {
  const { model, touched } = throwingUserModel();
  const { port, calls } = recordingPort(answers);
  const media = {
    tag: 'stored-media',
    replace: jest.fn(() => Promise.resolve('local-media:new-avatar.jpg')),
    isStoredInFolder: jest.fn((_avatar: unknown) => false),
    deleteStoredInFolderStrict: jest.fn(async () => true),
    getReadableStream: jest.fn(() => Promise.resolve('avatar-stream')),
  };
  const leanQuery = (result: unknown) => ({
    select: () => ({ lean: () => ({ exec: async () => result }) }),
  });
  const moduleRef = await Test.createTestingModule({
    providers: [
      UserService,
      { provide: getModelToken(User.name), useValue: model },
      {
        provide: getModelToken(UserMyCashback.name),
        useValue: { tag: 'user-my-cashback' },
      },
      {
        provide: getModelToken(QuestTaskActivity.name),
        useValue: { tag: 'quest-task-activity' },
      },
      {
        provide: getModelToken(WithdrawMethod.name),
        useValue: { tag: 'withdraw-method' },
      },
      { provide: StoredMediaService, useValue: media },
      {
        provide: GoGoPassAccountLifecycleService,
        useValue: { prepareAnonymization: async () => undefined },
      },
      {
        provide: getModelToken(ReferralVisit.name),
        useValue: {
          find: () => leanQuery([]),
          deleteMany: async () => ({ deletedCount: 0 }),
        },
      },
      {
        provide: getModelToken(ReferralShare.name),
        useValue: { create: async () => undefined },
      },
      {
        provide: getModelToken(ReferralProgramme.name),
        useValue: { findOne: () => leanQuery(null) },
      },
      { provide: QuestOutboxPort, useValue: { tag: 'quest-outbox' } },
      { provide: UserAccountPort, useValue: port },
      { provide: UserErasurePort, useValue: new FakeUserErasure([], []) },
      {
        provide: SpendDataErasureService,
        useValue: { purgeForUser: async () => undefined },
      },
      REFERRAL_PORT_PROVIDER,
      USER_SERVICE_AUX_PORT_PROVIDER,
    ],
  }).compile();
  return { service: moduleRef.get(UserService), port, calls, touched, media };
}

const LOGIN_CLAUSES = [
  { id_firebase: { $eq: 'uid-1', $type: 'string' } },
  { id_google: { $eq: 'uid-1', $type: 'string' } },
  { id_facebook: { $eq: 'uid-1', $type: 'string' } },
  { id_password: { $eq: 'uid-1', $type: 'string' } },
];
const RETIRED_CLAUSE = {
  retired_password_uids: { $eq: 'uid-1', $type: 'string' },
};
const MARK_UNSET = {
  email_undeliverable_at: '',
  email_undeliverable_reason: '',
  email_undeliverable_fingerprint: '',
};

type Case = {
  name: string;
  answers?: PortAnswers;
  call: (service: UserService) => Promise<unknown>;
  calls: unknown[][];
};

const CASES: Case[] = [
  {
    name: 'createFromFirebase',
    call: (service) =>
      service.createFromFirebase({
        id_firebase: 'fb-new',
        country: 'VN',
      } as never),
    calls: [
      [
        'modifyOne',
        { id_firebase: 'fb-new' },
        { id_firebase: 'fb-new', country: 'VN' },
        { upsert: true, returnDocument: 'after' },
      ],
    ],
  },
  {
    name: 'findOne',
    call: (service) => service.findOne({ id_firebase: 'fb-member' }),
    calls: [['findOne', { id_firebase: 'fb-member' }]],
  },
  {
    name: 'countBy',
    call: (service) => service.countBy({ email: 'member@example.test' }),
    calls: [['count', { email: 'member@example.test' }, 2]],
  },
  {
    name: 'claimVerifiedEmail',
    call: (service) =>
      service.claimVerifiedEmail(MEMBER, ' Member@Example.TEST ', 'pw-1', NOW),
    calls: [
      [
        'modifyById',
        MEMBER,
        {
          $set: {
            email: 'member@example.test',
            email_verified: true,
            email_linked_at: NOW,
            id_password: 'pw-1',
            email_undeliverable_cleared_at: NOW,
          },
          $unset: MARK_UNSET,
        },
        { returnDocument: 'after', runValidators: true },
      ],
    ],
  },
  {
    name: 'replaceVerifiedEmail',
    call: (service) =>
      service.replaceVerifiedEmail(
        MEMBER,
        'old@example.test',
        'New@Example.test',
        'pw-2',
        { remove: ['pw-old-a'], retire: ['pw-old-a', 'pw-old-b'] },
        NOW,
      ),
    calls: [
      [
        'modifyOne',
        { _id: MEMBER, email: 'old@example.test', email_verified: true },
        {
          $set: {
            email: 'new@example.test',
            email_verified: true,
            id_password: 'pw-2',
            sessions_revoked_at: NOW,
            email_undeliverable_cleared_at: NOW,
          },
          $unset: MARK_UNSET,
          $inc: { session_version: 1 },
          $addToSet: {
            firebase_uids_pending_delete: { $each: ['pw-old-a'] },
            retired_password_uids: { $each: ['pw-old-a', 'pw-old-b'] },
          },
        },
        { returnDocument: 'after', runValidators: true },
      ],
    ],
  },
  {
    name: 'claimVerifiedPhone',
    call: (service) =>
      service.claimVerifiedPhone(MEMBER, '+66810000001', 'phone-login-1'),
    calls: [
      [
        'modifyById',
        MEMBER,
        {
          $set: { mobile: '+66810000001', verified_phone_e164: '+66810000001' },
          $addToSet: { firebase_phone_uids: 'phone-login-1' },
        },
        { returnDocument: 'after', runValidators: true },
      ],
    ],
  },
  {
    name: 'firebaseLoginHeldByAnotherAccount',
    answers: { exists: [false, false] },
    call: (service) =>
      service.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-1'),
    calls: [
      ['exists', { _id: { $ne: MEMBER }, $or: LOGIN_CLAUSES }],
      [
        'exists',
        { _id: { $ne: MEMBER }, ...RETIRED_CLAUSE },
        RETIRED_PASSWORD_UIDS_INDEX.name,
      ],
    ],
  },
  {
    name: 'firebaseLoginHeldByAnyAccount',
    answers: { exists: [false, false] },
    call: (service) => service.firebaseLoginHeldByAnyAccount('uid-1'),
    calls: [
      ['exists', { $or: LOGIN_CLAUSES }],
      ['exists', RETIRED_CLAUSE, RETIRED_PASSWORD_UIDS_INDEX.name],
    ],
  },
  {
    name: 'claimSocialIdentity',
    call: (service) =>
      service.claimSocialIdentity(MEMBER, 'id_google', 'google-1'),
    calls: [
      [
        'modifyById',
        MEMBER,
        { $set: { id_google: 'google-1' } },
        { returnDocument: 'after', runValidators: true },
      ],
    ],
  },
  {
    name: 'releaseSocialIdentity',
    call: (service) => service.releaseSocialIdentity(MEMBER, 'id_facebook'),
    calls: [
      [
        'modifyById',
        MEMBER,
        { $unset: { id_facebook: '' } },
        { returnDocument: 'after' },
      ],
    ],
  },
  {
    name: 'incrementSessionVersion',
    call: (service) => service.incrementSessionVersion(MEMBER, NOW),
    calls: [
      [
        'modifyById',
        MEMBER,
        { $inc: { session_version: 1 }, $set: { sessions_revoked_at: NOW } },
        { returnDocument: 'after', lean: true },
      ],
    ],
  },
  {
    name: 'update',
    call: (service) =>
      service.update(MEMBER, {
        username: 'Synthetic Member',
        country: 'VN',
        email: '',
      } as never),
    calls: [
      [
        'modifyById',
        MEMBER,
        {
          username: 'Synthetic Member',
          country: 'VN',
          $unset: { email: '' },
        },
        { returnDocument: 'after' },
      ],
    ],
  },
  {
    name: 'updateProfile',
    call: (service) =>
      service.updateProfile(MEMBER, {
        username: 'Synthetic Member',
        country: 'VN',
        email_verified: true,
      } as never),
    calls: [
      [
        'modifyById',
        MEMBER,
        { username: 'Synthetic Member', country: 'VN' },
        { returnDocument: 'after' },
      ],
    ],
  },
  {
    name: 'uploadProfileAvatar',
    answers: {
      findById: [{ _id: MEMBER, avatar_url: 'local-media:old.jpg' }],
      modifyById: [{ _id: MEMBER }],
    },
    call: (service) =>
      service.uploadProfileAvatar(MEMBER, { originalname: 'a.jpg' } as never),
    calls: [
      ['findById', MEMBER],
      [
        'modifyById',
        MEMBER,
        { avatar_url: 'local-media:new-avatar.jpg' },
        { returnDocument: 'after' },
      ],
    ],
  },
  {
    name: 'streamProfileAvatar',
    answers: { findById: [{ _id: MEMBER, avatar_url: 'local-media:a.jpg' }] },
    call: (service) => service.streamProfileAvatar(MEMBER, 'local-media:a.jpg'),
    calls: [['findById', MEMBER]],
  },
  {
    name: 'updateLocale',
    answers: { modifyOne: [{ _id: MEMBER, locale: 'th' }] },
    call: (service) => service.updateLocale(MEMBER_HEX, 'th-TH'),
    calls: [
      [
        'modifyOne',
        { _id: MEMBER },
        { $set: { locale: 'th' } },
        { returnDocument: 'after', lean: true },
      ],
    ],
  },
  {
    name: 'updateCountry',
    call: (service) =>
      service.updateCountry({ country: 'VN' } as never, MEMBER_HEX),
    calls: [
      [
        'modifyOne',
        { _id: MEMBER },
        { country: 'VN' },
        { returnDocument: 'after' },
      ],
    ],
  },
];

const SCHEDULED_FOR = new Date('2026-12-28T03:00:00.000Z');
const ROUTE_ERROR = new Error('route store failed');
const ROUTE_LIST_FILTER = {
  $or: ['username', 'email', 'address', 'mobile'].map((field) => ({
    [field]: { $regex: 'member-needle', $options: 'i' },
  })),
  market: { $in: ['TH', null] },
};
const ROUTE_CASES: Array<Case & { onFailure?: unknown }> = [
  {
    name: 'recordReferralShare',
    call: (service) =>
      service.recordReferralShare({ userId: MEMBER_HEX, channel: 'copy' }),
    calls: [['findByIdProject', MEMBER_HEX, { referral_code: 1 }]],
  },
  {
    name: 'nameMyInviter',
    call: (service) => service.nameMyInviter({ userId: MEMBER_HEX, code: '' }),
    calls: [['findByIdSelect', MEMBER, 'referred_by createdAt']],
  },
  {
    name: 'ownReferralBonusEligible',
    call: (service) => service.ownReferralBonusEligible(MEMBER_HEX),
    calls: [['findByIdSelect', MEMBER, 'referral_bonus_eligible']],
    onFailure: false,
  },
  {
    name: 'routeEvidenceFor',
    call: (service) => service['routeEvidenceFor'](MEMBER, 'inviter-fixture'),
    calls: [
      ['findByIdSelect', 'inviter-fixture', 'referral_code'],
      ['findByIdSelect', MEMBER, 'createdAt'],
    ],
    onFailure: 'inviter_reported',
  },
  {
    name: 'findMemberByDetail by email',
    call: (service) =>
      service['findMemberByDetail']({
        by: 'email',
        candidates: ['Member@example.test', 'member@example.test'],
      }),
    calls: [
      [
        'findOneSelect',
        { email: { $in: ['Member@example.test', 'member@example.test'] } },
        '_id referred_by',
      ],
    ],
    onFailure: null,
  },
  {
    name: 'findMemberByDetail by verified phone',
    call: (service) =>
      service['findMemberByDetail']({ by: 'phone', e164: '+66810000001' }),
    calls: [
      [
        'findOneSelect',
        { verified_phone_e164: '+66810000001' },
        '_id referred_by',
      ],
    ],
    onFailure: null,
  },
  {
    name: 'findMemberByDetail by id',
    call: (service) =>
      service['findMemberByDetail']({ by: 'user_id', userId: MEMBER_HEX }),
    calls: [['findOneSelect', { _id: MEMBER }, '_id referred_by']],
    onFailure: null,
  },
  {
    name: 'findMemberByInvite by id',
    call: (service) => service['findMemberByInvite'](MEMBER_HEX),
    calls: [['findByIdSelect', MEMBER_HEX, '_id']],
    onFailure: null,
  },
  {
    name: 'findMemberByInvite by code',
    call: (service) => service['findMemberByInvite']('REFMEMBER'),
    calls: [['findOneSelect', { referral_code: 'REFMEMBER' }, '_id']],
    onFailure: null,
  },
  {
    name: 'findAll',
    answers: { findPage: [[]], countAll: [0] },
    call: (service) => service.findAll(3, 2, 'member-needle', 'TH'),
    calls: [
      [
        'findPage',
        ROUTE_LIST_FILTER,
        { _id: 1, username: 1, email: 1, address: 1, market: 1 },
        4,
        2,
      ],
      ['countAll', ROUTE_LIST_FILTER],
    ],
  },
  {
    name: 'requestAccountDeletion and read the existing schedule',
    answers: { findFirst: [[{ deletion_scheduled_for: SCHEDULED_FOR }]] },
    call: (service) => service.requestAccountDeletion(MEMBER_HEX, NOW),
    calls: [
      [
        'modifyOne',
        { _id: MEMBER, deletion_requested_at: null },
        { deletion_requested_at: NOW, deletion_scheduled_for: SCHEDULED_FOR },
        { returnDocument: 'after' },
      ],
      ['findFirst', { _id: MEMBER }],
    ],
  },
  {
    name: 'cancelAccountDeletion',
    call: (service) => service.cancelAccountDeletion(MEMBER_HEX),
    calls: [
      [
        'modifyOne',
        { _id: MEMBER, anonymized_at: null },
        { deletion_requested_at: null, deletion_scheduled_for: null },
        { returnDocument: 'after' },
      ],
    ],
  },
  {
    name: 'getBalanceMyCashback',
    answers: { findOne: [{ _id: MEMBER, market: 'TH' }] },
    call: (service) => service.getBalanceMyCashback(MEMBER_HEX),
    calls: [['findOne', { _id: MEMBER }]],
  },
];

describe('UserService account routes call the account port (#6399 Part 7b-1)', () => {
  it.each(ROUTE_CASES)(
    '$name sends its calls through the port',
    async (entry) => {
      const { service, calls, touched } = await built(entry.answers);
      await entry.call(service);
      expect(calls).toStrictEqual(entry.calls);
      expect(touched).toStrictEqual([]);
    },
  );

  it.each(ROUTE_CASES)(
    '$name keeps each store error at the caller boundary',
    async (entry) => {
      // Fail each call in turn, including the second read of a Promise.all.
      for (const [index, [method]] of entry.calls.entries()) {
        const key = method as keyof UserAccountPort;
        const answers = entry.answers ?? {};
        const queue = [...(answers[key] ?? [])];
        const callIndex = entry.calls
          .slice(0, index)
          .filter(([name]) => name === method).length;
        queue[callIndex] = ROUTE_ERROR;
        const { service } = await built({ ...answers, [key]: queue });
        if ('onFailure' in entry) {
          await expect(entry.call(service)).resolves.toBe(entry.onFailure);
        } else {
          await expect(entry.call(service)).rejects.toBe(ROUTE_ERROR);
        }
      }
    },
  );
});

describe('UserService member identity methods call the account port only (#6399 Part 7a, M3)', () => {
  const saved: Record<string, string | undefined> = {};

  beforeAll(() => {
    for (const name of [RETIRED_FLAG, QUEST_V2_FLAG])
      saved[name] = process.env[name];
    process.env[RETIRED_FLAG] = 'true';
    delete process.env[QUEST_V2_FLAG];
  });

  afterAll(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('covers each of the 17 moved methods once', () => {
    expect(new Set(CASES.map((entry) => entry.name)).size).toBe(17);
  });

  it.each(CASES.map((entry) => [entry.name, entry] as const))(
    '%s hands the port its call and never touches the User model',
    async (_name, entry) => {
      const { service, calls, touched } = await built(entry.answers);
      await entry.call(service);
      expect(calls).toEqual(entry.calls);
      expect(touched).toEqual([]);
    },
  );

  /**
   * Fix round 1, L1: the moved methods answer plain rows, and their types say
   * so. tsc (the typecheck and the pre-push gate) fails this file if
   * `findOne` answers a Mongoose query or document type again, because each
   * `@ts-expect-error` below then has no error to expect.
   */
  it('a moved read answers a plain row to the compiler as well', () => {
    const typeOnly = async (service: UserService) => {
      const row = await service.findOne({ id_firebase: 'fb-member' });
      // @ts-expect-error a plain row has no document method
      await row?.save();
      // @ts-expect-error findOne answers a Promise, not a Query
      await service.findOne({ id_firebase: 'fb-member' }).lean();
    };
    expect(typeof typeOnly).toBe('function');
  });

  it('the adapter injects the User model by its own token', () => {
    const declared = (
      (Reflect.getMetadata(
        SELF_DECLARED_DEPS_METADATA,
        MongoUserAccountAdapter,
      ) ?? []) as Array<{ index: number; param: unknown }>
    ).map((entry) => [entry.index, entry.param]);
    expect(declared).toEqual([[0, getModelToken(User.name)]]);
  });

  /**
   * Five founder-locked specs build the service through Nest without the
   * port, and `user-referral-join-points.spec.ts` claims a phone with only a
   * User model double. Such a build, and a positional one, hold the MongoDB
   * adapter over the User model they were given: the same commands, through
   * the port's own class.
   */
  it('a build without the port holds the MongoDB adapter over the given User model', async () => {
    const users = { tag: 'users' };
    const moduleRef = await Test.createTestingModule({
      providers: [
        UserService,
        { provide: getModelToken(User.name), useValue: users },
        { provide: getModelToken(UserMyCashback.name), useValue: {} },
        { provide: getModelToken(QuestTaskActivity.name), useValue: {} },
        { provide: getModelToken(WithdrawMethod.name), useValue: {} },
        { provide: StoredMediaService, useValue: {} },
        { provide: GoGoPassAccountLifecycleService, useValue: {} },
        USER_ACCOUNT_PORT_PROVIDER,
      ],
    }).compile();
    const viaNest = (
      moduleRef.get(UserService) as unknown as {
        userAccountPort: unknown;
      }
    ).userAccountPort;
    expect(viaNest).toBeInstanceOf(MongoUserAccountAdapter);
    expect((viaNest as { users: unknown }).users).toBe(users);

    const positional = (
      new UserService(
        users as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      ) as unknown as { userAccountPort: unknown }
    ).userAccountPort;
    expect(positional).toBeInstanceOf(MongoUserAccountAdapter);
    expect((positional as { users: unknown }).users).toBe(users);
  });

  it('a Nest build with the port holds that port, not an adapter of its own', async () => {
    const { service, port } = await built();
    const held = (service as unknown as { userAccountPort: unknown })
      .userAccountPort;
    expect(held).toBe(port);
  });
});

describe('UserService erasure uses the account port', () => {
  it('routes all 14 User sites through the injected account port', async () => {
    const child = new Types.ObjectId();
    const follower = new Types.ObjectId();
    const otherKept = new Types.ObjectId();
    const previous = new Types.ObjectId();
    const avatar = 'fixture-avatar.png';
    const phone = '+66000000011';
    const { service, calls, touched, media } = await built({
      findMany: [
        [{ _id: previous, firebase_uid_pending_delete: 'uid-1' }],
        [
          { _id: MEMBER, avatar_url: avatar, verified_phone_e164: phone },
          { _id: follower },
        ],
        [{ _id: child }],
      ],
      findManyLean: [
        [
          { _id: MEMBER, merged_account_ids: [child] },
          {
            _id: follower,
            merged_into_user_id: otherKept,
            deletion_follows_user_id: otherKept,
          },
        ],
        [{ _id: child, merged_into_user_id: MEMBER }],
      ],
      findByIdLean: [{ deletion_scheduled_for: NOW }, null],
      exists: [true, true, true],
    });
    media.isStoredInFolder.mockImplementation((url) => url === avatar);
    const callbacks: string[] = [];
    service.setAccountClosurePayoutSweep(async () => {
      callbacks.push(
        ...calls.map(([method]) => String(method)),
        'payout sweep',
      );
    });

    await expect(service.purgeDueAccountDeletions(NOW)).resolves.toBe(2);
    expect(touched).toEqual([]);
    expect(callbacks).toEqual(['payout sweep']);
    const pending = { deletion_scheduled_for: 1, anonymized_at: 1 };
    expect(calls).toEqual([
      [
        'findMany',
        {
          $or: [
            { 'firebase_uids_pending_delete.0': { $exists: true } },
            { firebase_uid_pending_delete: { $type: 'string' } },
            { 'firebase_phones_pending_lookup.0': { $exists: true } },
          ],
        },
        {
          firebase_uids_pending_delete: 1,
          firebase_uid_pending_delete: 1,
          firebase_phones_pending_lookup: 1,
          id_firebase: 1,
          id_google: 1,
          id_facebook: 1,
          id_password: 1,
        },
      ],
      [
        'exists',
        { _id: { $ne: previous }, anonymized_at: null, $or: LOGIN_CLAUSES },
      ],
      [
        'updateOne',
        { _id: previous },
        {
          $unset: {
            firebase_uid_pending_delete: '',
            firebase_uids_pending_delete: '',
          },
        },
      ],
      [
        'findMany',
        {
          deletion_scheduled_for: { $lte: NOW, $ne: null },
          anonymized_at: null,
        },
      ],
      [
        'findManyLean',
        { _id: { $in: [MEMBER, follower] } },
        {
          _id: 1,
          merged_into_user_id: 1,
          merged_account_ids: 1,
          deletion_follows_user_id: 1,
        },
      ],
      ['findManyLean', { _id: { $in: [child] } }, MERGED_LIST_PROJECTION],
      [
        'updateOne',
        { _id: child, anonymized_at: null, deletion_requested_at: null },
        {
          $set: {
            deletion_requested_at: NOW,
            deletion_scheduled_for: NOW,
            deletion_follows_user_id: MEMBER,
          },
        },
      ],
      ['findMany', { _id: { $in: [child] }, anonymized_at: null }],
      ['findByIdLean', MEMBER, pending],
      ['findByIdLean', otherKept, pending],
      [
        'updateMany',
        {
          _id: { $in: [follower] },
          anonymized_at: null,
          deletion_follows_user_id: otherKept,
        },
        {
          $set: { deletion_requested_at: null, deletion_scheduled_for: null },
          $unset: { deletion_follows_user_id: '' },
        },
      ],
      [
        'exists',
        {
          _id: { $ne: MEMBER },
          anonymized_at: null,
          $or: [
            { verified_phone_e164: phone },
            { mobile: { $in: [phone, '0000000011'] } },
          ],
        },
      ],
      ['exists', { _id: { $ne: MEMBER }, avatar_url: avatar }],
      [
        'updateOne',
        { _id: MEMBER },
        expect.objectContaining({
          $set: expect.objectContaining({ anonymized_at: NOW }),
        }),
        { strict: false },
      ],
      [
        'updateOne',
        { _id: child },
        expect.objectContaining({
          $set: expect.objectContaining({ anonymized_at: NOW }),
        }),
        { strict: false },
      ],
    ]);
  });
});
