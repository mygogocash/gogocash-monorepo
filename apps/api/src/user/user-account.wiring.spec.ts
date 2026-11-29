import { SELF_DECLARED_DEPS_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { QuestOutboxPort } from 'src/quest-task-engine/quest-outbox.port';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { StoredMediaService } from 'src/media/stored-media.service';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';

import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import { RETIRED_PASSWORD_UIDS_INDEX } from './retired-password-uids-index.migration';
import { ReferralVisit } from './schemas/referral-visit.schema';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { User } from './schemas/user.schema';
import { MongoUserAccountAdapter } from './user-account.mongo.adapter';
import { UserAccountPort } from './user-account.port';
import { UserService } from './user.service';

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

type PortAnswers = Partial<
  Record<
    'findOne' | 'findById' | 'count' | 'exists' | 'modifyById' | 'modifyOne',
    unknown[]
  >
>;

/** A port that records each call and answers from `answers`, in order. */
function recordingPort(answers: PortAnswers) {
  const calls: unknown[][] = [];
  const answer = (method: keyof PortAnswers) =>
    jest.fn((...args: unknown[]) => {
      calls.push([method, ...args]);
      const queue = answers[method] ?? [];
      return Promise.resolve(queue.length > 0 ? queue.shift() : null);
    });
  const port = {
    findOne: answer('findOne'),
    findById: answer('findById'),
    count: answer('count'),
    exists: answer('exists'),
    modifyById: answer('modifyById'),
    modifyOne: answer('modifyOne'),
  };
  return { port, calls };
}

async function built(answers: PortAnswers = {}) {
  const { model, touched } = throwingUserModel();
  const { port, calls } = recordingPort(answers);
  const media = {
    tag: 'stored-media',
    replace: jest.fn(() => Promise.resolve('local-media:new-avatar.jpg')),
    isStoredInFolder: jest.fn(() => false),
    getReadableStream: jest.fn(() => Promise.resolve('avatar-stream')),
  };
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
        useValue: { tag: 'gogopass-lifecycle' },
      },
      {
        provide: getModelToken(ReferralVisit.name),
        useValue: { tag: 'referral-visit' },
      },
      { provide: QuestOutboxPort, useValue: { tag: 'quest-outbox' } },
      { provide: UserAccountPort, useValue: port },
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
