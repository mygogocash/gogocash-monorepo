import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  actorKeyForUserId,
  __resetAnalyticsActorSecretCacheForTests,
} from 'src/analytics/actor-key';
import { PosthogPersonDeletionService } from 'src/analytics/posthog-person-deletion.service';
import { DailyCheckinMemberDataService } from 'src/daily-checkin/daily-checkin-member-data.service';
import { StoredMediaService } from 'src/media/stored-media.service';
import { MemberSignInService } from 'src/member-sign-in/member-sign-in.service';
import { CampaignInboxMemberDataService } from 'src/notification-campaign/campaign-inbox-member-data.service';
import {
  NotificationDelivery,
  NotificationDeliverySchema,
} from 'src/notification/schemas/notification-delivery.schema';
import {
  NotificationPreference,
  NotificationPreferenceSchema,
} from 'src/notification/schemas/notification-preference.schema';
import {
  PushDevice,
  PushDeviceSchema,
} from 'src/notification/schemas/push-device.schema';
import {
  PushOutbox,
  PushOutboxSchema,
} from 'src/notification/schemas/push-outbox.schema';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { PdpaConsentService } from 'src/pdpa/pdpa-consent.service';
import { PdpaExportRetentionService } from 'src/pdpa/pdpa-export-retention.service';
import {
  DataExportClaim,
  DataExportClaimSchema,
} from 'src/pdpa/schemas/data-export-claim.schema';
import { PlayIntegrityMemberDataService } from 'src/play-integrity/play-integrity-member-data.service';
import {
  QuestTaskActivity,
  QuestTaskActivitySchema,
} from 'src/point/schemas/quest-task-activity.schema';
import { ProductAccessService } from 'src/product-access/product-access.service';
import { SavedItemsMemberDataService } from 'src/saved/saved-items-member-data.service';
import { SupportInboxService } from 'src/support-inbox/support-inbox.service';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';
import { TrackingTapMemberDataService } from 'src/tracking-tap/tracking-tap-member-data.service';
import {
  WithdrawMethod,
  WithdrawMethodSchema,
} from 'src/withdraw/schemas/withdrawMethod.schema';

import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import {
  ReferralVisit,
  ReferralVisitSchema,
} from './schemas/referral-visit.schema';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { User, UserSchema } from './schemas/user.schema';
import { SpendDataErasureService } from './spend-data-erasure.service';
import { USER_ACCOUNT_PORT_PROVIDER } from './user-account.mongo.adapter';
import { USER_ERASURE_PORT_PROVIDER } from './user-erasure.mongo.adapter';
import { UserIdentityService } from './user-identity.service';
import { UserService } from './user.service';

type Fields = Record<string, unknown>;
type Reference = ReturnType<typeof fixtureId>;
type Call = { method: string; args: unknown[] };
type LoginReply = { phoneNumber?: string; uid?: string } | { code: string };

const mongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = mongoUri ? describe : describe.skip;
const recordings = path.join(
  __dirname,
  '../test-support/recorded/user-p7b-erasure',
);
const base = new Date('2099-01-15T17:30:00.000Z');
const old = new Date('2099-01-01T00:00:00.000Z');
const future = new Date('2099-04-15T00:00:00.000Z');
const avatar = 'https://media.example.test/profile-avatars/member.png';
const otherAvatar = 'https://media.example.test/profile-avatars/other.png';
const phone = '+66000000011';
const national = '0000000011';
const otherPhone = '+12025550117';
const gone = { code: 'auth/user-not-found' };
const unavailable = { code: 'auth/fixture-unavailable' };

function fixtureId(row: number) {
  return new Types.ObjectId(`63997b${row.toString(16).padStart(18, '0')}`);
}

const member = fixtureId(20);
const lower = fixtureId(10);
const higher = fixtureId(30);
const kept = member;
const child = lower;
const third = fixtureId(40);

const schemas = [
  ['users', User, UserSchema],
  ['quest_task_activities', QuestTaskActivity, QuestTaskActivitySchema],
  ['withdrawmethods', WithdrawMethod, WithdrawMethodSchema],
  ['data-export-claim', DataExportClaim, DataExportClaimSchema],
  ['referralvisits', ReferralVisit, ReferralVisitSchema],
  ['notificationdeliveries', NotificationDelivery, NotificationDeliverySchema],
  ['pushdevices', PushDevice, PushDeviceSchema],
  [
    'notificationpreferences',
    NotificationPreference,
    NotificationPreferenceSchema,
  ],
  ['push_outbox', PushOutbox, PushOutboxSchema],
] as const;
const collections = schemas.map(([name]) => name);
const lateCollections = [
  'notificationdeliveries',
  'pushdevices',
  'notificationpreferences',
  'push_outbox',
] as const;
type PurgeCollection = Exclude<(typeof collections)[number], 'users'>;

const mockCalls: Call[] = [];
function record(method: string, ...args: unknown[]) {
  mockCalls.push({ method, args: args.map(recordValue) });
}

function recordValue(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return Array.from(value as unknown[], recordValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, recordValue(entry)]),
    );
  }
  return value;
}

function asciiLogMessage(message: unknown): string {
  // Escape backslashes too, so the original first argument can be recovered.
  return String(message).replace(
    /[\\\u0080-\uffff]/g,
    (character) =>
      `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

type FirebaseMethod = 'getUser' | 'getUserByPhoneNumber' | 'deleteUser';
type FirebaseProject = 'primary' | 'secondary';
const defaultFirebase = () => ({
  privileged: true,
  secondary: 'none' as 'none' | 'ready' | 'missing_credential',
  replies: new Map<string, LoginReply>(),
});
let mockFirebase = defaultFirebase();

function firebaseKey(
  project: FirebaseProject,
  method: FirebaseMethod,
  argument: string,
) {
  return `${project}.${method}:${argument}`;
}

function firebaseAuth(project: FirebaseProject) {
  const invoke = async (method: FirebaseMethod, argument: string) => {
    record(`firebase.${project}.${method}`, argument);
    const fallback: LoginReply = method === 'getUserByPhoneNumber' ? gone : {};
    const reply =
      mockFirebase.replies.get(firebaseKey(project, method, argument)) ??
      fallback;
    if ('code' in reply) throw Object.assign(new Error(reply.code), reply);
    return reply;
  };
  return {
    getUser: (uid: string) => invoke('getUser', uid),
    getUserByPhoneNumber: (number: string) =>
      invoke('getUserByPhoneNumber', number),
    deleteUser: (uid: string) => invoke('deleteUser', uid),
  };
}

jest.mock('src/auth/firebase-admin.provider', () => ({
  ...jest.requireActual('src/auth/firebase-admin.provider'),
  hasFirebasePrivilegedCredential: () => {
    record('firebase.hasFirebasePrivilegedCredential');
    return mockFirebase.privileged;
  },
  getAdminAuth: () => {
    record('firebase.getAdminAuth');
    return firebaseAuth('primary');
  },
  resolvePrivilegedSecondaryAdminAuth: () => {
    record('firebase.resolvePrivilegedSecondaryAdminAuth');
    return mockFirebase.secondary === 'ready'
      ? { status: 'ready', auth: firebaseAuth('secondary') }
      : { status: mockFirebase.secondary };
  },
}));

// Keep document keys as pairs so their order is part of replay equality.
const wireMetadata = new Set([
  'lsid',
  'txnNumber',
  'autocommit',
  'startTransaction',
  '$db',
  '$clusterTime',
  'operationTime',
  '$readPreference',
]);
function wireValue(value: unknown): unknown {
  if (Array.isArray(value)) return Array.from(value as unknown[], wireValue);
  if (value instanceof Map)
    return Array.from(value, ([key, entry]) => [key, wireValue(entry)]);
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof Types.ObjectId) return { $oid: value.toHexString() };
  if (value && typeof value === 'object') {
    return Object.entries(value).map(([key, entry]) => [key, wireValue(entry)]);
  }
  return value;
}

function erasureCommand(op: string, raw: Fields) {
  const collection = raw[op];
  if (
    typeof collection !== 'string' ||
    !collections.some((name) => name === collection)
  )
    return [];
  return [
    {
      op,
      collection,
      arguments: Object.entries(raw)
        .filter(([field]) => field !== op && !wireMetadata.has(field))
        .map(([key, value]) => [key, wireValue(value)]),
    },
  ];
}

type Context = {
  now: Date;
  seed: (...documents: Array<{ _id: Reference } & Fields>) => Promise<void>;
  due: (id?: Reference, fields?: Fields) => { _id: Reference } & Fields;
};
type Arrange = (context: Context) => Promise<void>;
type StepOptions = { cron?: boolean; withoutSpend?: boolean };

describeMongo('UserService account erasure before the Part 7b move', () => {
  jest.setTimeout(60_000);
  let served: Connection;
  let observed: Connection;
  let users: Model<User>;
  let testing: TestingModule;
  let withoutSpend: TestingModule;
  let service: UserService;
  let serviceWithoutSpend: UserService;
  let validator = false;
  let restoreFixtureEnv: (() => void) | undefined;
  let lateRows = false;
  const standInFailures = new Map<string, Reference | true>();
  const commandErrors: unknown[] = [];

  const commands = mongoCommandLog(
    () => served,
    collections,
    (op, raw) => {
      try {
        return erasureCommand(op, raw);
      } catch (error) {
        commandErrors.push(error);
        return [];
      }
    },
  );
  const logs: Array<{ context: string; level: string; message: string }> = [];
  const loggerSpies: jest.SpyInstance[] = [];
  const replay = recordedServiceCalls(recordings, {
    effects: {
      ...Object.fromEntries(
        collections.map((name) => [name, changedRowsIn(() => observed, name)]),
      ),
      calls: {
        begin: () => {
          mockCalls.length = 0;
        },
        end: () => mockCalls.splice(0),
      },
      logs: {
        begin() {
          logs.length = 0;
          for (const level of ['log', 'warn', 'error'] as const) {
            loggerSpies.push(
              jest.spyOn(Logger.prototype, level).mockImplementation(function (
                this: { context?: string },
                message: unknown,
              ) {
                if (this.context === 'AccountDeletion') {
                  logs.push({
                    context: this.context,
                    level,
                    message: asciiLogMessage(message),
                  });
                }
              }),
            );
          }
        },
        end() {
          for (const spy of loggerSpies.splice(0)) spy.mockRestore();
          return logs.splice(0);
        },
      },
      commands,
    },
  });

  function standIn(
    method: string,
    answer?: unknown,
    beforeAnswer?: (...args: unknown[]) => Promise<void>,
  ) {
    return async (...args: unknown[]) => {
      record(method, ...args);
      const fail = standInFailures.get(method);
      if (
        fail === true ||
        (fail !== undefined && String(fail) === String(args[0]))
      ) {
        throw new Error(`Fixture refusal: ${method}`);
      }
      await beforeAnswer?.(...args);
      return answer;
    };
  }

  beforeAll(async () => {
    const runnerEnv = process.env;
    const fixtureEnv = Object.create(runnerEnv) as NodeJS.ProcessEnv;
    fixtureEnv.ANALYTICS_ACTOR_HMAC_SECRET = 'fixture'.repeat(4);
    // Per-step model spy cleanup must not restore the runner's environment.
    process.env = fixtureEnv;
    restoreFixtureEnv = () => {
      process.env = runnerEnv;
    };
    __resetAnalyticsActorSecretCacheForTests();

    const uri = localMongoDatabaseUri(
      mongoUri!,
      `user_erasure_${randomUUID().replaceAll('-', '')}`,
    );
    const options = { autoCreate: false, autoIndex: false };
    served = await mongoose
      .createConnection(uri, { ...options, monitorCommands: true })
      .asPromise();
    observed = await mongoose.createConnection(uri, options).asPromise();
    users = served.model(User.name, UserSchema, 'users');
    const models = schemas.map(([collection, entity, schema]) =>
      entity === User
        ? users
        : served.model<unknown>(entity.name, schema, collection),
    );
    for (const model of models) {
      await model.createCollection();
      await model.createIndexes();
    }

    const common = [
      UserService,
      USER_ACCOUNT_PORT_PROVIDER,
      USER_ERASURE_PORT_PROVIDER,
      ...models.map((model) => ({
        provide: getModelToken(model.modelName),
        useValue: model,
      })),
      { provide: getModelToken(UserMyCashback.name), useValue: {} },
      {
        provide: StoredMediaService,
        useValue: {
          isStoredInFolder: (url: unknown, folder: string) => {
            record('media.isStoredInFolder', url, folder);
            return (
              typeof url === 'string' &&
              url.startsWith(`https://media.example.test/${folder}/`)
            );
          },
          deleteStoredInFolderStrict: standIn(
            'media.deleteStoredInFolderStrict',
          ),
        },
      },
      {
        provide: GoGoPassAccountLifecycleService,
        useValue: {
          prepareAnonymization: standIn('pass.prepareAnonymization'),
        },
      },
      {
        provide: ProductAccessService,
        useValue: { purgeForUser: standIn('access.purgeForUser') },
      },
      {
        provide: SupportInboxService,
        useValue: {
          deleteForUser: standIn('support.deleteForUser'),
          deleteNotesForUser: standIn('support.deleteNotesForUser', 2),
        },
      },
      {
        provide: PlayIntegrityMemberDataService,
        useValue: {
          purgeForUser: standIn('integrity.purgeForUser', {
            challenges: 1,
            verdicts: 2,
          }),
        },
      },
      {
        provide: SavedItemsMemberDataService,
        useValue: { purgeForUser: standIn('saved.purgeForUser', { items: 2 }) },
      },
      {
        provide: CampaignInboxMemberDataService,
        useValue: {
          purgeForUser: standIn('campaign.purgeForUser', {
            items: 1,
            cursors: 2,
          }),
        },
      },
      {
        provide: DailyCheckinMemberDataService,
        useValue: {
          purgeForUser: standIn('checkin.purgeForUser', { checkins: 2 }),
        },
      },
      {
        provide: TrackingTapMemberDataService,
        useValue: {
          purgeForUser: standIn('tracking.purgeForUser', { taps: 2 }),
        },
      },
      {
        provide: PdpaExportRetentionService,
        useValue: {
          purgeExportsForUser: standIn('export.purgeExportsForUser'),
        },
      },
      {
        provide: PdpaConsentService,
        useValue: {
          detachUserOnAccountDeletion: standIn(
            'consent.detachUserOnAccountDeletion',
            { detached: 2 },
          ),
        },
      },
      {
        provide: UserIdentityService,
        useValue: {
          purgeForUser: standIn('identity.purgeForUser', { identities: 2 }),
        },
      },
      {
        provide: MemberSignInService,
        useValue: {
          purgeForUser: standIn(
            'signIn.purgeForUser',
            { signIns: 2 },
            async (id) => {
              if (!lateRows || String(id) !== String(member)) return;
              const current = await observed
                .collection('users')
                .findOne({ _id: member });
              if (!current?.anonymized_at) return;
              for (const [index, name] of lateCollections.entries()) {
                await relatedRow(name, member, 500 + index);
              }
            },
          ),
        },
      },
      {
        provide: PosthogPersonDeletionService,
        useValue: { enqueueDeletion: standIn('posthog.enqueueDeletion') },
      },
      {
        provide: OpsAlertService,
        useValue: { dispatch: standIn('ops.dispatch') },
      },
    ];
    testing = await Test.createTestingModule({
      providers: [
        ...common,
        {
          provide: SpendDataErasureService,
          useValue: { purgeForUser: standIn('spend.purgeForUser') },
        },
      ],
    }).compile();
    withoutSpend = await Test.createTestingModule({
      providers: common,
    }).compile();
    service = testing.get(UserService);
    serviceWithoutSpend = withoutSpend.get(UserService);
    for (const erasure of [service, serviceWithoutSpend]) {
      erasure.setAccountClosurePayoutSweep(standIn('closure.sweep'));
    }
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    loggerSpies.length = 0;
    jest.useRealTimers();
    if (validator) {
      await observed.db!.command({
        collMod: 'users',
        validator: {},
        validationLevel: 'off',
      });
      validator = false;
    }
    expect(commandErrors.splice(0)).toEqual([]);
  });

  afterAll(async () => {
    try {
      checkEveryStepReplayed(replay.unreplayed(), recordings, jestRunFilter());
    } finally {
      await testing?.close();
      await withoutSpend?.close();
      await observed?.dropDatabase();
      await observed?.close();
      await served?.close();
      restoreFixtureEnv?.();
      __resetAnalyticsActorSecretCacheForTests();
    }
  });

  function user(_id: Reference, fields: Fields = {}) {
    return {
      _id,
      id_firebase: `line_fixture-${String(_id)}`,
      createdAt: old,
      updatedAt: old,
      ...fields,
    };
  }

  async function seed(...docs: Array<{ _id: Reference } & Fields>) {
    if (docs.length > 0) await observed.collection('users').insertMany(docs);
  }

  function reply(
    method: FirebaseMethod,
    argument: string,
    answer: LoginReply,
    project: FirebaseProject = 'primary',
  ) {
    mockFirebase.replies.set(firebaseKey(project, method, argument), answer);
  }

  async function refuseWrite(_id: Reference, forbidden: Fields) {
    await observed.db!.command({
      collMod: 'users',
      validator: { $nor: [{ _id, ...forbidden }] },
      validationLevel: 'strict',
      validationAction: 'error',
    });
    validator = true;
  }

  function failRead(
    method: 'find' | 'findById' | 'exists',
    selects: (filter: Fields, projection: Fields | undefined) => boolean,
    label: string,
  ) {
    const original = users[method].bind(users) as (
      ...args: unknown[]
    ) => ReturnType<Model<User>['find']>;
    jest.spyOn(users, method).mockImplementation(((...args: unknown[]) => {
      const query = original(...args);
      if (selects(query.getFilter() as Fields, args[1] as Fields | undefined)) {
        jest
          .spyOn(query, 'exec')
          .mockRejectedValue(new Error(`Fixture read refused: ${label}`));
      }
      return query;
    }) as never);
  }

  function step(
    number: number,
    label: string,
    arrange: Arrange,
    options: StepOptions = {},
  ) {
    const name = `${String(number).padStart(3, '0')}-${label}`;
    const now = new Date(base.getTime() + number * 60_000);
    const context: Context = {
      now,
      seed,
      due: (_id = member, fields = {}) =>
        user(_id, {
          deletion_requested_at: old,
          deletion_scheduled_for: now,
          ...fields,
        }),
    };
    it(name, async () => {
      await replay(
        name,
        {
          method: options.cron
            ? 'purgeDueAccountDeletionsCron'
            : 'purgeDueAccountDeletions',
          now,
        },
        async () => {
          const erasure = options.withoutSpend ? serviceWithoutSpend : service;
          try {
            if (options.cron) {
              await erasure.purgeDueAccountDeletionsCron();
              return null;
            }
            return await erasure.purgeDueAccountDeletions(now);
          } catch (error) {
            if (!(error instanceof Error)) throw error;
            return { name: error.name, message: error.message };
          }
        },
        async () => {
          mockFirebase = defaultFirebase();
          standInFailures.clear();
          lateRows = false;
          // Shadow any inherited runner flags on the suite's fixture object.
          process.env.CRON_ENABLED = undefined;
          process.env.SCHEDULER_LOCK_ENABLED = undefined;
          jest.useFakeTimers({
            now,
            doNotFake: [
              'nextTick',
              'setImmediate',
              'clearImmediate',
              'queueMicrotask',
              'setTimeout',
              'clearTimeout',
              'setInterval',
              'clearInterval',
              'hrtime',
              'performance',
            ],
          });
          for (const collection of collections)
            await observed.collection(collection).deleteMany({});
          await arrange(context);
        },
      );
    });
  }

  async function relatedRow(
    name: PurgeCollection,
    owner: Reference,
    number: number,
  ) {
    const _id = name === 'data-export-claim' ? owner : fixtureId(number);
    const userFields = { _id, user_id: owner, createdAt: old, updatedAt: old };
    const shapes: Record<PurgeCollection, Fields> = {
      quest_task_activities: {
        _id,
        quest_id: fixtureId(250),
        task_key: 'fixture-task',
        actor_key: actorKeyForUserId(String(owner)),
        actor_kind: 'user',
        day_bucket: '2099-01-01',
        dedupe_key: `activity-${number}`,
        event_type: 'view',
        occurrences: 1,
        occurred_at: old,
        last_occurred_at: old,
        created_at: old,
        updated_at: old,
      },
      withdrawmethods: {
        ...userFields,
        account_no: `fixture-account-${number}`,
        account_name: 'Fixture Holder',
        bank_name: 'Fixture Bank',
        bank_code: 'fixture-bank',
        is_default: true,
      },
      'data-export-claim': { _id, claimedAt: old, token: 'fixture-claim' },
      referralvisits: {
        _id,
        view_id: `fixture-view-${number}`,
        referral_code: 'FIX639',
        link_shape: null,
        device: 'unknown',
        consent_granted: false,
        steps_reached: [],
        trail: [],
        first_seen_at: old,
        last_seen_at: old,
        converted_user_id: owner,
        converted_at: old,
        createdAt: old,
        updatedAt: old,
      },
      notificationdeliveries: {
        ...userFields,
        channel: 'in_app',
        event_key: 'fixture.event',
        idempotency_key: `delivery-${number}`,
        status: 'sent',
        sent_at: old,
        vars: {},
      },
      pushdevices: {
        ...userFields,
        platform: 'android',
        transport: 'expo',
        token: `fixture-device-${number}`,
        locale: 'en',
        last_seen_at: old,
      },
      notificationpreferences: { ...userFields, push_enabled: true },
      push_outbox: {
        ...userFields,
        device_id: fixtureId(number + 900),
        transport: 'expo',
        idempotency_key: `push-${number}`,
        payload: { title: 'Fixture notice' },
        locale: 'en',
        status: 'retryable',
        attempts: 0,
        available_at: future,
      },
    };
    await observed.collection(name).insertOne(shapes[name]);
  }

  step(
    1,
    'cron-disabled',
    async ({ seed, due }) => {
      process.env.CRON_ENABLED = 'false';
      await seed(due());
    },
    { cron: true },
  );
  step(
    2,
    'cron-without-lock-holder',
    async ({ seed, due }) => {
      process.env.SCHEDULER_LOCK_ENABLED = '1';
      await seed(due());
    },
    { cron: true },
  );
  step(
    3,
    'cron-erases-on-pinned-clock',
    async ({ seed, due }) => {
      await seed(due());
    },
    { cron: true },
  );

  step(
    10,
    'due-boundary-null-missing-and-insertion-order',
    async ({ now, seed, due }) => {
      await seed(
        due(higher),
        due(fixtureId(8), {
          deletion_scheduled_for: new Date(now.getTime() + 1),
        }),
        due(fixtureId(7), { deletion_scheduled_for: null }),
        user(fixtureId(6)),
        due(fixtureId(5), { anonymized_at: old }),
        due(member, { anonymized_at: null }),
        due(lower),
      );
      const dates = observed.collection('users');
      const where = { anonymized_at: null };
      const range = { $lte: now };
      const withNe = await dates
        .find({ ...where, deletion_scheduled_for: { ...range, $ne: null } })
        .toArray();
      const withoutNe = await dates
        .find({ ...where, deletion_scheduled_for: range })
        .toArray();
      expect(withoutNe.map(({ _id }) => _id)).toEqual(
        withNe.map(({ _id }) => _id),
      );
      expect(withNe.map(({ _id }) => _id)).toEqual([higher, member, lower]);
    },
  );

  step(11, 'erases-full-profile-and-related-data', async ({ seed, due }) => {
    lateRows = true;
    await seed(
      user(lower),
      due(member, {
        anonymized_at: null,
        disabled: false,
        address: 'Fixture avenue',
        avatar_url: avatar,
        birthdate: '1980-01-01',
        city: 'Fixture city',
        credit_score: 500,
        credit_tier: 'starter',
        email_mcb: 'fixture-mcb' + '@' + 'example.test',
        gender: 'fixture',
        id_crossmint: 'fixture-crossmint',
        id_firebase: 'fixture-uid-main',
        id_google: 'fixture-uid-google',
        id_facebook: 'fixture-uid-facebook',
        id_password: 'fixture-uid-password',
        id_line: 'fixture-line',
        id_telegram: 'fixture-telegram',
        id_twitter: 'fixture-twitter',
        legal_address: 'Fixture legal address',
        state: 'Fixture state',
        username: 'Fixture Member',
        zip: '00000',
        mycashback_linked_ids: [fixtureId(200)],
        mycashback_linked_at: old,
        mycashback_linked_by: 'fixture-operation',
        mycashback_link_released_at: old,
        email: 'fixture-user' + '@' + 'example.test',
        email_linked_at: old,
        email_undeliverable_at: old,
        email_undeliverable_reason: 'fixture',
        email_undeliverable_fingerprint: 'fixture-fingerprint',
        email_undeliverable_cleared_at: old,
        mobile: national,
        verified_phone_e164: phone,
        membership_tier: 'max',
        revenuecat_app_user_id: 'fixture-revenuecat',
        retired_password_uids: ['fixture-retired'],
        firebase_phone_uids: ['fixture-uid-phone'],
        id_card: 'fixture-identity-document',
        passport: 'fixture-passport',
      }),
      user(higher),
    );
    for (const [index, collection] of collections.entries()) {
      if (collection === 'users') continue;
      await relatedRow(collection, member, 100 + index);
      await relatedRow(collection, higher, 200 + index);
    }
  });

  step(
    12,
    'anonymize-write-refused-after-first-purges',
    async ({ now, seed, due }) => {
      await seed(user(lower), due(), user(higher));
      await relatedRow('notificationdeliveries', member, 300);
      await refuseWrite(member, { anonymized_at: now });
    },
  );

  step(13, 'due-read-rejection', async ({ seed, due }) => {
    await seed(due());
    failRead(
      'find',
      (filter) => 'deletion_scheduled_for' in filter,
      'due accounts',
    );
  });

  step(20, 'outside-and-shared-avatars', async ({ seed, due }) => {
    await seed(
      due(lower, { avatar_url: 'https://images.example.test/outside.png' }),
      due(member, { avatar_url: avatar }),
      user(higher, { avatar_url: avatar }),
    );
  });
  step(21, 'unshared-avatar-excludes-own-row', async ({ seed, due }) => {
    await seed(
      user(lower, { avatar_url: otherAvatar }),
      due(member, { avatar_url: avatar }),
      user(higher),
    );
  });
  step(22, 'avatar-exists-rejection', async ({ seed, due }) => {
    await seed(due(member, { avatar_url: avatar }));
    failRead(
      'exists',
      (filter) => filter.avatar_url === avatar,
      'shared avatar',
    );
  });
  step(
    23,
    'pass-failure-skips-avatar-and-other-member-finishes',
    async ({ seed, due }) => {
      await seed(
        due(member, { avatar_url: avatar }),
        due(higher, { avatar_url: otherAvatar }),
      );
      standInFailures.set('pass.prepareAnonymization', member);
    },
  );
  step(24, 'consent-failure-after-avatar-exists', async ({ seed, due }) => {
    await seed(due(member, { avatar_url: avatar }));
    standInFailures.set('consent.detachUserOnAccountDeletion', member);
  });
  step(
    25,
    'missing-spend-erasure-provider',
    async ({ seed, due }) => {
      await seed(due());
    },
    { withoutSpend: true },
  );

  step(
    30,
    'soft-skip-queues-live-and-legacy-logins-and-verified-number',
    async ({ seed, due }) => {
      mockFirebase.privileged = false;
      await seed(
        due(member, {
          id_firebase: 'fixture-uid-main',
          id_google: 'fixture-uid-google',
          id_facebook: 'fixture-uid-facebook',
          id_password: 'fixture-uid-password',
          firebase_phone_uids: ['fixture-uid-phone'],
          firebase_uids_pending_delete: ['fixture-uid-already-queued'],
          firebase_uid_pending_delete: 'fixture-uid-legacy',
          verified_phone_e164: phone,
        }),
      );
    },
  );
  step(31, 'free-logins-exclude-their-own-member', async ({ seed, due }) => {
    await seed(
      due(member, {
        id_firebase: 'fixture-uid-main',
        id_google: 'fixture-uid-google',
        id_facebook: 'fixture-uid-facebook',
        id_password: 'fixture-uid-password',
        firebase_phone_uids: ['fixture-uid-phone'],
      }),
    );
  });
  step(
    32,
    'each-live-login-field-and-one-erased-owner',
    async ({ seed, due }) => {
      const fields = ['id_firebase', 'id_google', 'id_facebook', 'id_password'];
      const logins = fields.map((_, index) => `fixture-uid-shared-${index}`);
      const erasedLogin = 'fixture-uid-erased-owner';
      await seed(
        due(member, {
          ...Object.fromEntries(
            fields.map((field, index) => [field, logins[index]]),
          ),
          firebase_phone_uids: [erasedLogin],
        }),
        ...fields.map((field, index) =>
          user(fixtureId(60 + index), {
            [field]: logins[(index + 1) % fields.length],
          }),
        ),
        user(higher, { id_google: erasedLogin, anonymized_at: old }),
      );
      const rows = observed.collection('users');
      for (const uid of [...logins, erasedLogin]) {
        const clauses = fields.map((field) => ({
          [field]: { $eq: uid, $type: 'string' },
        }));
        const typed = await rows.find({ $or: clauses }).toArray();
        const untyped = await rows
          .find({ $or: fields.map((field) => ({ [field]: { $eq: uid } })) })
          .toArray();
        expect(untyped.map(({ _id }) => String(_id)).sort()).toEqual(
          typed.map(({ _id }) => String(_id)).sort(),
        );
      }
    },
  );
  step(
    33,
    'number-owners-through-verified-e164-and-national-fields',
    async ({ seed, due }) => {
      const cases = [
        [
          'fixture-uid-verified-holder',
          '+66000000012',
          { verified_phone_e164: '+66000000012' },
        ],
        ['fixture-uid-e164-holder', '+66000000013', { mobile: '+66000000013' }],
        ['fixture-uid-national-holder', phone, { mobile: national }],
        [
          'fixture-uid-erased-holder',
          '+66000000014',
          { mobile: '0000000014', anonymized_at: old },
        ],
        ['fixture-uid-own-number', '+66000000015', {}],
        ['fixture-uid-international', otherPhone, { mobile: otherPhone }],
      ] as const;
      await seed(
        due(member, {
          mobile: '0000000015',
          firebase_phone_uids: cases.map(([uid]) => uid),
        }),
        ...cases.flatMap(([uid, number, owner], index) => {
          reply('getUser', uid, { phoneNumber: number });
          return Object.keys(owner).length > 0
            ? [user(fixtureId(60 + index), owner)]
            : [];
        }),
      );
    },
  );
  step(
    34,
    'verified-number-already-held-skips-lookup',
    async ({ seed, due }) => {
      await seed(
        due(member, { verified_phone_e164: phone }),
        user(higher, { mobile: national }),
      );
    },
  );
  step(35, 'verified-number-cleans-up-both-projects', async ({ seed, due }) => {
    mockFirebase.secondary = 'ready';
    reply('getUserByPhoneNumber', phone, { uid: 'fixture-uid-primary-phone' });
    reply(
      'getUserByPhoneNumber',
      phone,
      { uid: 'fixture-uid-secondary-phone' },
      'secondary',
    );
    reply('deleteUser', 'fixture-uid-secondary-phone', gone);
    await seed(due(member, { verified_phone_e164: phone }));
  });
  step(36, 'login-exists-rejection-queues-login', async ({ seed, due }) => {
    await seed(due(member, { id_firebase: 'fixture-uid-exists-refused' }));
    failRead(
      'exists',
      (filter) =>
        Array.isArray(filter.$or) &&
        filter.$or.some((clause: Fields) => 'id_firebase' in clause),
      'live login owner',
    );
  });
  step(
    37,
    'number-exists-rejection-holds-verified-number',
    async ({ seed, due }) => {
      await seed(due(member, { verified_phone_e164: phone }));
      failRead(
        'exists',
        (filter) =>
          Array.isArray(filter.$or) &&
          filter.$or.some(
            (clause: Fields) => clause.verified_phone_e164 === phone,
          ),
        'live number holder',
      );
    },
  );
  step(38, 'firebase-delete-failure-queues-login', async ({ seed, due }) => {
    reply('deleteUser', 'fixture-uid-delete-refused', unavailable);
    await seed(due(member, { id_firebase: 'fixture-uid-delete-refused' }));
  });
  step(
    39,
    'missing-secondary-credential-queues-not-found-login',
    async ({ seed, due }) => {
      mockFirebase.secondary = 'missing_credential';
      reply('deleteUser', 'fixture-uid-not-found', gone);
      await seed(due(member, { id_firebase: 'fixture-uid-not-found' }));
    },
  );
  step(40, 'firebase-get-user-failure-queues-login', async ({ seed, due }) => {
    reply('getUser', 'fixture-uid-get-refused', unavailable);
    await seed(due(member, { id_firebase: 'fixture-uid-get-refused' }));
  });
  step(
    41,
    'firebase-phone-lookup-failure-holds-number',
    async ({ seed, due }) => {
      reply('getUserByPhoneNumber', phone, unavailable);
      await seed(due(member, { verified_phone_e164: phone }));
    },
  );

  async function pendingRows(...rows: Fields[]) {
    await seed(
      user(lower),
      ...rows.flatMap((row, index) => {
        const id = 20 + index * 3;
        return [user(fixtureId(id), row), user(fixtureId(id + 1))];
      }),
      user(fixtureId(20 + rows.length * 3)),
    );
  }
  step(50, 'retry-or-arms-and-legacy-decoys', async () => {
    await pendingRows(
      { firebase_uids_pending_delete: ['fixture-uid-queued'] },
      { firebase_uid_pending_delete: 'fixture-uid-legacy' },
      { firebase_phones_pending_lookup: [phone] },
      { firebase_uids_pending_delete: [] },
      { firebase_uid_pending_delete: 42 },
      { firebase_phones_pending_lookup: [] },
      { firebase_uid_pending_delete: '' },
    );
  });
  step(51, 'retry-holds-both-kinds-without-privileged-credential', async () => {
    mockFirebase.privileged = false;
    await pendingRows({
      firebase_uid_pending_delete: 'fixture-uid-hold',
      firebase_uids_pending_delete: [
        'fixture-uid-hold',
        'fixture-uid-hold-two',
      ],
      firebase_phones_pending_lookup: [phone],
    });
  });
  step(52, 'retry-unsets-cleared-queues-and-legacy-marker', async () => {
    reply('getUserByPhoneNumber', phone, { uid: 'fixture-uid-from-phone' });
    await pendingRows({
      firebase_uid_pending_delete: 'fixture-uid-legacy',
      firebase_uids_pending_delete: ['fixture-uid-retry'],
      firebase_phones_pending_lookup: [phone],
    });
  });
  step(
    53,
    'retry-set-preserves-failed-login-and-unanswered-number',
    async () => {
      reply('deleteUser', 'fixture-uid-keep', unavailable);
      reply('getUserByPhoneNumber', phone, unavailable);
      await pendingRows({
        firebase_uids_pending_delete: [
          'fixture-uid-keep',
          'fixture-uid-remove',
        ],
        firebase_uid_pending_delete: 'fixture-uid-legacy',
        firebase_phones_pending_lookup: [phone],
      });
    },
  );
  step(54, 'retry-with-no-progress-does-not-write', async () => {
    reply('getUserByPhoneNumber', phone, unavailable);
    reply('deleteUser', 'fixture-uid-no-progress', unavailable);
    await pendingRows({
      firebase_uids_pending_delete: ['fixture-uid-no-progress'],
      firebase_phones_pending_lookup: [phone],
    });
  });
  step(55, 'retry-folds-legacy-marker-on-success-and-failure', async () => {
    reply('deleteUser', 'fixture-uid-legacy-refused', unavailable);
    await pendingRows(
      { firebase_uid_pending_delete: 'fixture-uid-legacy-removed' },
      { firebase_uid_pending_delete: 'fixture-uid-legacy-refused' },
    );
  });
  step(
    56,
    'retry-drops-own-login-and-logins-now-owned-by-live-members',
    async ({ seed }) => {
      const own = 'fixture-uid-own-again';
      const inUse = 'fixture-uid-in-use';
      const holdsNumber = 'fixture-uid-phone-in-use';
      reply('getUser', holdsNumber, { phoneNumber: phone });
      await pendingRows({
        id_google: own,
        firebase_uids_pending_delete: [own, inUse, holdsNumber],
      });
      await seed(
        user(fixtureId(60), { id_password: inUse }),
        user(fixtureId(61), { mobile: national }),
      );
    },
  );
  step(57, 'retry-write-refusal-keeps-pending-count', async () => {
    await pendingRows({
      firebase_uids_pending_delete: ['fixture-uid-still-queued'],
    });
    await refuseWrite(member, {
      firebase_uids_pending_delete: { $exists: false },
    });
  });
  step(
    58,
    'retry-read-rejection-stops-before-due-read',
    async ({ seed, due }) => {
      await seed(due());
      failRead(
        'find',
        (filter) =>
          Array.isArray(filter.$or) &&
          filter.$or.some(
            (clause: Fields) => 'firebase_uids_pending_delete.0' in clause,
          ),
        'pending retries',
      );
    },
  );

  const followsKept = {
    merged_into_user_id: kept,
    deletion_follows_user_id: kept,
  };
  const childOfKept = { merged_into_user_id: kept };
  const childList = { merged_account_ids: [child] };

  function observeStamp(rival: Fields) {
    const original = users.updateOne.bind(users);
    jest.spyOn(users, 'updateOne').mockImplementation((...args) => {
      const query = original(...args);
      const update = query.getUpdate() as { $set?: Fields } | null;
      if (
        String(query.getFilter()._id) !== String(child) ||
        String(update?.$set?.deletion_follows_user_id) !== String(kept)
      )
        return query;
      const exec = query.exec.bind(query);
      jest.spyOn(query, 'exec').mockImplementation(async () => {
        const rows = observed.collection('users');
        await rows.updateOne({ _id: child }, { $set: rival });
        const outcome = await exec();
        const after = await rows.findOne({ _id: child });
        record('fixture.stampBoundary', outcome.matchedCount, {
          deletion_requested_at: after?.deletion_requested_at,
          deletion_scheduled_for: after?.deletion_scheduled_for,
          deletion_follows_user_id: after?.deletion_follows_user_id,
        });
        return outcome;
      });
      return query;
    });
  }

  step(
    60,
    'kept-account-stamps-and-erases-listed-child-only',
    async ({ seed, due }) => {
      await seed(
        user(child, childOfKept),
        user(higher, childOfKept),
        due(kept, childList),
      );
    },
  );
  step(
    61,
    'nested-list-walks-through-anonymized-middle',
    async ({ seed, due }) => {
      await seed(
        user(higher, { merged_into_user_id: child }),
        user(child, {
          ...childOfKept,
          anonymized_at: old,
          merged_account_ids: [higher],
        }),
        due(kept, childList),
      );
    },
  );
  step(
    62,
    'mismatched-pointer-and-independently-requested-child',
    async ({ seed, due }) => {
      await seed(
        user(child, { merged_into_user_id: third }),
        user(higher, {
          ...childOfKept,
          deletion_requested_at: old,
          deletion_scheduled_for: future,
        }),
        user(third),
        due(kept, { merged_account_ids: [higher, child] }),
      );
    },
  );
  step(
    63,
    'stamp-misses-after-rival-anonymizes-child',
    async ({ seed, due }) => {
      await seed(user(child, childOfKept), due(kept, childList));
      observeStamp({ anonymized_at: old });
    },
  );
  step(
    64,
    'stamp-misses-after-rival-requests-child-deletion',
    async ({ seed, due }) => {
      await seed(user(child, childOfKept), due(kept, childList));
      observeStamp({
        deletion_requested_at: old,
        deletion_scheduled_for: future,
      });
    },
  );
  step(
    65,
    'rival-cancel-takes-back-only-matching-follower-stamps',
    async ({ seed, due }) => {
      const valid = fixtureId(50);
      const erased = fixtureId(51);
      const reassigned = fixtureId(52);
      const unlisted = fixtureId(53);
      await seed(
        user(reassigned, childOfKept),
        user(valid, childOfKept),
        user(erased, childOfKept),
        user(unlisted, {
          ...followsKept,
          deletion_requested_at: old,
          deletion_scheduled_for: future,
        }),
        user(third),
        due(kept, { merged_account_ids: [valid, erased, reassigned] }),
      );
      const original = users.findById.bind(users);
      jest.spyOn(users, 'findById').mockImplementation(((
        ...args: unknown[]
      ) => {
        const query = (
          original as (...inputs: unknown[]) => ReturnType<typeof original>
        )(...args);
        if (String(args[0]) !== String(kept)) return query;
        const exec = query.exec.bind(query);
        jest.spyOn(query, 'exec').mockImplementation(async () => {
          const rows = observed.collection('users');
          await rows.updateOne(
            { _id: kept },
            {
              $set: {
                deletion_requested_at: null,
                deletion_scheduled_for: null,
              },
            },
          );
          await rows.updateOne(
            { _id: erased },
            { $set: { anonymized_at: old } },
          );
          await rows.updateOne(
            { _id: reassigned },
            { $set: { deletion_follows_user_id: third } },
          );
          return exec();
        });
        return query;
      }) as never);
    },
  );
  step(
    66,
    'follower-waits-for-its-future-kept-account',
    async ({ seed, due }) => {
      await seed(
        due(child, followsKept),
        user(kept, { deletion_scheduled_for: future }),
      );
    },
  );
  step(
    67,
    'follower-erases-on-its-own-mark-after-kept-erasure',
    async ({ seed, due }) => {
      await seed(due(child, followsKept), user(kept, { anonymized_at: old }));
    },
  );
  step(
    68,
    'follower-takes-back-stamp-after-kept-cancellation',
    async ({ seed, due }) => {
      await seed(
        due(child, followsKept),
        user(kept, { deletion_scheduled_for: null }),
      );
    },
  );
  step(
    69,
    'raw-malformed-merge-pointer-refuses-erasure',
    async ({ seed, due }) => {
      await seed(
        due(member, { merged_into_user_id: 'fixture-malformed-pointer' }),
      );
    },
  );
  step(
    70,
    'closed-account-due-without-follow-mark-erases-alone',
    async ({ seed, due }) => {
      await seed(due(child, childOfKept), user(kept, childList));
    },
  );

  step(
    71,
    'closed-list-read-failure-defers-kept-account',
    async ({ seed, due }) => {
      await seed(user(child, childOfKept), due(kept, childList));
      failRead(
        'find',
        (filter, projection) =>
          '_id' in filter &&
          projection?.merged_into_user_id === 1 &&
          !('deletion_follows_user_id' in projection),
        'closed account list',
      );
    },
  );
  step(72, 'stamp-write-refusal-defers-kept-account', async ({ seed, due }) => {
    await seed(user(child, childOfKept), due(kept, childList));
    await refuseWrite(child, { deletion_follows_user_id: kept });
  });
  step(
    73,
    'closed-account-read-failure-defers-kept-account',
    async ({ seed, due }) => {
      await seed(user(child, childOfKept), due(kept, childList));
      failRead(
        'find',
        (filter) => '_id' in filter && 'anonymized_at' in filter,
        'closed accounts',
      );
    },
  );
  step(
    74,
    'cancellation-recheck-failure-defers-kept-account',
    async ({ seed, due }) => {
      await seed(user(child, childOfKept), due(kept, childList));
      failRead(
        'findById',
        (filter) => String(filter._id) === String(kept),
        'kept cancellation recheck',
      );
    },
  );
  step(
    75,
    'follower-kept-account-read-failure-refuses-follower',
    async ({ seed, due }) => {
      await seed(
        due(child, followsKept),
        user(kept, { deletion_scheduled_for: future }),
      );
      failRead(
        'findById',
        (filter) => String(filter._id) === String(kept),
        'account followed',
      );
    },
  );
  step(
    76,
    'link-read-failure-rejects-run-and-counts-due-accounts',
    async ({ seed, due }) => {
      await seed(due(member), due(higher));
      failRead(
        'find',
        (filter, projection) =>
          '_id' in filter && projection?.deletion_follows_user_id === 1,
        'due merge links',
      );
    },
  );
  step(77, 'closed-list-uses-unsorted-query-order', async ({ seed, due }) => {
    await seed(
      user(higher, childOfKept),
      user(child, childOfKept),
      due(kept, { merged_account_ids: [child, higher] }),
    );
  });
  step(
    78,
    'follower-take-back-refusal-counts-unfinished',
    async ({ seed, due }) => {
      await seed(
        due(child, followsKept),
        user(kept, { deletion_scheduled_for: null }),
      );
      await refuseWrite(child, { deletion_requested_at: null });
    },
  );
  step(
    79,
    'cancellation-recheck-take-back-refusal-counts-unfinished',
    async ({ seed, due }) => {
      await seed(user(child, childOfKept), due(kept, childList));
      // The initial stamp sets this date. Only its reversal is refused.
      await refuseWrite(child, { deletion_requested_at: null });
      const original = users.findById.bind(users);
      jest.spyOn(users, 'findById').mockImplementation((...args) => {
        const query = original(...args);
        if (String(args[0]) !== String(kept)) return query;
        const exec = query.exec.bind(query);
        jest.spyOn(query, 'exec').mockImplementation(async () => {
          await observed.collection('users').updateOne(
            { _id: kept },
            {
              $set: {
                deletion_requested_at: null,
                deletion_scheduled_for: null,
              },
            },
          );
          return exec();
        });
        return query;
      });
    },
  );

  step(
    80,
    'closure-sweep-failure-does-not-stop-erasure',
    async ({ seed, due }) => {
      await seed(due());
      standInFailures.set('closure.sweep', true);
    },
  );
  step(
    81,
    'utc-alert-counts-unfinished-members-and-logins-with-reason',
    async ({ seed, due }) => {
      mockFirebase.privileged = false;
      await seed(
        user(lower, {
          firebase_uids_pending_delete: ['fixture-uid-previous-night'],
        }),
        due(member, { id_firebase: 'fixture-uid-this-night' }),
        due(higher),
      );
      standInFailures.set('consent.detachUserOnAccountDeletion', higher);
    },
  );

  function refuseRelatedDelete(
    name: PurgeCollection,
    owner: Reference,
    pass: 'first' | 'second',
  ) {
    const [, entity] = schemas.find(([collection]) => collection === name)!;
    const model = served.model<unknown>(entity.name);
    const original = model.deleteMany.bind(model);
    let hits = 0;
    jest.spyOn(model, 'deleteMany').mockImplementation((...args) => {
      const query = original(...args);
      const filter = query.getFilter();
      const target =
        name === 'quest_task_activities'
          ? actorKeyForUserId(String(owner))
          : String(owner);
      const actual =
        filter.actor_key ??
        filter._id ??
        filter.converted_user_id ??
        filter.user_id;
      if (String(actual) === target && ++hits === (pass === 'first' ? 1 : 2)) {
        jest
          .spyOn(query, 'exec')
          .mockRejectedValue(new Error(`Fixture delete refused: ${name}`));
      }
      return query;
    });
  }

  for (const [index, name] of collections
    .filter((name) => name !== 'users')
    .entries()) {
    const label = name === 'referralvisits' ? 'converted-visit' : name;
    step(90 + index, `first-${label}-delete-failure`, async ({ seed, due }) => {
      await seed(due(member), due(higher));
      await relatedRow(name, member, 400);
      await relatedRow(name, higher, 401);
      refuseRelatedDelete(name, member, 'first');
    });
  }

  for (const [index, name] of lateCollections.entries()) {
    step(
      100 + index,
      `second-${name}-delete-failure`,
      async ({ seed, due }) => {
        await seed(due());
        lateRows = true;
        refuseRelatedDelete(name, member, 'second');
      },
    );
  }

  step(
    104,
    'stamped-follower-waits-after-kept-erasure-fails',
    async ({ now, seed, due }) => {
      await seed(
        user(child, childOfKept),
        user(higher, childOfKept),
        due(kept, childList),
      );
      await refuseWrite(kept, { anonymized_at: now });
    },
  );
  step(
    105,
    'malformed-link-on-later-due-account-refuses-erasure',
    async ({ seed, due }) => {
      await seed(
        due(member),
        due(higher, { merged_into_user_id: 'fixture-malformed-pointer' }),
      );
    },
  );
  step(106, 'avatar-delete-success', async ({ seed, due }) => {
    await seed(due(member, { avatar_url: avatar }));
    jest
      .spyOn(testing.get(StoredMediaService), 'deleteStoredInFolderStrict')
      .mockImplementation(async (...args) => {
        record('media.deleteStoredInFolderStrict', ...args);
        return true;
      });
  });
});
