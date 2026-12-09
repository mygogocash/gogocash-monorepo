import { MODULE_METADATA } from '@nestjs/common/constants';
import type { Abstract, Provider, Type } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { InvolveShop } from 'src/involve-xtra/schemas/involve-shop.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Point } from 'src/point/schemas/point.schema';
import { RatingModule } from 'src/rating/rating.module';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';

import {
  ADMIN_INVITE_PORT_PROVIDER,
  MongoAdminInviteAdapter,
} from './admin-invite.mongo.adapter';
import { AdminInvitePort } from './admin-invite.port';
import { PostgresAdminInviteAdapter } from './admin-invite.postgres.adapter';
import { AdminModule } from './admin.module';
import {
  CREDIT_SCORES_PORT_PROVIDER,
  MongoCreditScoresAdapter,
} from './credit-scores/credit-scores.mongo.adapter';
import { CreditScoresPort } from './credit-scores/credit-scores.port';
import { PostgresCreditScoresAdapter } from './credit-scores/credit-scores.postgres.adapter';
import { CreditScoreAudit } from './credit-scores/schemas/credit-score-audit.schema';
import { CreditScoreConfig } from './credit-scores/schemas/credit-score-config.schema';
import {
  MEMBER_MERGE_WRITE_PORT_PROVIDER,
  MongoMemberMergeWriteAdapter,
} from './member-merge/member-merge-write.mongo.adapter';
import { MemberMergeWritePort } from './member-merge/member-merge-write.port';
import { PostgresMemberMergeWriteAdapter } from './member-merge/member-merge-write.postgres.adapter';
import {
  MEMBER_MERGE_PORT_PROVIDER,
  MongoMemberMergeAdapter,
} from './member-merge/member-merge.mongo.adapter';
import { MemberMergePort } from './member-merge/member-merge.port';
import { PostgresMemberMergeAdapter } from './member-merge/member-merge.postgres.adapter';
import { MemberMerge } from './member-merge/schemas/member-merge.schema';
import { MembershipTier } from './membership/schemas/membership-tier.schema';
import { Membership } from './membership/schemas/membership.schema';
import { AdminInviteState } from './schemas/admin-invite-state.schema';
import { AdminToken } from './schemas/admin-token.schema';
import {
  ADMIN_SESSION_PORT_PROVIDER,
  MongoAdminSessionAdapter,
} from './session/admin-session.mongo.adapter';
import { AdminSessionPort } from './session/admin-session.port';
import { PostgresAdminSessionAdapter } from './session/admin-session.postgres.adapter';
import { AdminRefreshChain } from './session/schemas/admin-refresh-chain.schema';
import { ShopLink } from './shop-links/schemas/shop-link.schema';
import {
  MongoShopLinksAdapter,
  SHOP_LINKS_PORT_PROVIDER,
} from './shop-links/shop-links.mongo.adapter';
import { ShopLinksPort } from './shop-links/shop-links.port';
import { PostgresShopLinksAdapter } from './shop-links/shop-links.postgres.adapter';
import { UserAdmin } from './user-admin/schemas/user-admin.schema';

type PortCase = Readonly<{
  name: string;
  hostModule: Type<unknown>;
  port: Abstract<unknown>;
  provider: Provider;
  mongoAdapter: Type<unknown>;
  postgresAdapter: Type<unknown>;
  modelNames: readonly string[];
}>;

const PORT_CASES: readonly PortCase[] = [
  {
    name: 'AdminSessionPort',
    hostModule: AdminModule,
    port: AdminSessionPort,
    provider: ADMIN_SESSION_PORT_PROVIDER,
    mongoAdapter: MongoAdminSessionAdapter,
    postgresAdapter: PostgresAdminSessionAdapter,
    modelNames: [UserAdmin.name, AdminRefreshChain.name],
  },
  {
    name: 'AdminInvitePort',
    hostModule: AdminModule,
    port: AdminInvitePort,
    provider: ADMIN_INVITE_PORT_PROVIDER,
    mongoAdapter: MongoAdminInviteAdapter,
    postgresAdapter: PostgresAdminInviteAdapter,
    modelNames: [UserAdmin.name, AdminToken.name, AdminInviteState.name],
  },
  {
    name: 'CreditScoresPort',
    hostModule: RatingModule,
    port: CreditScoresPort,
    provider: CREDIT_SCORES_PORT_PROVIDER,
    mongoAdapter: MongoCreditScoresAdapter,
    postgresAdapter: PostgresCreditScoresAdapter,
    modelNames: [
      User.name,
      CreditScoreConfig.name,
      CreditScoreAudit.name,
      Conversion.name,
      Membership.name,
    ],
  },
  {
    name: 'MemberMergePort',
    hostModule: AdminModule,
    port: MemberMergePort,
    provider: MEMBER_MERGE_PORT_PROVIDER,
    mongoAdapter: MongoMemberMergeAdapter,
    postgresAdapter: PostgresMemberMergeAdapter,
    modelNames: [
      User.name,
      Withdraw.name,
      WithdrawMethod.name,
      Conversion.name,
      Point.name,
      Membership.name,
      MembershipTier.name,
      UserAdmin.name,
    ],
  },
  {
    name: 'MemberMergeWritePort',
    hostModule: AdminModule,
    port: MemberMergeWritePort,
    provider: MEMBER_MERGE_WRITE_PORT_PROVIDER,
    mongoAdapter: MongoMemberMergeWriteAdapter,
    postgresAdapter: PostgresMemberMergeWriteAdapter,
    modelNames: [User.name, MemberMerge.name, Withdraw.name, Membership.name],
  },
  {
    name: 'ShopLinksPort',
    hostModule: AdminModule,
    port: ShopLinksPort,
    provider: SHOP_LINKS_PORT_PROVIDER,
    mongoAdapter: MongoShopLinksAdapter,
    postgresAdapter: PostgresShopLinksAdapter,
    modelNames: [ShopLink.name, Offer.name, Conversion.name, InvolveShop.name],
  },
];

describe('Wave 3D-1 admin port wiring (DataAccessModule + DATA_STORE switch)', () => {
  it.each(PORT_CASES)(
    '$name host module imports DataAccessModule and registers its provider',
    ({ hostModule, provider }) => {
      const imports = Reflect.getMetadata(
        MODULE_METADATA.IMPORTS,
        hostModule,
      ) as unknown[];
      const providers = Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        hostModule,
      ) as unknown[];

      expect(imports).toEqual(expect.arrayContaining([DataAccessModule]));
      expect(providers).toEqual(expect.arrayContaining([provider]));
    },
  );

  it.each(PORT_CASES)(
    '$name defaults to Mongo, switches to Postgres on DATA_STORE=postgres, and fails closed without POSTGRES_POOL',
    async ({ port, provider, mongoAdapter, postgresAdapter, modelNames }) => {
      const originalDataStore = process.env.DATA_STORE;
      const originalPostgresUrl = process.env.POSTGRES_URL;
      try {
        delete process.env.DATA_STORE;
        delete process.env.POSTGRES_URL;

        const mongoRef = await Test.createTestingModule({
          providers: [
            ...modelNames.map((name) => ({
              provide: getModelToken(name),
              useValue: { name },
            })),
            provider,
          ],
        }).compile();
        expect(mongoRef.get(port)).toBeInstanceOf(mongoAdapter);

        await expect(
          Test.createTestingModule({
            providers: [provider],
          }).compile(),
        ).rejects.toThrow(/Mongoose models are required/i);

        const fakePool = {
          query: jest.fn(),
          connect: jest.fn(),
          end: jest.fn(),
        } as unknown as Pool;
        process.env.DATA_STORE = 'postgres';
        process.env.POSTGRES_URL =
          'postgresql://user:pass@localhost:5432/gogocash_test?sslmode=require';

        const pgRef = await Test.createTestingModule({
          providers: [{ provide: POSTGRES_POOL, useValue: fakePool }, provider],
        }).compile();
        expect(pgRef.get(port)).toBeInstanceOf(postgresAdapter);

        await expect(
          Test.createTestingModule({
            providers: [{ provide: POSTGRES_POOL, useValue: null }, provider],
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
});
