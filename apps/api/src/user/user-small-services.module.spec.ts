import 'reflect-metadata';
import type { Provider } from '@nestjs/common';
import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { GoGoPassBillingEvent } from 'src/customer-billing/schemas/gogopass-billing-ledger.schema';
import { GoGoPassEnrollmentPermit } from 'src/customer-billing/schemas/gogopass-enrollment-permit.schema';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { NotificationDelivery } from 'src/notification/schemas/notification-delivery.schema';
import { NotificationPreference } from 'src/notification/schemas/notification-preference.schema';
import { PushDevice } from 'src/notification/schemas/push-device.schema';
import { PushOutbox } from 'src/notification/schemas/push-outbox.schema';
import { DataExportClaim } from 'src/pdpa/schemas/data-export-claim.schema';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';

import { MongoGoGoPassAccountLifecycleAdapter } from './gogopass-account-lifecycle.mongo.adapter';
import { GoGoPassAccountLifecyclePort } from './gogopass-account-lifecycle.port';
import { PostgresGoGoPassAccountLifecycleAdapter } from './gogopass-account-lifecycle.postgres.adapter';
import {
  MongoMyCashbackClaimAdapter,
  MYCASHBACK_CLAIM_PORT_PROVIDER,
} from './mycashback-claim.mongo.adapter';
import { MyCashbackClaimPort } from './mycashback-claim.port';
import { PostgresMyCashbackClaimAdapter } from './mycashback-claim.postgres.adapter';
import { MyCashbackClaimOtp } from './schemas/mycashback-claim-otp.schema';
import { UserIdentity } from './schemas/user-identity.schema';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { User } from './schemas/user.schema';
import {
  MongoUserAccountAdapter,
  USER_ACCOUNT_PORT_PROVIDER,
} from './user-account.mongo.adapter';
import { UserAccountPort } from './user-account.port';
import { PostgresUserAccountAdapter } from './user-account.postgres.adapter';
import { MongoUserErasureAdapter } from './user-erasure.mongo.adapter';
import { UserErasurePort } from './user-erasure.port';
import { PostgresUserErasureAdapter } from './user-erasure.postgres.adapter';
import { MongoUserIdentityAdapter } from './user-identity.mongo.adapter';
import { UserIdentityPort } from './user-identity.port';
import { PostgresUserIdentityAdapter } from './user-identity.postgres.adapter';
import { UserModule } from './user.module';

/**
 * The tokens a class asks for in its constructor, in parameter order. Nest
 * lists them last parameter first (the parameter decorators run in that
 * order), so the list is sorted by `index`. Compared as stored, a pair that
 * was exchanged would read as the right one and the right one as wrong.
 */
const injectedTokensOf = (cls: unknown): unknown[] =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, cls) ?? []) as {
      index: number;
      param: unknown;
    }[]
  )
    .slice()
    .sort((a, b) => a.index - b.index)
    .map((dep) => dep.param);

function collectPortProviders(
  providers: Provider[],
  portToken: unknown,
  mongoAdapter: unknown,
): Provider[] {
  return providers.filter(
    (provider) =>
      provider === mongoAdapter ||
      (typeof provider === 'object' &&
        'provide' in provider &&
        provider.provide === portToken),
  );
}

describe('UserModule small-service ports', () => {
  it('provides the identity, account, erasure, GoGoPass lifecycle and MyCashback claim ports', () => {
    const imports =
      (Reflect.getMetadata(MODULE_METADATA.IMPORTS, UserModule) as unknown[]) ??
      [];
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      UserModule,
    ) as unknown[];

    expect(imports).toContain(DataAccessModule);
    expect(providers).toContain(USER_ACCOUNT_PORT_PROVIDER);
    for (const token of [
      UserIdentityPort,
      UserErasurePort,
      GoGoPassAccountLifecyclePort,
      MyCashbackClaimPort,
    ]) {
      expect(providers).toEqual(
        expect.arrayContaining([expect.objectContaining({ provide: token })]),
      );
    }
  });

  it.each([
    {
      name: 'GoGoPassAccountLifecyclePort',
      token: GoGoPassAccountLifecyclePort,
      mongoAdapter: MongoGoGoPassAccountLifecycleAdapter,
      postgresAdapter: PostgresGoGoPassAccountLifecycleAdapter,
    },
    {
      name: 'UserIdentityPort',
      token: UserIdentityPort,
      mongoAdapter: MongoUserIdentityAdapter,
      postgresAdapter: PostgresUserIdentityAdapter,
    },
    {
      name: 'UserErasurePort',
      token: UserErasurePort,
      mongoAdapter: MongoUserErasureAdapter,
      postgresAdapter: PostgresUserErasureAdapter,
    },
    {
      name: 'UserAccountPort',
      token: UserAccountPort,
      mongoAdapter: MongoUserAccountAdapter,
      postgresAdapter: PostgresUserAccountAdapter,
    },
    {
      name: 'MyCashbackClaimPort',
      token: MyCashbackClaimPort,
      mongoAdapter: MongoMyCashbackClaimAdapter,
      postgresAdapter: PostgresMyCashbackClaimAdapter,
    },
  ])(
    'switches $name between Mongo and Postgres based on DATA_STORE and fails closed without POSTGRES_POOL',
    async ({ token, mongoAdapter, postgresAdapter }) => {
      const providers =
        (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, UserModule) as
          Provider[] | undefined) ?? [];
      const portProviders = collectPortProviders(
        providers,
        token,
        mongoAdapter,
      );
      const modelProviders = [
        Membership.name,
        GoGoPassEnrollmentPermit.name,
        GoGoPassBillingEvent.name,
        UserIdentity.name,
        QuestTaskActivity.name,
        WithdrawMethod.name,
        DataExportClaim.name,
        NotificationDelivery.name,
        PushDevice.name,
        NotificationPreference.name,
        PushOutbox.name,
        MyCashbackClaimOtp.name,
        User.name,
        UserMyCashback.name,
      ].map((name) => ({
        provide: getModelToken(name),
        useValue: {},
      }));

      const originalDataStore = process.env.DATA_STORE;
      const originalPostgresUrl = process.env.POSTGRES_URL;
      try {
        delete process.env.DATA_STORE;
        const mongoRef = await Test.createTestingModule({
          providers: [...portProviders, ...modelProviders],
        }).compile();
        expect(mongoRef.get(token)).toBeInstanceOf(mongoAdapter);

        process.env.DATA_STORE = 'postgres';
        process.env.POSTGRES_URL = [
          'postgresql://test_user',
          ':test_password',
          '@localhost:5432/test_db?sslmode=require',
        ].join('');
        const pgRef = await Test.createTestingModule({
          providers: [
            ...portProviders,
            ...modelProviders,
            {
              provide: POSTGRES_POOL,
              useValue: { query: jest.fn() } as unknown as Pool,
            },
          ],
        }).compile();
        expect(pgRef.get(token)).toBeInstanceOf(postgresAdapter);

        await expect(
          Test.createTestingModule({
            providers: [...portProviders, ...modelProviders],
          }).compile(),
        ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
      } finally {
        if (originalDataStore === undefined) delete process.env.DATA_STORE;
        else process.env.DATA_STORE = originalDataStore;
        if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
        else process.env.POSTGRES_URL = originalPostgresUrl;
      }
    },
  );

  // #7943 review L1: every contract builds the MyCashback claim adapter by
  // hand, so only Nest's own injection sees a crossed or repeated model
  // token. The adapter takes the code model, then the member model, then
  // the MyCashback account model.
  it('keeps MongoMyCashbackClaimAdapter injecting code, member and account models in order', () => {
    expect(MYCASHBACK_CLAIM_PORT_PROVIDER).toEqual({
      provide: MyCashbackClaimPort,
      useClass: MongoMyCashbackClaimAdapter,
    });
    expect(injectedTokensOf(MongoMyCashbackClaimAdapter)).toEqual([
      getModelToken(MyCashbackClaimOtp.name),
      getModelToken(User.name),
      getModelToken(UserMyCashback.name),
    ]);
  });
});
