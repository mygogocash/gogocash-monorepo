import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import { Brand } from 'src/brand/schemas/brand.schema';
import { BrandRoute } from 'src/brand/schemas/brand-route.schema';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Offer } from 'src/offer/schemas/offer.schema';

import { AdminActivityModule } from './activity/admin-activity.module';
import {
  ADMIN_ACTIVITY_PORT_PROVIDER,
  MongoAdminActivityAdapter,
} from './activity/admin-activity.mongo.adapter';
import { AdminActivityPort } from './activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from './activity/admin-activity.postgres.adapter';
import { AdminActivityEvent } from './activity/schemas/admin-activity-event.schema';
import { BrandGroupingModule } from './brand-grouping/brand-grouping.module';
import {
  BRAND_GROUPING_PORT_PROVIDER,
  MongoBrandGroupingAdapter,
} from './brand-grouping/brand-grouping.mongo.adapter';
import { BrandGroupingPort } from './brand-grouping/brand-grouping.port';
import { PostgresBrandGroupingAdapter } from './brand-grouping/brand-grouping.postgres.adapter';
import { BrandGrouping } from './brand-grouping/brand-grouping.schema';
import {
  BRAND_JOIN_PORT_PROVIDER,
  MongoBrandJoinAdapter,
} from './brand-grouping/brand-join.mongo.adapter';
import { BrandJoinPort } from './brand-grouping/brand-join.port';
import { PostgresBrandJoinAdapter } from './brand-grouping/brand-join.postgres.adapter';
import { BrandJoin } from './brand-grouping/brand-join.schema';
import { AdminRoleModule } from './roles/admin-role.module';
import { AdminRoleRecord } from './roles/admin-role.schema';
import {
  ADMIN_ROLES_PORT_PROVIDER,
  MongoAdminRolesAdapter,
} from './roles/admin-roles.mongo.adapter';
import { AdminRolesPort } from './roles/admin-roles.port';
import { PostgresAdminRolesAdapter } from './roles/admin-roles.postgres.adapter';
import { AdminRegion } from './scope/admin-region.schema';
import { AdminScopeModule } from './scope/admin-scope.module';
import {
  ADMIN_SCOPE_PORT_PROVIDER,
  MongoAdminScopeAdapter,
} from './scope/admin-scope.mongo.adapter';
import { AdminScopePort } from './scope/admin-scope.port';
import { PostgresAdminScopeAdapter } from './scope/admin-scope.postgres.adapter';
import { UserAdmin } from './user-admin/schemas/user-admin.schema';

const fakePool = {
  query: jest.fn(),
  connect: jest.fn(),
  end: jest.fn(),
} as unknown as Pool;

const WIRING_CASES = [
  {
    name: 'AdminActivityPort',
    moduleCls: AdminActivityModule,
    provider: ADMIN_ACTIVITY_PORT_PROVIDER,
    portToken: AdminActivityPort,
    mongoCls: MongoAdminActivityAdapter,
    pgCls: PostgresAdminActivityAdapter,
    modelTokens: [AdminActivityEvent.name],
  },
  {
    name: 'AdminRolesPort',
    moduleCls: AdminRoleModule,
    provider: ADMIN_ROLES_PORT_PROVIDER,
    portToken: AdminRolesPort,
    mongoCls: MongoAdminRolesAdapter,
    pgCls: PostgresAdminRolesAdapter,
    modelTokens: [AdminRoleRecord.name, UserAdmin.name],
  },
  {
    name: 'AdminScopePort',
    moduleCls: AdminScopeModule,
    provider: ADMIN_SCOPE_PORT_PROVIDER,
    portToken: AdminScopePort,
    mongoCls: MongoAdminScopeAdapter,
    pgCls: PostgresAdminScopeAdapter,
    modelTokens: [AdminRegion.name, UserAdmin.name],
  },
  {
    name: 'BrandGroupingPort',
    moduleCls: BrandGroupingModule,
    provider: BRAND_GROUPING_PORT_PROVIDER,
    portToken: BrandGroupingPort,
    mongoCls: MongoBrandGroupingAdapter,
    pgCls: PostgresBrandGroupingAdapter,
    modelTokens: [Offer.name, Brand.name, BrandGrouping.name, BrandRoute.name],
  },
  {
    name: 'BrandJoinPort',
    moduleCls: BrandGroupingModule,
    provider: BRAND_JOIN_PORT_PROVIDER,
    portToken: BrandJoinPort,
    mongoCls: MongoBrandJoinAdapter,
    pgCls: PostgresBrandJoinAdapter,
    modelTokens: [Offer.name, Brand.name, BrandJoin.name, BrandRoute.name],
  },
] as const;

describe('Admin Batch 2 submodules DATA_STORE switching & wiring', () => {
  const prevStore = process.env.DATA_STORE;
  const prevUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (prevStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = prevStore;
    if (prevUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevUrl;
  });

  it.each(WIRING_CASES)(
    '$name owns DataAccessModule import, defaults to Mongo, switches to Postgres on DATA_STORE=postgres, and fails closed without POSTGRES_POOL',
    async ({
      moduleCls,
      provider,
      portToken,
      mongoCls,
      pgCls,
      modelTokens,
    }) => {
      const imports =
        (Reflect.getMetadata(MODULE_METADATA.IMPORTS, moduleCls) as
          unknown[] | undefined) ?? [];
      expect(imports).toContain(DataAccessModule);

      delete process.env.DATA_STORE;
      delete process.env.POSTGRES_URL;
      const mongoRef = await Test.createTestingModule({
        providers: [
          provider,
          ...modelTokens.map((token) => ({
            provide: getModelToken(token),
            useValue: {},
          })),
        ],
      }).compile();
      try {
        expect(mongoRef.get(portToken)).toBeInstanceOf(mongoCls);
      } finally {
        await mongoRef.close();
      }

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgres://postgres:postgres@127.0.0.1:5432/gogocash?sslmode=require';
      const pgRef = await Test.createTestingModule({
        providers: [provider, { provide: POSTGRES_POOL, useValue: fakePool }],
      }).compile();
      try {
        expect(pgRef.get(portToken)).toBeInstanceOf(pgCls);
      } finally {
        await pgRef.close();
      }

      await expect(
        Test.createTestingModule({
          providers: [provider],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    },
  );
});
