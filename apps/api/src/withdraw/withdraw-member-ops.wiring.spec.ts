import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AnalyticsService } from 'src/analytics/analytics.service';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  MongoTransactionAdapter,
  POSTGRES_POOL_MISSING_MESSAGE,
  TRANSACTION_PORT_PROVIDER,
} from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { EmailService } from 'src/email/email.service';
import { NotificationService } from 'src/notification/notification.service';
import { UserIdentity } from 'src/user/schemas/user-identity.schema';
import { User } from 'src/user/schemas/user.schema';
import { UserService } from 'src/user/user.service';

import {
  ADMIN_MEMBER_ERASURE_PORT_PROVIDER,
  MongoAdminMemberErasureAdapter,
} from './admin-member-erasure.mongo.adapter';
import { Types } from 'mongoose';
import { AdminMemberErasurePort } from './admin-member-erasure.port';
import { PostgresAdminMemberErasureAdapter } from './admin-member-erasure.postgres.adapter';
import { AdminMemberErasureService } from './admin-member-erasure.service';
import { UserContactOtp } from './schemas/user-contact-otp.schema';
import {
  MongoUserContactOtpAdapter,
  USER_CONTACT_OTP_PORT_PROVIDER,
} from './user-contact-otp.mongo.adapter';
import { UserContactOtpPort } from './user-contact-otp.port';
import { PostgresUserContactOtpAdapter } from './user-contact-otp.postgres.adapter';
import { UserContactOtpService } from './user-contact-otp.service';
import { WithdrawModule } from './withdraw.module';

type ProviderEntry = { provide?: unknown };

function withdrawModuleProviders(): unknown[] {
  return Reflect.getMetadata(MODULE_METADATA.PROVIDERS, WithdrawModule) ?? [];
}

function moduleProviderFor(token: unknown): ProviderEntry[] {
  return withdrawModuleProviders().filter(
    (entry): entry is ProviderEntry =>
      typeof entry === 'object' &&
      entry !== null &&
      (entry as ProviderEntry).provide === token,
  );
}

describe('WithdrawModule member contact OTP and erasure wiring (#6405)', () => {
  const VALID_POSTGRES_URL =
    'postgresql://test_user:test_password@db.example.test:5432/gogocash?sslmode=verify-full';
  const savedStore = process.env.DATA_STORE;
  const savedPostgresUrl = process.env.POSTGRES_URL;

  beforeEach(() => {
    delete process.env.DATA_STORE;
  });

  afterEach(() => {
    if (savedStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = savedStore;
    if (savedPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = savedPostgresUrl;
  });

  it('provides UserContactOtpPort, AdminMemberErasurePort, and TransactionPort in WithdrawModule', async () => {
    expect(USER_CONTACT_OTP_PORT_PROVIDER).toMatchObject({
      provide: UserContactOtpPort,
      useFactory: expect.any(Function),
    });
    expect(ADMIN_MEMBER_ERASURE_PORT_PROVIDER).toMatchObject({
      provide: AdminMemberErasurePort,
      useFactory: expect.any(Function),
    });
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = VALID_POSTGRES_URL;
    const pgRef = await Test.createTestingModule({
      providers: [
        USER_CONTACT_OTP_PORT_PROVIDER,
        { provide: POSTGRES_POOL, useValue: fakePool },
      ],
    }).compile();
    expect(pgRef.get(UserContactOtpPort)).toBeInstanceOf(
      PostgresUserContactOtpAdapter,
    );
    await pgRef.close();
    await expect(
      Test.createTestingModule({
        providers: [
          USER_CONTACT_OTP_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: null },
        ],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    delete process.env.DATA_STORE;
    const imports =
      Reflect.getMetadata(MODULE_METADATA.IMPORTS, WithdrawModule) ?? [];
    expect(imports).toContain(DataAccessModule);
    expect(withdrawModuleProviders()).toEqual(
      expect.arrayContaining([
        UserContactOtpService,
        USER_CONTACT_OTP_PORT_PROVIDER,
        AdminMemberErasureService,
        ADMIN_MEMBER_ERASURE_PORT_PROVIDER,
        TRANSACTION_PORT_PROVIDER,
      ]),
    );
    expect(moduleProviderFor(UserContactOtpPort)).toEqual([
      USER_CONTACT_OTP_PORT_PROVIDER,
    ]);
    expect(moduleProviderFor(AdminMemberErasurePort)).toEqual([
      ADMIN_MEMBER_ERASURE_PORT_PROVIDER,
    ]);
    expect(moduleProviderFor(TransactionPort)).toEqual([
      TRANSACTION_PORT_PROVIDER,
    ]);
  });

  it('UserContactOtpService and AdminMemberErasureService inject ports rather than Mongoose models or Connection', () => {
    expect(
      Reflect.getMetadata('design:paramtypes', UserContactOtpService),
    ).toEqual([
      UserContactOtpPort,
      EmailService,
      NotificationService,
      UserService,
    ]);
    expect(
      Reflect.getMetadata('design:paramtypes', AdminMemberErasureService),
    ).toEqual([
      AdminMemberErasurePort,
      TransactionPort,
      AdminActivityService,
      AnalyticsService,
    ]);
  });

  it('Nest resolves UserContactOtpService and AdminMemberErasureService with WithdrawModule Mongo adapters', async () => {
    const otpModel = { modelName: 'UserContactOtp' };
    const userModel = { modelName: 'User' };
    const identityModel = { modelName: 'UserIdentity' };
    const connection = { name: 'stand-in connection' };

    const moduleRef = await Test.createTestingModule({
      providers: [
        UserContactOtpService,
        AdminMemberErasureService,
        ...(moduleProviderFor(UserContactOtpPort) as never[]),
        ...(moduleProviderFor(AdminMemberErasurePort) as never[]),
        ...(moduleProviderFor(TransactionPort) as never[]),
        { provide: getModelToken(UserContactOtp.name), useValue: otpModel },
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: getModelToken(UserIdentity.name), useValue: identityModel },
        { provide: getConnectionToken(), useValue: connection },
        { provide: EmailService, useValue: {} },
        { provide: NotificationService, useValue: {} },
        { provide: UserService, useValue: {} },
        { provide: AdminActivityService, useValue: {} },
        { provide: AnalyticsService, useValue: {} },
      ],
    }).compile();

    const otpPort = moduleRef.get(UserContactOtpPort);
    const erasurePort = moduleRef.get(AdminMemberErasurePort);
    const txPort = moduleRef.get(TransactionPort);

    expect(otpPort).toBeInstanceOf(MongoUserContactOtpAdapter);
    expect(otpPort).toMatchObject({ otpModel, userModel, identityModel });

    expect(erasurePort).toBeInstanceOf(MongoAdminMemberErasureAdapter);
    expect(erasurePort).toMatchObject({ userModel });

    expect(txPort).toBeInstanceOf(MongoTransactionAdapter);
    expect(txPort).toMatchObject({ connection });

    const otpService = moduleRef.get(UserContactOtpService) as unknown as {
      store: unknown;
    };
    const erasureService = moduleRef.get(
      AdminMemberErasureService,
    ) as unknown as {
      erasureStore: unknown;
      transactions: unknown;
    };
    expect(otpService.store).toBe(otpPort);
    expect(erasureService.erasureStore).toBe(erasurePort);
    expect(erasureService.transactions).toBe(txPort);
  });

  it('switches AdminMemberErasurePort on DATA_STORE and fails closed without POSTGRES_POOL', async () => {
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;
    const build = (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          ...(moduleProviderFor(AdminMemberErasurePort) as never[]),
          { provide: POSTGRES_POOL, useValue: poolValue },
          { provide: getModelToken(User.name), useValue: {} },
        ],
      }).compile();

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = VALID_POSTGRES_URL;
    const pgRef = await build(fakePool);
    expect(pgRef.get(AdminMemberErasurePort)).toBeInstanceOf(
      PostgresAdminMemberErasureAdapter,
    );
    await pgRef.close();

    await expect(build(null)).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });

  it('MongoUserContactOtpAdapter rejects unknown OTP session objects that it did not read', async () => {
    const adapter = new MongoUserContactOtpAdapter(
      {} as never,
      {} as never,
      {} as never,
    );
    const foreignSession = {
      verified: false,
      otpHash: 'h',
      expiresAt: new Date(),
      attempts: 0,
    };
    await expect(
      adapter.recordFailedOtpAttempt(foreignSession),
    ).rejects.toThrow(TypeError);
    await expect(
      adapter.markOtpVerified(foreignSession, 'verified', new Date()),
    ).rejects.toThrow(TypeError);
  });

  it('MongoAdminMemberErasureAdapter maps 11000 inside TransactionPort.run to DuplicateKeyError and poisons the token', async () => {
    const session = {
      withTransaction: jest.fn(async (fn: () => Promise<void>) => fn()),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    const connection = { startSession: jest.fn().mockResolvedValue(session) };
    const dupError = Object.assign(new Error('E11000'), { code: 11000 });
    const userModel = {
      findOneAndUpdate: jest.fn().mockRejectedValue(dupError),
      updateMany: jest.fn(),
    };
    const txPort = new MongoTransactionAdapter(connection as never);
    const adapter = new MongoAdminMemberErasureAdapter(userModel as never);
    const id = new Types.ObjectId();
    const stamp = {
      deletion_requested_at: new Date(),
      deletion_scheduled_for: new Date(),
    };

    await expect(
      txPort.run(async (tx) => {
        try {
          await adapter.stampDeletionRequest(tx, id, stamp);
        } catch (err) {
          expect(err).toBeInstanceOf(DuplicateKeyError);
          // Token is now poisoned: a follow-up port call rejects immediately.
          await adapter.clearDeletionFollows(tx, id, id);
        }
      }),
    ).rejects.toBeInstanceOf(DuplicateKeyError);
    expect(userModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
  });
});
