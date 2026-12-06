import { createHash } from 'node:crypto';
import path from 'node:path';

import { Logger, ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { Types, type Connection } from 'mongoose';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { AuthController } from 'src/auth/auth.controller';
import { AuthService } from 'src/auth/auth.service';
import { resetSessionVersionCacheForTests } from 'src/auth/firebase-auth.guard';
import { OtpService } from 'src/auth/otp.service';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { MobileAuthHandoff } from 'src/auth/schemas/mobile-auth-handoff.schema';
import { SiweNonce } from 'src/auth/schemas/siwe-nonce.schema';
import { TelegramAuthReplay } from 'src/auth/schemas/telegram-auth-replay.schema';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { EmailService } from 'src/email/email.service';
import { LegalDocumentService } from 'src/legal-documents/legal-document.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { StoredMediaService } from 'src/media/stored-media.service';
import { NotificationService } from 'src/notification/notification.service';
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
import { PdpaConsentService } from 'src/pdpa/pdpa-consent.service';
import { PdpaExportRetentionService } from 'src/pdpa/pdpa-export-retention.service';
import {
  DataExportClaim,
  DataExportClaimSchema,
} from 'src/pdpa/schemas/data-export-claim.schema';
import { Point } from 'src/point/schemas/point.schema';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { AccountRegistrationService } from 'src/quest-task-engine/account-registration.service';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';
import { MEMBER_GUARD_ACCOUNTS_PORT_PROVIDER } from 'src/auth/member-guard-accounts.mongo.adapter';

import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { User, UserSchema } from './schemas/user.schema';
import { SpendDataErasureService } from './spend-data-erasure.service';
import { UserService } from './user.service';
import { SIWE_NONCE_PORT_PROVIDER } from 'src/auth/siwe-nonce.mongo.adapter';
import { TELEGRAM_AUTH_REPLAY_PORT_PROVIDER } from 'src/auth/telegram-auth-replay.mongo.adapter';
import { MOBILE_AUTH_HANDOFF_PORT_PROVIDER } from 'src/auth/mobile-auth-handoff.mongo.adapter';

// Keep provider I/O outside the replay. AuthService still verifies and mints
// backend sessions with JwtService, and the auth guard still reads MongoDB.
jest.mock('src/auth/firebase-admin.provider', () => ({
  ...jest.requireActual('src/auth/firebase-admin.provider'),
  hasFirebasePrivilegedCredential: () => false,
  verifyFirebaseIdTokenWithProject: async () => ({
    project: 'primary',
    decoded: {
      uid: 'fixture-login',
      firebase: { sign_in_provider: 'google.com' },
    },
  }),
}));

const mongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = mongoUri ? describe : describe.skip;
const NOW = new Date('2026-11-18T05:00:00.000Z');
const BEFORE = new Date('2026-11-17T05:00:00.000Z');
const AFTER = new Date('2026-11-19T05:00:00.000Z');
const MEMBER = new Types.ObjectId('639908000000000000000001');
const OTHER = new Types.ObjectId('639908000000000000000002');
const USER_COLLECTION = 'users';
const OUTSIDE_STEP_MODELS = [
  UserMyCashback,
  Point,
  SiweNonce,
  TelegramAuthReplay,
  MobileAuthHandoff,
];
const CLEANUP = [
  {
    name: 'data-export-claim',
    model: DataExportClaim,
    schema: DataExportClaimSchema,
  },
  {
    name: 'notificationdeliveries',
    model: NotificationDelivery,
    schema: NotificationDeliverySchema,
  },
  { name: 'pushdevices', model: PushDevice, schema: PushDeviceSchema },
  {
    name: 'notificationpreferences',
    model: NotificationPreference,
    schema: NotificationPreferenceSchema,
  },
  { name: 'push_outbox', model: PushOutbox, schema: PushOutboxSchema },
] as const;
const BEFORE_ONLY = CLEANUP[0].name;
const DOUBLE_PURGES = CLEANUP.slice(1);
const brokenName = (name: string) => `${name}_broken`;

function fixtureId(index: number, row: number): Types.ObjectId {
  return new Types.ObjectId(
    `639908${index.toString(16).padStart(2, '0')}${row.toString(16).padStart(16, '0')}`,
  );
}

describeMongo(
  'UserService notification, push, export and search before the Part 8 move',
  () => {
    jest.setTimeout(90_000);
    let connection: Connection;
    let app: INestApplication;
    let service: UserService;
    let seedLateRows = false;
    const jwt = new JwtService();
    const models = new Map<
      string,
      { live: mongoose.Model<unknown>; broken: mongoose.Model<unknown> }
    >();
    const db = () => connection;
    const rows = [USER_COLLECTION, ...CLEANUP.map(({ name }) => name)].map(
      (name) => [name, changedRowsIn(db, name)] as const,
    );
    const commands = mongoCommandLog(db, [
      USER_COLLECTION,
      ...CLEANUP.flatMap(({ name }) => [name, brokenName(name)]),
    ]);
    const errors: string[] = [];
    const logs: string[] = [];
    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/user-p8'),
      {
        effects: {
          mongo: {
            async begin() {
              errors.length = 0;
              logs.length = 0;
              for (const [, source] of rows) await source.begin();
              commands.begin();
            },
            async end() {
              // End monitoring before snapshot reads so fixtures contain only
              // commands sent by the operation and its in-call stand-ins.
              const sent = commands.end();
              const changes: Record<string, unknown> = {};
              for (const [name, source] of rows)
                changes[name] = await source.end();
              return {
                commands: sent,
                rows: changes,
                errors: [...errors],
                ...(logs.length > 0 ? { logs: [...logs] } : {}),
              };
            },
          },
        },
      },
    );

    beforeAll(async () => {
      jest.useFakeTimers({
        now: NOW,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
      process.env.JWT_SECRET = 'part-eight-test-signing-material';
      process.env.ANALYTICS_ACTOR_HMAC_SECRET =
        'part-eight-test-analytics-material';
      delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
      connection = await mongoose
        .createConnection(
          localMongoDatabaseUri(mongoUri!, `recorded_user_p8_${process.pid}`),
          { autoIndex: false, autoCreate: false, monitorCommands: true },
        )
        .asPromise();

      const userSchema = UserSchema.clone();
      userSchema.post('updateOne', async function () {
        if (!seedLateRows || !this.get('anonymized_at')) return;
        // The account has just been anonymized, but an in-flight sender had
        // already resolved it. Write an independent row before the late pass.
        for (const [index, { name }] of DOUBLE_PURGES.entries()) {
          await connection.collection(name).insertOne({
            user_id: MEMBER,
            _id: fixtureId(index + 10, 1),
          });
        }
      });
      const users = connection.model(User.name, userSchema);
      await users.createCollection();

      for (const { name, model, schema } of CLEANUP) {
        const live = connection.model<unknown>(model.name, schema, name);
        await live.createCollection();
        await createFailingView(connection, name, brokenName(name));
        const broken = connection.model<unknown>(
          `${model.name}Broken`,
          schema,
          brokenName(name),
        );
        models.set(name, { live, broken });
      }

      const outsidePurge = { deleteMany: async () => ({ deletedCount: 0 }) };
      const passGuard = { canActivate: () => true };
      const testing = await Test.createTestingModule({
        controllers: [AuthController],
        providers: [
          UserService,
          AuthService,
          { provide: getModelToken(User.name), useValue: users },
          MEMBER_GUARD_ACCOUNTS_PORT_PROVIDER,
          SIWE_NONCE_PORT_PROVIDER,
          TELEGRAM_AUTH_REPLAY_PORT_PROVIDER,
          MOBILE_AUTH_HANDOFF_PORT_PROVIDER,
          ...CLEANUP.map(({ name, model }) => ({
            provide: getModelToken(model.name),
            useValue: models.get(name)!.live,
          })),
          ...OUTSIDE_STEP_MODELS.map(({ name }) => ({
            provide: getModelToken(name),
            useValue: {},
          })),
          {
            provide: getModelToken(QuestTaskActivity.name),
            useValue: outsidePurge,
          },
          {
            provide: getModelToken(WithdrawMethod.name),
            useValue: outsidePurge,
          },
          {
            provide: StoredMediaService,
            useValue: { isStoredInFolder: () => false },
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
            provide: PdpaExportRetentionService,
            useValue: { purgeExportsForUser: async () => undefined },
          },
          { provide: JwtService, useValue: jwt },
          { provide: ConfigService, useValue: {} },
          { provide: AccountRegistrationService, useValue: {} },
          { provide: LegalDocumentService, useValue: {} },
          { provide: OtpService, useValue: {} },
          { provide: EmailService, useValue: {} },
          {
            provide: AnalyticsService,
            useValue: { capture: async () => undefined },
          },
          {
            provide: NotificationService,
            useValue: { dispatch: async () => undefined },
          },
          {
            provide: PdpaConsentService,
            useValue: { detachUserOnAccountDeletion: async () => 0 },
          },
        ],
      })
        .overrideGuard(AuthAdminGuard)
        .useValue(passGuard)
        .overrideGuard(RolesGuard)
        .useValue(passGuard)
        .overrideGuard(RateLimitGuard)
        .useValue(passGuard)
        .overrideGuard(TermsAcceptanceGuard)
        .useValue(passGuard)
        .compile();
      service = testing.get(UserService);
      app = testing.createNestApplication({ logger: false });
      app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
      await app.init();
    });

    beforeEach(async () => {
      jest.setSystemTime(NOW);
      resetSessionVersionCacheForTests();
      seedLateRows = false;
      jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation((message: unknown) => {
          errors.push(String(message));
        });
      for (const [name] of rows)
        await connection.collection(name).deleteMany({});
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    afterAll(async () => {
      jest.useRealTimers();
      await app?.close();
      if (connection?.readyState === 1) {
        await connection.dropDatabase();
        await connection.close();
      }
      expect(replay.unreplayed()).toEqual([]);
    });

    async function seedErasure(
      scheduledFor: Date,
      alreadyErased = false,
    ): Promise<void> {
      await connection.collection(USER_COLLECTION).insertMany([
        { _id: OTHER, username: 'Other member', deletion_scheduled_for: AFTER },
        {
          _id: MEMBER,
          username: 'Member to erase',
          deletion_scheduled_for: scheduledFor,
          ...(alreadyErased ? { anonymized_at: BEFORE } : {}),
        },
      ]);
      for (const [index, { name }] of CLEANUP.entries()) {
        const bucket = connection.collection(name);
        if (name === BEFORE_ONLY) {
          await bucket.insertMany([
            { _id: OTHER, user_id: MEMBER },
            { _id: MEMBER },
          ]);
        } else {
          await bucket.insertMany([
            { _id: fixtureId(index, 1), user_id: OTHER },
            { _id: fixtureId(index, 2), user_id: MEMBER.toHexString() },
            { _id: fixtureId(index, 3), user_id: MEMBER },
            { _id: fixtureId(index, 4), user_id: MEMBER },
          ]);
        }
      }
    }

    async function tokenFor(type: 'access' | 'refresh'): Promise<string> {
      return jwt.signAsync(
        {
          userId: MEMBER.toHexString(),
          firebaseId: 'fixture-login',
          session_version: 4,
          ...(type === 'refresh' ? { typ: 'refresh' } : {}),
        },
        { secret: process.env.JWT_SECRET, expiresIn: '1h' },
      );
    }

    function failPurge(name: string, pass: 'first' | 'second'): void {
      const { live, broken } = models.get(name)!;
      const deleteOnLive = live.deleteMany.bind(live);
      const deleteMany = jest.spyOn(live, 'deleteMany');
      if (pass === 'second') deleteMany.mockImplementationOnce(deleteOnLive);
      deleteMany.mockImplementationOnce((filter) => broken.deleteMany(filter));
    }

    async function purgeDueAccountDeletions(): Promise<number> {
      const spies = (['log', 'warn'] as const).map((level) =>
        jest.spyOn(Logger.prototype, level).mockImplementation((message) => {
          logs.push(`${level}: ${String(message)}`);
        }),
      );
      try {
        return await service.purgeDueAccountDeletions(NOW);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    }

    it('01-erases-notification-push-and-export-rows-and-sweeps-late-writes', async () => {
      await seedErasure(NOW);
      seedLateRows = true;
      await replay(
        '01-erases-notification-push-and-export-rows-and-sweeps-late-writes',
        { method: 'purgeDueAccountDeletions', now: NOW },
        async () => {
          const count = await purgeDueAccountDeletions();
          expect(count).toBe(1);
          return count;
        },
      );
      for (const { name } of DOUBLE_PURGES) {
        expect(
          await connection.collection(name).countDocuments({ user_id: MEMBER }),
        ).toBe(0);
      }
    });

    for (const [name, scheduledFor, alreadyErased] of [
      ['02-future-deletion-leaves-rows', AFTER, false],
      ['03-anonymized-account-is-not-erased-again', BEFORE, true],
    ] as const) {
      it(name, async () => {
        await seedErasure(scheduledFor, alreadyErased);
        await replay(
          name,
          { method: 'purgeDueAccountDeletions', now: NOW },
          purgeDueAccountDeletions,
        );
      });
    }

    for (const { name: collection } of CLEANUP) {
      const name = `first-${collection}-failure-defers-erasure`;
      it(name, async () => {
        await seedErasure(BEFORE);
        failPurge(collection, 'first');
        await replay(
          name,
          { method: 'purgeDueAccountDeletions', now: NOW },
          async () => {
            const count = await purgeDueAccountDeletions();
            expect(count).toBe(0);
            expect(errors).toContainEqual(
              expect.stringMatching(/purge failed .*retrying next run/),
            );
            return count;
          },
        );
      });
    }

    for (const { name: collection } of DOUBLE_PURGES) {
      const name = `second-${collection}-failure-keeps-erasure-and-continues`;
      it(name, async () => {
        await seedErasure(BEFORE);
        seedLateRows = true;
        failPurge(collection, 'second');
        await replay(
          name,
          { method: 'purgeDueAccountDeletions', now: NOW },
          async () => {
            const count = await purgeDueAccountDeletions();
            expect(count).toBe(1);
            expect(errors).toContainEqual(
              expect.stringMatching(/[Ss]econd .*purge failed/),
            );
            return count;
          },
        );
        for (const { name: other } of DOUBLE_PURGES) {
          expect(
            await connection
              .collection(other)
              .countDocuments({ user_id: MEMBER }),
          ).toBe(other === collection ? 1 : 0);
        }
      });
    }

    it('04-search-is-case-insensitive-literal-and-unanchored', async () => {
      await connection.collection(USER_COLLECTION).insertMany([
        { _id: OTHER, username: 'before AxB after' },
        { _id: MEMBER, username: 'before A.B after' },
        { _id: fixtureId(30, 1), address: 'Street a.b East' },
        { _id: fixtureId(30, 2), mobile: 'local a.b extension' },
        { _id: fixtureId(30, 3), email: 'legacy-a.b-text' },
      ]);
      const search = '  a.b  ';
      await replay(
        '04-search-is-case-insensitive-literal-and-unanchored',
        { method: 'findAll', page: 1, limit: 1, search },
        async () => {
          const result = await commands.concurrently(() =>
            service.findAll(1, 1, search),
          );
          expect(result.pagination.total).toBe(4);
          expect(String(result.data[0]?._id)).toBe(MEMBER.toHexString());
          return result;
        },
      );
    });

    const authSteps = [
      {
        name: '05-sign-in-bytes',
        route: 'log-in',
        status: 201,
        body: async () => ({ country: 'TH' }),
        bearer: async () => 'fixture-provider-assertion',
      },
      {
        name: '06-refresh-bytes',
        route: 'refresh',
        status: 201,
        body: async () => ({ refresh_token: await tokenFor('refresh') }),
      },
      {
        name: '07-sign-out-everywhere-bytes',
        route: 'sign-out-everywhere',
        status: 201,
        bearer: () => tokenFor('access'),
      },
    ];

    for (const { name, route, status, body, bearer } of authSteps) {
      it(name, async () => {
        await connection.collection(USER_COLLECTION).insertOne({
          _id: MEMBER,
          id_firebase: 'fixture-login',
          username: 'Fixture member',
          country: 'TH',
          market: 'TH',
          session_version: 4,
          createdAt: BEFORE,
        });
        const url = `/auth/${route}`;
        await replay(name, { method: 'POST', path: url }, async () => {
          const call = request(app.getHttpServer()).post(url);
          if (bearer) call.set('Authorization', `Bearer ${await bearer()}`);
          if (body) call.send(await body());
          const response = await call;
          expect(response.status).toBe(status);
          // Compare the actual HTTP bytes, including key order and the full
          // signed values. Only the digest of the synthetic response is stored.
          return {
            status: response.status,
            contentType: response.headers['content-type'],
            sha256: createHash('sha256')
              .update(response.text, 'utf8')
              .digest('hex'),
            byteLength: Buffer.byteLength(response.text),
          };
        });
      });
    }
  },
);
