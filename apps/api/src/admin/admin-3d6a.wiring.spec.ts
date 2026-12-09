import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import type { Pool } from 'pg';

import { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { FavoriteOffer } from 'src/offer/schemas/favorite-offer.schema';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Point } from 'src/point/schemas/point.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import { AdminModule } from './admin.module';
import {
  ADMIN_LOOKUP_PORT_PROVIDER,
  MongoAdminLookupAdapter,
} from './lookup/admin-lookup.mongo.adapter';
import { AdminLookupPort } from './lookup/admin-lookup.port';
import { PostgresAdminLookupAdapter } from './lookup/admin-lookup.postgres.adapter';
import {
  DASHBOARD_ENGAGEMENT_PORT_PROVIDER,
  MongoDashboardEngagementAdapter,
} from './dashboard/dashboard-engagement.mongo.adapter';
import { DashboardEngagementPort } from './dashboard/dashboard-engagement.port';
import { PostgresDashboardEngagementAdapter } from './dashboard/dashboard-engagement.postgres.adapter';
import {
  DASHBOARD_MEMBERS_PORT_PROVIDER,
  MongoDashboardMembersAdapter,
} from './dashboard/dashboard-members.mongo.adapter';
import { DashboardMembersPort } from './dashboard/dashboard-members.port';
import { PostgresDashboardMembersAdapter } from './dashboard/dashboard-members.postgres.adapter';
import {
  DASHBOARD_MONEY_PORT_PROVIDER,
  MongoDashboardMoneyAdapter,
} from './dashboard/dashboard-money.mongo.adapter';
import { DashboardMoneyPort } from './dashboard/dashboard-money.port';
import { PostgresDashboardMoneyAdapter } from './dashboard/dashboard-money.postgres.adapter';
import {
  MEMBER_ACTIVITY_PORT_PROVIDER,
  MongoMemberActivityAdapter,
} from './member-activity/member-activity.mongo.adapter';
import { MemberActivityPort } from './member-activity/member-activity.port';
import { PostgresMemberActivityAdapter } from './member-activity/member-activity.postgres.adapter';

const DUMMY_POOL = {} as Pool;
const DUMMY_MODEL = {} as Record<string, unknown>;

describe('Admin Wave 3D-6a Postgres DI wiring', () => {
  const prevDataStore = process.env.DATA_STORE;
  const prevPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (prevDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = prevDataStore;
    if (prevPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevPostgresUrl;
  });

  it('registers DataAccessModule and all five 3D-6a providers in AdminModule', () => {
    const imports =
      (Reflect.getMetadata('imports', AdminModule) as unknown[]) ?? [];
    const providers =
      (Reflect.getMetadata('providers', AdminModule) as unknown[]) ?? [];

    expect(imports).toContain(DataAccessModule);
    expect(providers).toContain(ADMIN_LOOKUP_PORT_PROVIDER);
    expect(providers).toContain(DASHBOARD_MEMBERS_PORT_PROVIDER);
    expect(providers).toContain(DASHBOARD_ENGAGEMENT_PORT_PROVIDER);
    expect(providers).toContain(MEMBER_ACTIVITY_PORT_PROVIDER);
    expect(providers).toContain(DASHBOARD_MONEY_PORT_PROVIDER);
  });

  const CASES = [
    {
      name: 'AdminLookupPort',
      token: AdminLookupPort,
      provider: ADMIN_LOOKUP_PORT_PROVIDER,
      mongoClass: MongoAdminLookupAdapter,
      postgresClass: PostgresAdminLookupAdapter,
      modelNames: [Conversion.name, Withdraw.name, MissionOrder.name],
    },
    {
      name: 'DashboardMembersPort',
      token: DashboardMembersPort,
      provider: DASHBOARD_MEMBERS_PORT_PROVIDER,
      mongoClass: MongoDashboardMembersAdapter,
      postgresClass: PostgresDashboardMembersAdapter,
      modelNames: [
        User.name,
        UserMyCashback.name,
        Deeplink.name,
        Conversion.name,
        Point.name,
        Withdraw.name,
      ],
    },
    {
      name: 'DashboardEngagementPort',
      token: DashboardEngagementPort,
      provider: DASHBOARD_ENGAGEMENT_PORT_PROVIDER,
      mongoClass: MongoDashboardEngagementAdapter,
      postgresClass: PostgresDashboardEngagementAdapter,
      modelNames: [
        Quest.name,
        Deeplink.name,
        Offer.name,
        FavoriteOffer.name,
        Point.name,
      ],
    },
    {
      name: 'MemberActivityPort',
      token: MemberActivityPort,
      provider: MEMBER_ACTIVITY_PORT_PROVIDER,
      mongoClass: MongoMemberActivityAdapter,
      postgresClass: PostgresMemberActivityAdapter,
      modelNames: [
        User.name,
        UserMyCashback.name,
        Withdraw.name,
        Conversion.name,
        WalletAdjustment.name,
        Point.name,
        FeeRate.name,
      ],
    },
    {
      name: 'DashboardMoneyPort',
      token: DashboardMoneyPort,
      provider: DASHBOARD_MONEY_PORT_PROVIDER,
      mongoClass: MongoDashboardMoneyAdapter,
      postgresClass: PostgresDashboardMoneyAdapter,
      modelNames: [Conversion.name, Withdraw.name, FeeRate.name],
    },
  ] as const;

  describe.each(CASES)(
    '$name',
    ({ token, provider, mongoClass, postgresClass, modelNames }) => {
      it('defaults to the Mongo adapter when DATA_STORE is unset', async () => {
        delete process.env.DATA_STORE;
        const mod = await Test.createTestingModule({
          providers: [
            provider,
            ...modelNames.map((m) => ({
              provide: getModelToken(m),
              useValue: DUMMY_MODEL,
            })),
          ],
        }).compile();

        expect(mod.get(token as never)).toBeInstanceOf(mongoClass);
        await mod.close();
      });

      it('wires the Postgres adapter without Mongoose models when DATA_STORE=postgres', async () => {
        process.env.DATA_STORE = 'postgres';
        process.env.POSTGRES_URL =
          'postgres://user:pass@localhost:5432/gogocash?sslmode=require';
        const mod = await Test.createTestingModule({
          providers: [
            provider,
            { provide: POSTGRES_POOL, useValue: DUMMY_POOL },
          ],
        }).compile();

        expect(mod.get(token as never)).toBeInstanceOf(postgresClass);
        await mod.close();
      });

      it('fails closed when DATA_STORE=postgres and POSTGRES_POOL is missing', async () => {
        process.env.DATA_STORE = 'postgres';
        process.env.POSTGRES_URL =
          'postgres://user:pass@localhost:5432/gogocash?sslmode=require';
        await expect(
          Test.createTestingModule({
            providers: [provider],
          }).compile(),
        ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
      });
    },
  );
});
