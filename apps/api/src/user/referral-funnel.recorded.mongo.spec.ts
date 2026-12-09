import { randomUUID } from 'node:crypto';

import {
  type ExecutionContext,
  type INestApplication,
  Logger,
  ValidationPipe,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import mongoose, { type Connection, Types } from 'mongoose';
import request from 'supertest';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { __resetAnalyticsActorSecretCacheForTests } from 'src/analytics/actor-key';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { MongoMemberGuardAccountsAdapter } from 'src/auth/member-guard-accounts.mongo.adapter';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { StoredMediaService } from 'src/media/stored-media.service';
import { PdpaConsentService } from 'src/pdpa/pdpa-consent.service';
import {
  QuestTaskActivity,
  QuestTaskActivitySchema,
} from 'src/point/schemas/quest-task-activity.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import type { EffectSource } from 'src/test-support/recorded-response';
import {
  changedRowsIn,
  type RecordedRowChange,
} from 'src/test-support/recorded-rows';
import {
  mongoCommandLog,
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import {
  WithdrawMethod,
  WithdrawMethodSchema,
} from 'src/withdraw/schemas/withdrawMethod.schema';

import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import { MyCashbackClaimService } from './mycashback-claim.service';
import { resolveReferralViewId } from './referral-view-id';
import {
  ReferralFunnelDay,
  ReferralFunnelDaySchema,
} from './schemas/referral-funnel-day.schema';
import {
  ReferralLinkOpen,
  ReferralLinkOpenSchema,
} from './schemas/referral-link-open.schema';
import {
  ReferralShare,
  ReferralShareSchema,
} from './schemas/referral-share.schema';
import {
  ReferralVisit,
  ReferralVisitSchema,
} from './schemas/referral-visit.schema';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from './schemas/user-my-cashback.schema';
import { User, UserSchema } from './schemas/user.schema';
import { SpendDataErasureService } from './spend-data-erasure.service';
import { UserController } from './user.controller';
import { UserService } from './user.service';

const mockFirebaseDeleteUser = jest.fn();

jest.mock('src/auth/firebase-admin.provider', () => ({
  ...jest.requireActual('src/auth/firebase-admin.provider'),
  hasFirebasePrivilegedCredential: () => false,
  getAdminAuth: () => ({
    getUser: async () => ({}),
    deleteUser: mockFirebaseDeleteUser,
  }),
  resolvePrivilegedSecondaryAdminAuth: () => ({ status: 'none' }),
}));

const MONGO_URI = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = MONGO_URI ? describe : describe.skip;
const HMAC_FIXTURE = 'fixture'.repeat(4);

// Keep TTL rows beyond the server's real clock, and exercise the Bangkok day
// boundary with an instant that belongs to the previous UTC day.
const NOW = new Date('2099-01-15T17:30:00.000Z');
const JOINED = new Date('2099-01-15T17:00:00.000Z');
const ARRIVED = new Date('2099-01-15T16:59:59.999Z');
const EXPIRES = new Date('2099-04-15T17:00:00.000Z');
const LATER_EXPIRY = new Date('2099-04-16T17:00:00.000Z');
const INSTALL = 'c_fixture_installAlpha';
const OTHER_INSTALL = 'c_fixture_installBeta';
const ANDROID = 'Fixture Android Mobile';
const IOS = 'Fixture iPhone';
const CODE = 'K7M2QX';
const OTHER_CODE = 'B8R3VY';
const PHONE = '+12025550117'; // Reserved fictional number.
const id = (number: number) =>
  new Types.ObjectId(`0f${number.toString(16).padStart(22, '0')}`);
const INVITER = id(1);
const MEMBER = id(2);
const OTHER_MEMBER = id(3);

/** Copy Mongoose arrays before the shared summary walks the command. */
function plainCommand(value: unknown): unknown {
  if (Array.isArray(value)) return Array.from(value as unknown[], plainCommand);
  if (value instanceof Date || value instanceof RegExp) return value;
  if (value instanceof Map) {
    return Array.from(value, ([key, entry]) => [key, plainCommand(entry)]);
  }
  if (value && typeof value === 'object') {
    const bson = value as { _bsontype?: string; toObject?: () => unknown };
    if (bson._bsontype) return value;
    if (typeof bson.toObject === 'function')
      return plainCommand(bson.toObject());
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, plainCommand(entry)]),
    );
  }
  return value;
}

function withOrderedSort(op: string, raw: Record<string, unknown>) {
  const command = plainCommand(raw) as Record<string, unknown>;
  const sort = command.sort;
  if (sort && !Array.isArray(sort) && typeof sort === 'object') {
    command.sort = Object.entries(sort);
  }
  const rows = summarizeMongoCommand(op, command);
  return op === 'findAndModify' && command.sort !== undefined
    ? rows.map((row) => ({ ...(row as object), sort: command.sort }))
    : rows;
}

/** Keep log messages, including the erasure count, without runner stack paths. */
function serviceLogs(): EffectSource {
  const lines: { level: string; message: string }[] = [];
  const spies: jest.SpyInstance[] = [];
  return {
    begin() {
      lines.length = 0;
      for (const level of ['log', 'warn', 'error'] as const) {
        spies.push(
          jest.spyOn(Logger.prototype, level).mockImplementation((message) => {
            lines.push({ level, message: String(message) });
          }),
        );
      }
    },
    end() {
      for (const spy of spies.splice(0)) spy.mockRestore();
      return lines.splice(0);
    },
  };
}

/** Sibling counter upserts can store equality fields in different key orders. */
function dayRows(connection: () => Connection): EffectSource {
  const source = changedRowsIn(connection, 'referralfunneldays', {
    omitInsertedId: true,
  });
  const key = ({ row }: RecordedRowChange) =>
    JSON.stringify([row.day, row.device, row.consent_granted, row.step]);
  return {
    begin: () => source.begin(),
    async end() {
      const changes = (await source.end()) as RecordedRowChange[];
      const inserted = changes.filter((change) => change.op === 'inserted');
      inserted.sort((left, right) => key(left).localeCompare(key(right)));
      return [
        ...inserted,
        ...changes.filter((change) => change.op !== 'inserted'),
      ];
    },
  };
}

describeMongo('referral funnel recordings (#6467 Part 1)', () => {
  jest.setTimeout(60_000);
  let served: Connection;
  let observed: Connection;
  let app: INestApplication;
  let users: UserService;
  let restoreFixtureEnv: (() => void) | undefined;
  const collections = [
    'referrallinkopens',
    'referralvisits',
    'referralfunneldays',
    'referralshares',
    'users',
  ];
  const consent = jest.fn();
  const detach = jest.fn();
  let commandSummaryErrors: unknown[] = [];
  const commands = mongoCommandLog(
    () => served,
    collections,
    (op, command) => {
      try {
        return withOrderedSort(op, command);
      } catch (error) {
        // A commandStarted listener runs inside the driver. Throw after the
        // call so an observer error cannot prevent the write it is recording.
        commandSummaryErrors.push(error);
        return [];
      }
    },
  );
  const replay = recordedServiceCalls(
    `${__dirname}/../test-support/recorded/referral-funnel`,
    {
      effects: {
        commands,
        logs: serviceLogs(),
        consent: {
          begin() {
            consent.mockClear();
            detach.mockClear();
          },
          end: () => ({
            grantedPurposes: consent.mock.calls,
            detach: detach.mock.calls,
          }),
        },
        ...Object.fromEntries(
          collections.map((name) => [
            name,
            name === 'referralfunneldays'
              ? dayRows(() => observed)
              : changedRowsIn(() => observed, name, { omitInsertedId: true }),
          ]),
        ),
      },
    },
  );

  beforeAll(async () => {
    const fixtureEnv = Object.create(process.env) as NodeJS.ProcessEnv;
    fixtureEnv.ANALYTICS_ACTOR_HMAC_SECRET = HMAC_FIXTURE;
    const replaced = jest.replaceProperty(process, 'env', fixtureEnv);
    restoreFixtureEnv = () => replaced.restore();
    __resetAnalyticsActorSecretCacheForTests();
    const uri = localMongoDatabaseUri(
      MONGO_URI!,
      `referral_funnel_${randomUUID().replaceAll('-', '')}`,
    );
    const options = { autoCreate: false, autoIndex: false };
    served = await mongoose
      .createConnection(uri, { ...options, monitorCommands: true })
      .asPromise();
    observed = await mongoose.createConnection(uri, options).asPromise();
    const models = [
      served.model(User.name, UserSchema),
      served.model(ReferralVisit.name, ReferralVisitSchema),
      served.model(ReferralFunnelDay.name, ReferralFunnelDaySchema),
      served.model(ReferralLinkOpen.name, ReferralLinkOpenSchema),
      served.model(ReferralShare.name, ReferralShareSchema),
      served.model(QuestTaskActivity.name, QuestTaskActivitySchema),
      served.model(WithdrawMethod.name, WithdrawMethodSchema),
      served.model(UserMyCashback.name, UserMyCashbackSchema),
    ];
    for (const model of models) {
      await model.createCollection();
      await model.createIndexes();
    }
    const builder = Test.createTestingModule({
      controllers: [UserController],
      providers: [
        UserService,
        ...models.map((model) => ({
          provide: getModelToken(model.modelName),
          useValue: model,
        })),
        { provide: MyCashbackClaimService, useValue: {} },
        { provide: AdminActivityService, useValue: {} },
        {
          provide: PdpaConsentService,
          useValue: {
            getGrantedPurposes: consent,
            detachUserOnAccountDeletion: detach,
          },
        },
        {
          provide: GoGoPassAccountLifecycleService,
          useValue: { prepareAnonymization: async () => undefined },
        },
        {
          provide: SpendDataErasureService,
          useValue: { purgeForUser: async () => undefined },
        },
        {
          provide: StoredMediaService,
          useValue: { isStoredInFolder: () => false },
        },
      ],
    });
    for (const guard of [RateLimitGuard, TermsAcceptanceGuard]) {
      builder.overrideGuard(guard).useValue({ canActivate: () => true });
    }
    for (const guard of [AuthAdminGuard, RolesGuard, WebMcpBudgetGuard]) {
      builder.overrideGuard(guard).useValue({ canActivate: () => false });
    }
    const missingBearerGuard = new FirebaseAuthGuard(
      new MongoMemberGuardAccountsAdapter(served.model<User>(User.name)),
      new JwtService(),
    );
    builder.overrideGuard(FirebaseAuthGuard).useValue({
      canActivate(context: ExecutionContext) {
        const req = context.switchToHttp().getRequest<Request>();
        const subject = req.header('x-fixture-subject');
        if (!subject) return missingBearerGuard.canActivate(context);
        req['user'] = { sub: subject };
        return true;
      },
    });
    const module = await builder.compile();
    users = module.get(UserService);
    app = module.createNestApplication({ logger: false });
    app.useGlobalFilters(new SanitisedExceptionFilter());
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  beforeEach(async () => {
    commandSummaryErrors = [];
    jest.useFakeTimers({
      now: NOW,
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
    consent.mockReset().mockImplementation(({ consentId }) => ({
      ok: true,
      purposes: new Set(consentId === INSTALL ? ['product_analytics'] : []),
    }));
    detach.mockReset().mockResolvedValue({ detached: 0 });
    for (const name of collections) {
      await observed.collection(name).deleteMany({});
    }
  });

  afterEach(() => {
    jest.useRealTimers();
    expect(commandSummaryErrors).toEqual([]);
  });

  afterAll(async () => {
    try {
      expect(replay.unreplayed()).toEqual([]);
    } finally {
      restoreFixtureEnv?.();
      __resetAnalyticsActorSecretCacheForTests();
      await app?.close();
      await observed?.dropDatabase();
      await observed?.close();
      await served?.close();
    }
  });

  async function member(_id: Types.ObjectId, overrides: Partial<User> = {}) {
    await observed.collection('users').insertOne({
      _id,
      id_firebase: `fixture-member-${_id.toHexString().slice(-2)}`,
      username: 'fixture-member',
      createdAt: JOINED,
      updatedAt: JOINED,
      ...overrides,
    });
  }

  function viewId(consentId: string) {
    const result = resolveReferralViewId({
      headers: { 'x-pdpa-consent-id': consentId },
    });
    if (!result)
      throw new Error('Expected a pseudonym for the fixture install');
    return result;
  }

  async function visit(number: number, overrides: Partial<ReferralVisit> = {}) {
    await observed.collection('referralvisits').insertOne({
      _id: id(number),
      view_id: viewId(INSTALL),
      referral_code: CODE,
      link_shape: 'ref',
      consent_granted: true,
      device: 'android',
      steps_reached: ['link_opened'],
      trail: [{ at: ARRIVED, step: 'link_opened' }],
      first_seen_at: ARRIVED,
      last_seen_at: ARRIVED,
      ...(!overrides.converted_user_id ? { expires_at: EXPIRES } : {}),
      createdAt: ARRIVED,
      updatedAt: ARRIVED,
      ...overrides,
    });
  }

  async function convertedVisit(
    number: number,
    converted_user_id: Types.ObjectId,
    overrides: Partial<ReferralVisit> = {},
  ) {
    await visit(number, {
      converted_user_id,
      converted_at: JOINED,
      steps_reached: ['link_opened', 'signup_completed'],
      ...overrides,
    });
  }

  async function privacyRows() {
    await visit(10);
    await visit(11, { referral_code: OTHER_CODE, expires_at: LATER_EXPIRY });
    await convertedVisit(12, MEMBER, { referral_code: 'F9W4NX' });
    await visit(13, { view_id: viewId(OTHER_INSTALL) });
  }

  type RouteCall = {
    method: 'get' | 'post' | 'delete';
    route: string;
    consentId?: string;
    userAgent?: string;
    subject?: string;
    body?: Record<string, unknown>;
  };

  function routeStep(name: string, call: RouteCall) {
    return replay(name, call, async () => {
      const pending = request(app.getHttpServer())[call.method](
        `/user/${call.route}`,
      );
      if (call.consentId) pending.set('x-pdpa-consent-id', call.consentId);
      if (call.userAgent) pending.set('user-agent', call.userAgent);
      if (call.subject) pending.set('x-fixture-subject', call.subject);
      if (call.body) pending.send(call.body);
      const response = await pending;
      return { status: response.status, body: response.body };
    });
  }

  const open = (value = CODE, consentId = INSTALL): RouteCall => ({
    method: 'post',
    route: 'referral-link-open',
    consentId,
    userAgent: ANDROID,
    body: { value, link_shape: 'ref' },
  });

  const step = (value = CODE, label = 'signup_started'): RouteCall => ({
    method: 'post',
    route: 'referral-step',
    consentId: INSTALL,
    userAgent: ANDROID,
    body: { value, step: label },
  });

  const share = (subject?: Types.ObjectId): RouteCall => ({
    method: 'post',
    route: 'referral-share',
    subject: subject?.toHexString(),
    body: { channel: 'line' },
  });

  const privacy = (
    method: 'get' | 'delete',
    consentId?: string,
  ): RouteCall => ({ method, route: 'referral-view', consentId });

  it('01-resolved-link-with-consent', async () => {
    await member(INVITER, { referral_code: CODE });
    await routeStep('01-resolved-link-with-consent', open(CODE.toLowerCase()));
  });

  it('02-dead-link-without-consent', async () => {
    await routeStep(
      '02-dead-link-without-consent',
      open(OTHER_CODE, OTHER_INSTALL),
    );
  });

  it('03-legacy-link-without-install', async () => {
    await member(INVITER, { referral_code: CODE });
    await routeStep('03-legacy-link-without-install', {
      method: 'post',
      route: 'referral-link-open',
      body: { value: INVITER.toHexString(), link_shape: 'referral_id' },
    });
  });

  it('04-malformed-link-value', async () => {
    await routeStep('04-malformed-link-value', open('!'));
  });

  it('05-consented-step-refreshes-expiry-and-counts', async () => {
    await visit(10);
    await routeStep('05-consented-step-refreshes-expiry-and-counts', step());
  });

  it('06-repeat-step-appends-trail-without-counting', async () => {
    await visit(10, { steps_reached: ['link_opened', 'signup_started'] });
    await routeStep('06-repeat-step-appends-trail-without-counting', step());
  });

  it('07-step-on-converted-visit-retries-without-expiry', async () => {
    await convertedVisit(10, MEMBER);
    await routeStep(
      '07-step-on-converted-visit-retries-without-expiry',
      step(),
    );
  });

  it('08-browser-cannot-report-signup-completed', async () => {
    await routeStep(
      '08-browser-cannot-report-signup-completed',
      step(CODE, 'signup_completed'),
    );
  });

  it('09-consent-lookup-failure-records-minimal-step', async () => {
    consent.mockRejectedValueOnce(new Error('fixture consent read failed'));
    await routeStep(
      '09-consent-lookup-failure-records-minimal-step',
      step(CODE, 'consent_declined'),
    );
  });

  it('10-share-uses-members-own-code', async () => {
    await member(INVITER, { referral_code: CODE });
    await routeStep('10-share-uses-members-own-code', share(INVITER));
  });

  it('11-member-with-no-code-has-no-share-row', async () => {
    await member(MEMBER);
    await routeStep('11-member-with-no-code-has-no-share-row', share(MEMBER));
  });

  it('12-share-without-member-is-refused', async () => {
    await routeStep('12-share-without-member-is-refused', share());
  });

  it('13-summary-returns-latest-anonymous-expiry', async () => {
    await privacyRows();
    await routeStep(
      '13-summary-returns-latest-anonymous-expiry',
      privacy('get', INSTALL),
    );
  });

  it('14-forget-deletes-only-own-anonymous-visits', async () => {
    await privacyRows();
    await routeStep(
      '14-forget-deletes-only-own-anonymous-visits',
      privacy('delete', INSTALL),
    );
  });

  it('15-summary-without-install-is-empty', async () => {
    await privacyRows();
    await routeStep('15-summary-without-install-is-empty', privacy('get'));
  });

  it('16-forget-without-install-is-empty', async () => {
    await privacyRows();
    await routeStep('16-forget-without-install-is-empty', privacy('delete'));
  });

  function signIn(name: string, consentId = INSTALL, userId = MEMBER) {
    const args = { consentId, userId: userId.toHexString(), userAgent: IOS };
    return replay(name, { method: 'convertReferralVisitOnSignIn', args }, () =>
      users.convertReferralVisitOnSignIn(args),
    );
  }

  it('17-sign-in-thread-conversion-at-account-creation-boundary', async () => {
    await member(MEMBER);
    await visit(10);
    await visit(11, {
      referral_code: OTHER_CODE,
      first_seen_at: JOINED,
      last_seen_at: JOINED,
    });
    await visit(12, {
      referral_code: 'F9W4NX',
      first_seen_at: NOW,
      last_seen_at: NOW,
    });
    await convertedVisit(13, OTHER_MEMBER, { referral_code: 'R7H4PA' });
    await visit(14, { view_id: viewId(OTHER_INSTALL) });
    await signIn('17-sign-in-thread-conversion-at-account-creation-boundary');
  });

  it('18-repeat-sign-in-does-not-increment-signups', async () => {
    await member(MEMBER);
    await convertedVisit(10, MEMBER);
    await signIn('18-repeat-sign-in-does-not-increment-signups');
  });

  it('19-no-readable-account-creation-time', async () => {
    await visit(10);
    await signIn('19-no-readable-account-creation-time');
  });

  function phoneStep(name: string) {
    return replay(
      name,
      { method: 'claimVerifiedPhone', args: [MEMBER.toHexString(), PHONE] },
      () => users.claimVerifiedPhone(MEMBER, PHONE),
    );
  }

  async function phoneRows(alreadyReached: boolean) {
    await member(MEMBER);
    await convertedVisit(10, MEMBER, { consent_granted: false, trail: [] });
    await convertedVisit(11, MEMBER, {
      referral_code: OTHER_CODE,
      last_seen_at: JOINED,
      device: 'ios',
      steps_reached: [
        'link_opened',
        'signup_completed',
        ...(alreadyReached ? ['phone_verified'] : []),
      ],
    });
    await convertedVisit(12, OTHER_MEMBER, { referral_code: 'F9W4NX' });
  }

  it('20-phone-step-counts-once-using-the-latest-visit', async () => {
    await phoneRows(false);
    await phoneStep('20-phone-step-counts-once-using-the-latest-visit');
  });

  it('21-repeat-phone-step-does-not-increment', async () => {
    await phoneRows(true);
    await phoneStep('21-repeat-phone-step-does-not-increment');
  });

  it('22-phone-verifies-a-member-without-visits', async () => {
    await member(MEMBER);
    await phoneStep('22-phone-verifies-a-member-without-visits');
  });

  it('23-erasure-purges-only-the-members-converted-visits', async () => {
    await member(MEMBER, {
      deletion_requested_at: ARRIVED,
      deletion_scheduled_for: JOINED,
    });
    await member(OTHER_MEMBER);
    await convertedVisit(10, MEMBER);
    await convertedVisit(11, MEMBER, { referral_code: OTHER_CODE });
    await convertedVisit(12, OTHER_MEMBER, { referral_code: 'F9W4NX' });
    await visit(13, { referral_code: 'R7H4PA' });
    await replay(
      '23-erasure-purges-only-the-members-converted-visits',
      { method: 'purgeDueAccountDeletions', args: [NOW] },
      async () => {
        const erased = await users.purgeDueAccountDeletions(NOW);
        expect(mockFirebaseDeleteUser).not.toHaveBeenCalled();
        return erased;
      },
    );
  });

  /*
   * #6467 Part 11a, PR A: the sign-in conversion's member read and its
   * `signup_completed` count, when the stored join time is unusual and when
   * a store fails. Steps 26 and 27 each get their own UserService, built by
   * Nest over a view in place of one store and served under that model's own
   * token, so a service that builds its stores from the models it is given
   * (its constructor's referral port fallback) reaches the view too.
   */
  const READ_ONLY_FUNNEL_DAYS = 'referral_read_only_funnel_days';
  const FAILING_USERS = 'referral_failing_users';
  const signInModules: { close(): Promise<void> }[] = [];
  let readOnlyFunnelUsers: UserService;
  let failingMemberUsers: UserService;

  async function signInServiceOver(stores: {
    users?: mongoose.Model<User>;
    funnelDays?: mongoose.Model<ReferralFunnelDay>;
  }): Promise<UserService> {
    const storeFor = (name: string) =>
      (name === User.name && stores.users) ||
      (name === ReferralFunnelDay.name && stores.funnelDays) ||
      served.model(name);
    const module = await Test.createTestingModule({
      providers: [
        UserService,
        ...[
          User,
          ReferralVisit,
          ReferralFunnelDay,
          ReferralLinkOpen,
          ReferralShare,
          QuestTaskActivity,
          WithdrawMethod,
          UserMyCashback,
        ].map(({ name }) => ({
          provide: getModelToken(name),
          useValue: storeFor(name),
        })),
        { provide: MyCashbackClaimService, useValue: {} },
        { provide: AdminActivityService, useValue: {} },
        {
          provide: PdpaConsentService,
          useValue: {
            getGrantedPurposes: consent,
            detachUserOnAccountDeletion: detach,
          },
        },
        {
          provide: GoGoPassAccountLifecycleService,
          useValue: { prepareAnonymization: async () => undefined },
        },
        {
          provide: SpendDataErasureService,
          useValue: { purgeForUser: async () => undefined },
        },
        {
          provide: StoredMediaService,
          useValue: { isStoredInFolder: () => false },
        },
      ],
    }).compile();
    signInModules.push(module);
    return module.get(UserService);
  }

  beforeAll(async () => {
    // Reads through this view answer the real rows; every write is refused.
    await served.db!.createCollection(READ_ONLY_FUNNEL_DAYS, {
      viewOn: 'referralfunneldays',
      pipeline: [],
    });
    await createFailingView(served, 'users', FAILING_USERS);
    readOnlyFunnelUsers = await signInServiceOver({
      funnelDays: served.model(
        'ReferralReadOnlyFunnelDay',
        ReferralFunnelDaySchema,
        READ_ONLY_FUNNEL_DAYS,
      ),
    });
    failingMemberUsers = await signInServiceOver({
      users: served.model('ReferralFailingUser', UserSchema, FAILING_USERS),
    });
  });

  afterAll(async () => {
    for (const module of signInModules.splice(0)) await module.close();
  });

  /* A member row as stored: `createdAt` as given, or absent when undefined. */
  async function memberJoinedAs(
    _id: Types.ObjectId,
    createdAt: string | undefined,
  ) {
    await observed.collection('users').insertOne({
      _id,
      id_firebase: `fixture-member-${_id.toHexString().slice(-2)}`,
      username: 'fixture-member',
      ...(createdAt === undefined ? {} : { createdAt }),
      updatedAt: JOINED,
    });
  }

  /*
   * The answer, with each command the service sent to `collections` and what
   * the server said to it. The conversion swallows every store failure, so
   * the server's own reply is the only witness of one.
   */
  async function answeredByServer(
    collections: readonly string[],
    call: () => Promise<unknown>,
  ) {
    const client = served.getClient();
    const database = served.db!.databaseName;
    const masked = (text: unknown) =>
      String(text).replaceAll(database, '<database>');
    const watched = new Map<number, { sent: unknown[] }>();
    const server: Record<string, unknown>[] = [];
    const onStarted = (event: mongoose.mongo.CommandStartedEvent) => {
      const collection: unknown = event.command[event.commandName];
      if (typeof collection !== 'string' || !collections.includes(collection))
        return;
      let sent: unknown[] = [];
      try {
        sent = withOrderedSort(event.commandName, event.command);
      } catch (error) {
        commandSummaryErrors.push(error);
      }
      watched.set(event.requestId, { sent });
    };
    const onSucceeded = (event: mongoose.mongo.CommandSucceededEvent) => {
      const seen = watched.get(event.requestId);
      if (!seen) return;
      const reply = event.reply as {
        n?: unknown;
        nModified?: unknown;
        writeErrors?: { code?: unknown; errmsg?: unknown }[];
      };
      server.push({
        ...seen,
        ok: true,
        n: reply.n ?? null,
        nModified: reply.nModified ?? null,
        writeErrors: (reply.writeErrors ?? []).map((writeError) => ({
          code: writeError.code ?? null,
          errmsg: masked(writeError.errmsg),
        })),
      });
    };
    const onFailed = (event: mongoose.mongo.CommandFailedEvent) => {
      const seen = watched.get(event.requestId);
      if (!seen) return;
      const failure = event.failure as Error & {
        code?: unknown;
        codeName?: unknown;
      };
      server.push({
        ...seen,
        ok: false,
        code: failure.code ?? null,
        codeName: failure.codeName ?? null,
        message: masked(failure.message),
      });
    };
    client.on('commandStarted', onStarted);
    client.on('commandSucceeded', onSucceeded);
    client.on('commandFailed', onFailed);
    try {
      let outcome: Record<string, unknown>;
      try {
        outcome = { answer: await call() };
      } catch (error) {
        // The conversion promises never to throw. Keep a thrown error in the
        // answer, so a replay fails on what was recorded, not on a crash.
        if (!(error instanceof Error)) throw error;
        outcome = {
          thrown: { name: error.name, message: masked(error.message) },
        };
      }
      return { ...outcome, server };
    } finally {
      client.off('commandStarted', onStarted);
      client.off('commandSucceeded', onSucceeded);
      client.off('commandFailed', onFailed);
    }
  }

  /*
   * The member's visits as stored after the call (id, conversion time,
   * steps), in canonical Extended JSON so the recording keeps BSON types.
   */
  async function convertedVisitsOf(memberId: Types.ObjectId) {
    const rows = await observed
      .collection('referralvisits')
      .find(
        { converted_user_id: memberId },
        { projection: { _id: 1, converted_at: 1, steps_reached: 1 } },
      )
      .sort({ _id: 1 })
      .toArray();
    return mongoose.mongo.BSON.EJSON.serialize(rows, { relaxed: false });
  }

  function signInOver(
    name: string,
    store: Record<string, string>,
    service: UserService,
    watched: readonly string[],
  ) {
    const args = {
      consentId: INSTALL,
      userId: MEMBER.toHexString(),
      userAgent: IOS,
    };
    return replay(
      name,
      { method: 'convertReferralVisitOnSignIn', args, ...store },
      async () => ({
        ...(await answeredByServer(watched, () =>
          service.convertReferralVisitOnSignIn(args),
        )),
        converted: await convertedVisitsOf(MEMBER),
      }),
    );
  }

  it('24-member-without-account-creation-time-converts-nothing', async () => {
    // Seeded raw, so the row holds no `createdAt` at all.
    await memberJoinedAs(MEMBER, undefined);
    await visit(10);
    await signIn('24-member-without-account-creation-time-converts-nothing');
  });

  it('25-account-creation-time-stored-as-text-is-parsed', async () => {
    await memberJoinedAs(MEMBER, JOINED.toISOString());
    await visit(10);
    // First seen after the stored join time: the parsed text must refuse it.
    await visit(11, {
      referral_code: OTHER_CODE,
      first_seen_at: NOW,
      last_seen_at: NOW,
    });
    await signIn('25-account-creation-time-stored-as-text-is-parsed');
  });

  it('26-refused-signup-count-keeps-the-visits-converted', async () => {
    await member(MEMBER);
    await visit(10);
    await visit(11, { view_id: viewId(OTHER_INSTALL) });
    await signInOver(
      '26-refused-signup-count-keeps-the-visits-converted',
      { funnelStore: READ_ONLY_FUNNEL_DAYS },
      readOnlyFunnelUsers,
      [READ_ONLY_FUNNEL_DAYS],
    );
  });

  it('27-failed-member-read-converts-nothing', async () => {
    // Read through the healthy collection, this member converts visit 10.
    await member(MEMBER);
    await visit(10);
    await signInOver(
      '27-failed-member-read-converts-nothing',
      { userStore: FAILING_USERS },
      failingMemberUsers,
      [FAILING_USERS],
    );
  });
});
