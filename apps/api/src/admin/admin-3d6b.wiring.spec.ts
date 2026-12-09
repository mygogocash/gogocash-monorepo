import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { TrackingTap } from 'src/tracking-tap/schemas/tracking-tap.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import { AdminModule } from './admin.module';
import {
  MEMBER_SUMMARY_PORT_PROVIDER,
  MongoMemberSummaryAdapter,
} from './member-summary/member-summary.mongo.adapter';
import { MemberSummaryPort } from './member-summary/member-summary.port';
import { PostgresMemberSummaryAdapter } from './member-summary/member-summary.postgres.adapter';
import { MemberSummaryService } from './member-summary/member-summary.service';
import { AdminNotificationModule } from './notifications/admin-notification.module';
import {
  ADMIN_NOTIFICATION_PORT_PROVIDER,
  MongoAdminNotificationAdapter,
} from './notifications/admin-notification.mongo.adapter';
import { AdminNotificationPort } from './notifications/admin-notification.port';
import { PostgresAdminNotificationAdapter } from './notifications/admin-notification.postgres.adapter';
import { AdminNotificationService } from './notifications/admin-notification.service';
import { AdminNotificationRead } from './notifications/schemas/admin-notification-read.schema';
import {
  MongoUniversalSearchAdapter,
  UNIVERSAL_SEARCH_PORT_PROVIDER,
} from './universal-search/universal-search.mongo.adapter';
import { UniversalSearchPort } from './universal-search/universal-search.port';
import { PostgresUniversalSearchAdapter } from './universal-search/universal-search.postgres.adapter';
import { UniversalSearchService } from './universal-search/universal-search.service';
import { WalletAdjustment } from './wallets/schemas/wallet-adjustment.schema';

function injectedTokensOf(cls: unknown): unknown[] {
  const paramTypes = (Reflect.getMetadata('design:paramtypes', cls as object) ??
    []) as unknown[];
  const declared = (Reflect.getMetadata(
    SELF_DECLARED_DEPS_METADATA,
    cls as object,
  ) ?? []) as Array<{ index: number; param: unknown }>;
  return [...paramTypes, ...declared.map((entry) => entry.param)];
}

describe('Wave 3D-6b admin read-ops wiring', () => {
  it('registers DataAccessModule and switching FactoryProviders on AdminModule and AdminNotificationModule', () => {
    const adminImports = (Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      AdminModule,
    ) ?? []) as unknown[];
    const adminProviders = (Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminModule,
    ) ?? []) as unknown[];
    expect(adminImports).toContain(DataAccessModule);
    expect(adminImports).toContain(AdminNotificationModule);
    expect(adminProviders).toEqual(
      expect.arrayContaining([
        MEMBER_SUMMARY_PORT_PROVIDER,
        UNIVERSAL_SEARCH_PORT_PROVIDER,
      ]),
    );

    const notifImports = (Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      AdminNotificationModule,
    ) ?? []) as unknown[];
    const notifProviders = (Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminNotificationModule,
    ) ?? []) as unknown[];
    expect(notifImports).toContain(DataAccessModule);
    expect(notifProviders).toContain(ADMIN_NOTIFICATION_PORT_PROVIDER);

    expect(injectedTokensOf(MemberSummaryService)).toContain(MemberSummaryPort);
    expect(injectedTokensOf(UniversalSearchService)).toContain(
      UniversalSearchPort,
    );
    expect(injectedTokensOf(AdminNotificationService)).toContain(
      AdminNotificationPort,
    );
  });

  it('switches MemberSummaryPort, UniversalSearchPort, and AdminNotificationPort on DATA_STORE and fails closed without POSTGRES_POOL', async () => {
    const originalDataStore = process.env.DATA_STORE;
    const originalPostgresUrl = process.env.POSTGRES_URL;
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;

    const modelTokens = [
      Conversion.name,
      Withdraw.name,
      MissionOrder.name,
      TrackingTap.name,
      WalletAdjustment.name,
      Offer.name,
      User.name,
      AdminNotificationRead.name,
      Deeplink.name,
    ].map((name) => ({
      provide: getModelToken(name),
      useValue: { name },
    }));

    try {
      delete process.env.DATA_STORE;
      delete process.env.POSTGRES_URL;

      const mongoRef = await Test.createTestingModule({
        providers: [
          ...modelTokens,
          MEMBER_SUMMARY_PORT_PROVIDER,
          UNIVERSAL_SEARCH_PORT_PROVIDER,
          ADMIN_NOTIFICATION_PORT_PROVIDER,
        ],
      }).compile();
      expect(mongoRef.get(MemberSummaryPort)).toBeInstanceOf(
        MongoMemberSummaryAdapter,
      );
      expect(mongoRef.get(UniversalSearchPort)).toBeInstanceOf(
        MongoUniversalSearchAdapter,
      );
      expect(mongoRef.get(AdminNotificationPort)).toBeInstanceOf(
        MongoAdminNotificationAdapter,
      );

      for (const provider of [
        MEMBER_SUMMARY_PORT_PROVIDER,
        UNIVERSAL_SEARCH_PORT_PROVIDER,
        ADMIN_NOTIFICATION_PORT_PROVIDER,
      ]) {
        await expect(
          Test.createTestingModule({ providers: [provider] }).compile(),
        ).rejects.toThrow(/Mongoose models are required/i);
      }

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://user:pass@localhost:5432/gogocash_test?sslmode=require';

      const pgRef = await Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: fakePool },
          MEMBER_SUMMARY_PORT_PROVIDER,
          UNIVERSAL_SEARCH_PORT_PROVIDER,
          ADMIN_NOTIFICATION_PORT_PROVIDER,
        ],
      }).compile();
      expect(pgRef.get(MemberSummaryPort)).toBeInstanceOf(
        PostgresMemberSummaryAdapter,
      );
      expect(pgRef.get(UniversalSearchPort)).toBeInstanceOf(
        PostgresUniversalSearchAdapter,
      );
      expect(pgRef.get(AdminNotificationPort)).toBeInstanceOf(
        PostgresAdminNotificationAdapter,
      );

      for (const provider of [
        MEMBER_SUMMARY_PORT_PROVIDER,
        UNIVERSAL_SEARCH_PORT_PROVIDER,
        ADMIN_NOTIFICATION_PORT_PROVIDER,
      ]) {
        await expect(
          Test.createTestingModule({
            providers: [{ provide: POSTGRES_POOL, useValue: null }, provider],
          }).compile(),
        ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
      }
    } finally {
      if (originalDataStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = originalDataStore;
      if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = originalPostgresUrl;
    }
  });
});
