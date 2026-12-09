import type { FactoryProvider, Provider } from '@nestjs/common';
import { Global, Module } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AdminModule } from 'src/admin/admin.module';
import { AffiliateModule } from 'src/affiliate/affiliate.module';
import { BrandModule } from 'src/brand/brand.module';
import { EmailService } from 'src/email/email.service';
import { Offer } from 'src/offer/schemas/offer.schema';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';

import { ProgrammeRulesController } from './programme-rules.controller';
import { ProgrammeRulesModule } from './programme-rules.module';
import { MongoProgrammeRulesAdapter } from './programme-rules.mongo.adapter';
import { ProgrammeRulesPort } from './programme-rules.port';
import { PostgresProgrammeRulesAdapter } from './programme-rules.postgres.adapter';
import { ProgrammeRulesService } from './programme-rules.service';
import { ProgrammeRulesRecord } from './schemas/programme-rules-record.schema';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';

const VALID_POSTGRES_URL =
  'postgresql://test_user:test_password@db.example.test:5432/gogocash?sslmode=verify-full';

function findFactoryProvider<T>(
  providers: Provider[],
  token: abstract new (...args: never[]) => T,
): FactoryProvider<T> {
  const found = providers.find(
    (entry): entry is FactoryProvider<T> =>
      typeof entry === 'object' &&
      entry !== null &&
      'provide' in entry &&
      entry.provide === token &&
      'useFactory' in entry,
  );
  if (!found) {
    throw new Error(`missing factory provider for ${token.name}`);
  }
  return found;
}

/** The Mongo connection the app's `MongooseModule.forRoot` makes global. */
@Global()
@Module({
  providers: [{ provide: getConnectionToken(), useValue: {} }],
  exports: [getConnectionToken()],
})
class FakeConnectionModule {}

const importsOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) as unknown[]) ?? [];

/** Every model the module graph registers, stubbed: no database is opened. */
function modelTokens(): string[] {
  const names = new Set<string>();
  const visit = (mod: unknown, seen: Set<unknown>) => {
    if (!mod || seen.has(mod)) return;
    seen.add(mod);
    for (const entry of importsOf(mod)) {
      const dynamic = entry as {
        module?: unknown;
        providers?: Array<{ provide?: unknown }>;
      };
      for (const provider of dynamic.providers ?? []) {
        if (typeof provider.provide === 'string') names.add(provider.provide);
      }
      visit(dynamic.module ?? entry, seen);
    }
  };
  visit(ProgrammeRulesModule, new Set());
  return [...names].filter((name) => name.endsWith('Model'));
}

describe('ProgrammeRulesModule wiring (#3130 slice D)', () => {
  it('resolves the service and the admin controller', async () => {
    let builder = Test.createTestingModule({
      imports: [
        FakeConnectionModule,
        AdminGuardAccountsModule,
        ProgrammeRulesModule,
      ],
    })
      .overrideProvider(EmailService)
      .useValue({ sendEmail: jest.fn() });
    for (const token of modelTokens()) {
      builder = builder.overrideProvider(token).useValue({});
    }
    const moduleRef = await builder.compile();

    expect(moduleRef.get(ProgrammeRulesService)).toBeInstanceOf(
      ProgrammeRulesService,
    );
    expect(moduleRef.get(ProgrammeRulesController)).toBeInstanceOf(
      ProgrammeRulesController,
    );
    expect(modelTokens()).toContain(getModelToken(ProgrammeRulesRecord.name));
    expect(modelTokens()).toContain(getModelToken(Offer.name));
  });

  it('gives the adapter its own model for each token, and the service that adapter', async () => {
    const records = { token: 'records' };
    const offers = { token: 'offers' };
    let builder = Test.createTestingModule({
      imports: [
        FakeConnectionModule,
        AdminGuardAccountsModule,
        ProgrammeRulesModule,
      ],
    })
      .overrideProvider(EmailService)
      .useValue({ sendEmail: jest.fn() });
    for (const token of modelTokens()) {
      const value =
        token === getModelToken(ProgrammeRulesRecord.name)
          ? records
          : token === getModelToken(Offer.name)
            ? offers
            : { token };
      builder = builder.overrideProvider(token).useValue(value);
    }
    const moduleRef = await builder.compile();
    const service = moduleRef.get(ProgrammeRulesService);
    const port = moduleRef.get(ProgrammeRulesPort);
    expect(port).toBeInstanceOf(MongoProgrammeRulesAdapter);
    expect((service as unknown as { records: unknown }).records).toBe(port);
    const adapter = port as unknown as { records: unknown; offers: unknown };
    expect(adapter.records).toBe(records);
    expect(adapter.offers).toBe(offers);
  });

  it('does not boot the service when the port provider is missing', async () => {
    await expect(
      Test.createTestingModule({
        providers: [
          ProgrammeRulesService,
          { provide: OpsAlertService, useValue: {} },
          { provide: AdminActivityService, useValue: {} },
        ],
      }).compile(),
    ).rejects.toThrow(/ProgrammeRulesPort/);
  });

  it('is imported by the go-live entry points and the partner sync seam', () => {
    for (const mod of [AdminModule, BrandModule, AffiliateModule]) {
      expect(importsOf(mod)).toContain(ProgrammeRulesModule);
    }
  });

  it('imports DataAccessModule and switches ProgrammeRulesPort on DATA_STORE, failing closed without POSTGRES_POOL', async () => {
    const providers = (Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      ProgrammeRulesModule,
    ) ?? []) as Provider[];
    expect(importsOf(ProgrammeRulesModule)).toContain(DataAccessModule);
    expect(providers).toContain(MongoProgrammeRulesAdapter);

    const originalDataStore = process.env.DATA_STORE;
    const originalPostgresUrl = process.env.POSTGRES_URL;
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;

    const build = (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: poolValue },
          { provide: getModelToken(ProgrammeRulesRecord.name), useValue: {} },
          { provide: getModelToken(Offer.name), useValue: {} },
          MongoProgrammeRulesAdapter,
          findFactoryProvider(providers, ProgrammeRulesPort),
        ],
      }).compile();

    try {
      delete process.env.DATA_STORE;
      const mongoRef = await build(null);
      expect(mongoRef.get(ProgrammeRulesPort)).toBeInstanceOf(
        MongoProgrammeRulesAdapter,
      );

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = VALID_POSTGRES_URL;
      const pgRef = await build(fakePool);
      expect(pgRef.get(ProgrammeRulesPort)).toBeInstanceOf(
        PostgresProgrammeRulesAdapter,
      );

      await expect(build(null)).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (originalDataStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = originalDataStore;
      if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = originalPostgresUrl;
    }
  });
});
