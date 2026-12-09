import { Global, Module } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { AccesstradeAffiliateProvider } from 'src/accesstrade/accesstrade.provider';
import { ImpactAffiliateProvider } from 'src/impact/impact.provider';
import { LegalDocumentService } from 'src/legal-documents/legal-document.service';
import {
  AFFILIATE_PROVIDERS,
  AffiliateNetworkProvider,
} from './affiliate-provider.interface';
import { AffiliateModule } from './affiliate.module';
import { InvolveAffiliateProvider } from './involve.provider';
import { MultiLinkRateRefreshCron } from './multi-link-rate-refresh.cron';
import { MultiLinkRateRefreshService } from './multi-link-rate-refresh.service';
import { CatalogueAutoReturnService } from './catalogue-auto-return.service';
import { BackupPartnerResolver } from './backup-partner';
import { ProgrammeAutoLiveService } from './programme-auto-live.service';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { MongoAffiliateCatalogueAdapter } from './affiliate-catalogue.mongo.adapter';
import { AffiliateCataloguePort } from './affiliate-catalogue.port';
import { PostgresAffiliateCatalogueAdapter } from './affiliate-catalogue.postgres.adapter';
import { AffiliateTrackingService } from './affiliate-tracking.service';
import { PartnerFeedBaseline } from './schemas/partner-feed-baseline.schema';
import { CatalogueDailyRunCron } from './catalogue-daily-run.cron';
import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Brand } from 'src/brand/schemas/brand.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';

/** The Mongo connection the app's `MongooseModule.forRoot` makes global. */
@Global()
@Module({
  providers: [{ provide: getConnectionToken(), useValue: {} }],
  exports: [getConnectionToken()],
})
class FakeConnectionModule {}

/**
 * The @Global services app.module gets from AnalyticsModule and
 * LegalDocumentModule, stubbed: this test compiles the wiring and never calls
 * them.
 */
@Global()
@Module({
  providers: [
    { provide: AnalyticsService, useValue: {} },
    { provide: LegalDocumentService, useValue: {} },
  ],
  exports: [AnalyticsService, LegalDocumentService],
})
class FakeGlobalServicesModule {}

/**
 * Every Mongoose model the module graph registers, found by walking imports
 * (forwardRef and dynamic modules included). Each one is stubbed in the test,
 * so no database is opened. A stub replaces a model only where a module
 * registers it, so a module that does not register a model still fails to
 * resolve it.
 */
function modelTokensOf(root: unknown): string[] {
  const names = new Set<string>();
  const seen = new Set<unknown>();
  const visit = (entry: unknown): void => {
    const target =
      entry && typeof entry === 'object' && 'forwardRef' in entry
        ? (entry as { forwardRef: () => unknown }).forwardRef()
        : entry;
    if (!target || seen.has(target)) return;
    seen.add(target);
    if (typeof target === 'function') {
      const imports =
        (Reflect.getMetadata(MODULE_METADATA.IMPORTS, target) as unknown[]) ??
        [];
      imports.forEach(visit);
      return;
    }
    const dynamic = target as {
      module?: unknown;
      providers?: Array<{ provide?: unknown }>;
      imports?: unknown[];
    };
    for (const provider of dynamic.providers ?? []) {
      if (
        typeof provider.provide === 'string' &&
        provider.provide.endsWith('Model')
      ) {
        names.add(provider.provide);
      }
    }
    visit(dynamic.module);
    (dynamic.imports ?? []).forEach(visit);
  };
  visit(root);
  return [...names];
}

describe('AffiliateModule', () => {
  /** An unregistered cron never fires and logs nothing — a silent failure. */
  it('registers the daily multi-link rate refresh and its schedule', () => {
    const providers = Reflect.getMetadata('providers', AffiliateModule) ?? [];

    expect(providers).toEqual(
      expect.arrayContaining([
        MultiLinkRateRefreshService,
        MultiLinkRateRefreshCron,
      ]),
    );
  });

  /**
   * #3112 S2/S3. The auto-return is injected @Optional() into the Involve
   * provider and its audit trail and email @Optional() into the service, so a
   * dropped registration or import would fail silently.
   */
  it('registers the auto-return and the daily 05:00 catalogue run', () => {
    const providers = Reflect.getMetadata('providers', AffiliateModule) ?? [];
    expect(providers).toEqual(
      expect.arrayContaining([
        CatalogueAutoReturnService,
        CatalogueDailyRunCron,
      ]),
    );
  });

  /**
   * #3884 slice 2: the auto-live step is injected @Optional() into the Involve
   * provider, so a dropped registration fails silently. Matched by class name,
   * so this file needs no import of the service and fails for "not registered".
   */
  it('registers the programme auto-live step', () => {
    const providers = Reflect.getMetadata('providers', AffiliateModule) ?? [];
    expect(
      providers.map((provider: { name?: unknown }) => provider.name),
    ).toContain('ProgrammeAutoLiveService');
  });

  it('imports the audit trail and the ops alerts the auto-return uses', () => {
    const imports = Reflect.getMetadata('imports', AffiliateModule) ?? [];
    expect(imports).toEqual(
      expect.arrayContaining([AdminActivityModule, OpsAlertModule]),
    );
  });

  /**
   * #3111: the Impact provider AffiliateModule declares mints through the
   * Deeplink receipt, so AffiliateModule must register that model itself. A
   * provider resolves its @InjectModel tokens only from its own module or from
   * an import that exports them, so without the registration the app fails to
   * boot. This compiles the module the way programme-rules.module.spec.ts does.
   */
  it('#3111 > compiles, so the Impact provider it mints through resolves its Deeplink model', async () => {
    let builder = Test.createTestingModule({
      imports: [
        FakeConnectionModule,
        FakeGlobalServicesModule,
        AdminGuardAccountsModule,
        MemberGuardAccountsModule,
        AffiliateModule,
      ],
    });
    for (const token of modelTokensOf(AffiliateModule)) {
      builder = builder.overrideProvider(token).useValue({});
    }
    const moduleRef = await builder.compile();

    // #3884 slice 2: the auto-live step is injected @Optional() into the Involve
    // provider. A dropped provider leaves the injection undefined, silently.
    expect(
      moduleRef.get(InvolveAffiliateProvider)['autoLive']?.constructor?.name,
    ).toBe('ProgrammeAutoLiveService');

    const providers =
      moduleRef.get<AffiliateNetworkProvider[]>(AFFILIATE_PROVIDERS);
    expect(
      providers.find((provider) => provider.source === 'impact'),
    ).toBeInstanceOf(ImpactAffiliateProvider);
  });

  /**
   * #4969: the multi-link rate refresh and the Impact catalogue refresh inject
   * the activity log and Fee Structure @Optional() for the Manual fee flag. A
   * dropped import or model registration would leave the flag silent on every
   * run, so both must resolve in the compiled module.
   */
  it('#4969 > resolves the Manual fee flag dependencies for both refreshes', async () => {
    let builder = Test.createTestingModule({
      imports: [
        FakeConnectionModule,
        FakeGlobalServicesModule,
        AdminGuardAccountsModule,
        MemberGuardAccountsModule,
        AffiliateModule,
      ],
    });
    const stubs = new Map<string, object>();
    for (const token of modelTokensOf(AffiliateModule)) {
      const stub = { token };
      stubs.set(token, stub);
      builder = builder.overrideProvider(token).useValue(stub);
    }
    const moduleRef = await builder.compile();
    const feeRateStub = stubs.get(getModelToken(FeeRate.name));
    expect(feeRateStub).toBeDefined();

    // #6398 Part 8: the rate refresh's Fee Structure model is the catalogue
    // port adapter's now.
    const refresh = moduleRef.get(MultiLinkRateRefreshService) as unknown as {
      adminActivity?: unknown;
      catalogue?: { feeRates?: unknown; offerModel?: unknown };
    };
    expect(refresh.catalogue).toBeInstanceOf(MongoAffiliateCatalogueAdapter);
    expect(refresh.catalogue?.feeRates).toBe(feeRateStub);
    expect(refresh.catalogue?.offerModel).toBe(
      stubs.get(getModelToken(Offer.name)),
    );
    expect(refresh.adminActivity?.constructor?.name).toBe(
      'AdminActivityService',
    );

    // #6398 Part 3: the Fee Structure model is the port adapter's now.
    const impact = moduleRef
      .get<AffiliateNetworkProvider[]>(AFFILIATE_PROVIDERS)
      .find((provider) => provider.source === 'impact') as unknown as {
      adminActivity?: unknown;
      port?: { feeRateModel?: unknown };
    };
    expect(impact.port?.feeRateModel).toBe(feeRateStub);
    expect(impact.adminActivity?.constructor?.name).toBe(
      'AdminActivityService',
    );
  });

  /**
   * #6398 Part 4: the AccessTrade provider in the registry is built on the one
   * AccesstradeService that AccesstradeModule exports, whose port adapter holds
   * the Offer, Deeplink and FeeRate models: the three it injected itself before
   * the move. AffiliateModule declares its own AccesstradeAffiliateProvider but
   * registers none of them for it.
   */
  it('#6398 > the AccessTrade provider reaches Offer, Deeplink and FeeRate through the service and its port', async () => {
    let builder = Test.createTestingModule({
      imports: [
        FakeConnectionModule,
        FakeGlobalServicesModule,
        AdminGuardAccountsModule,
        MemberGuardAccountsModule,
        AffiliateModule,
      ],
    });
    const stubs = new Map<string, object>();
    for (const token of modelTokensOf(AffiliateModule)) {
      const stub = { token };
      stubs.set(token, stub);
      builder = builder.overrideProvider(token).useValue(stub);
    }
    const moduleRef = await builder.compile();

    const accesstrade = moduleRef
      .get<AffiliateNetworkProvider[]>(AFFILIATE_PROVIDERS)
      .find((provider) => provider.source === 'accesstrade');
    expect(accesstrade).toBeInstanceOf(AccesstradeAffiliateProvider);
    const service = (
      accesstrade as unknown as {
        accesstradeService: {
          port: Record<string, unknown>;
          adminActivity?: { constructor?: { name?: string } };
        };
      }
    ).accesstradeService;
    expect(service.port.offerModel).toBe(stubs.get(getModelToken(Offer.name)));
    expect(service.port.deeplinkModel).toBe(
      stubs.get(getModelToken(Deeplink.name)),
    );
    expect(service.port.feeRateModel).toBe(
      stubs.get(getModelToken(FeeRate.name)),
    );
    expect(service.adminActivity?.constructor?.name).toBe(
      'AdminActivityService',
    );
  });

  /**
   * #6398 Part 7b: the mint target read and the catalogue auto-return go
   * through the catalogue port. AffiliateModule provides it, and its adapter
   * holds this module's Offer and PartnerFeedBaseline registrations.
   */
  it('#6398 Part 7b > the tracking service and the auto-return hold the catalogue adapter over the Offer and PartnerFeedBaseline models', async () => {
    let builder = Test.createTestingModule({
      imports: [
        FakeConnectionModule,
        FakeGlobalServicesModule,
        AdminGuardAccountsModule,
        MemberGuardAccountsModule,
        AffiliateModule,
      ],
    });
    const stubs = new Map<string, object>();
    for (const token of modelTokensOf(AffiliateModule)) {
      const stub = { token };
      stubs.set(token, stub);
      builder = builder.overrideProvider(token).useValue(stub);
    }
    const moduleRef = await builder.compile();

    const tracking = moduleRef.get(AffiliateTrackingService) as unknown as {
      catalogue?: Record<string, unknown>;
    };
    const autoReturn = moduleRef.get(CatalogueAutoReturnService) as unknown as {
      catalogue?: Record<string, unknown>;
    };
    expect(tracking.catalogue).toBeInstanceOf(MongoAffiliateCatalogueAdapter);
    expect(autoReturn.catalogue).toBe(tracking.catalogue);
    expect(tracking.catalogue?.offerModel).toBe(
      stubs.get(getModelToken(Offer.name)),
    );
    expect(tracking.catalogue?.feedBaselines).toBe(
      stubs.get(getModelToken(PartnerFeedBaseline.name)),
    );
  });

  /**
   * #6398 Part 7c: the backup partner and the programme auto-live go through
   * the same catalogue port. The adapter holds this module's Offer model and,
   * as a property, its Brand model.
   */
  it('#6398 Part 7c > the backup partner and the auto-live hold the same catalogue adapter, over the Offer and Brand models', async () => {
    let builder = Test.createTestingModule({
      imports: [
        FakeConnectionModule,
        FakeGlobalServicesModule,
        AdminGuardAccountsModule,
        MemberGuardAccountsModule,
        AffiliateModule,
      ],
    });
    const stubs = new Map<string, object>();
    for (const token of modelTokensOf(AffiliateModule)) {
      const stub = { token };
      stubs.set(token, stub);
      builder = builder.overrideProvider(token).useValue(stub);
    }
    const moduleRef = await builder.compile();

    const tracking = moduleRef.get(AffiliateTrackingService) as unknown as {
      catalogue?: Record<string, unknown>;
    };
    const backup = moduleRef.get(BackupPartnerResolver) as unknown as {
      catalogue?: Record<string, unknown>;
    };
    const autoLive = moduleRef.get(ProgrammeAutoLiveService) as unknown as {
      catalogue?: Record<string, unknown>;
    };
    expect(backup.catalogue).toBeInstanceOf(MongoAffiliateCatalogueAdapter);
    expect(backup.catalogue).toBe(tracking.catalogue);
    expect(autoLive.catalogue).toBe(tracking.catalogue);
    expect(backup.catalogue?.offerModel).toBe(
      stubs.get(getModelToken(Offer.name)),
    );
    expect(backup.catalogue?.brands).toBe(stubs.get(getModelToken(Brand.name)));
  });

  it('imports DataAccessModule and switches AffiliateCataloguePort between Mongo and Postgres', () => {
    const imports =
      (Reflect.getMetadata(
        MODULE_METADATA.IMPORTS,
        AffiliateModule,
      ) as unknown[]) ?? [];
    expect(imports).toContain(DataAccessModule);

    const providers =
      (Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        AffiliateModule,
      ) as unknown[]) ?? [];
    const portProvider = providers.find(
      (
        entry,
      ): entry is {
        provide: unknown;
        useFactory: (...args: unknown[]) => unknown;
      } =>
        typeof entry === 'object' &&
        entry !== null &&
        'provide' in entry &&
        entry.provide === AffiliateCataloguePort &&
        'useFactory' in entry,
    );
    expect(portProvider).toBeDefined();

    const mongoStub = {} as MongoAffiliateCatalogueAdapter;
    const prevStore = process.env.DATA_STORE;
    const prevUrl = process.env.POSTGRES_URL;
    try {
      delete process.env.DATA_STORE;
      expect(portProvider?.useFactory(null, mongoStub)).toBe(mongoStub);

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://test_user:test_password@db.example.test:5432/gogocash?sslmode=verify-full';
      expect(
        portProvider?.useFactory({ query: jest.fn() }, mongoStub),
      ).toBeInstanceOf(PostgresAffiliateCatalogueAdapter);
      expect(() => portProvider?.useFactory(null, mongoStub)).toThrow(
        POSTGRES_POOL_MISSING_MESSAGE,
      );
    } finally {
      if (prevStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevStore;
      if (prevUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevUrl;
    }
  });
});
