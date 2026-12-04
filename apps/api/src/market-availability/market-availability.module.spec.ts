import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Global, Module } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { AdminScopeModule } from '../admin/scope/admin-scope.module';
import { AdminGuardAccountsModule } from '../admin/user-admin/admin-guard-accounts.module';
import { LegalDocument } from '../legal-documents/schemas/legal-document.schema';
import { User } from '../user/schemas/user.schema';
import { FeeRate } from '../withdraw/schemas/feeRate.schema';
import { Withdraw } from '../withdraw/schemas/withdraw.schema';
import { MarketAvailabilityModule } from './market-availability.module';
import { MongoMarketAvailabilityAdapter } from './market-availability.mongo.adapter';
import { MarketAvailabilityPort } from './market-availability.port';
import { MarketAvailabilityService } from './market-availability.service';
import { MongoMarketsSummaryAdapter } from './markets-summary.mongo.adapter';
import { MarketsSummaryPort } from './markets-summary.port';
import { MarketsSummaryService } from './markets-summary.service';
import { MarketAvailabilityEntry } from './schemas/market-availability.schema';

/*
 * #4361: the module wiring the market counts need. The controller takes the
 * scope service as @Optional(), so a module that stopped importing
 * AdminScopeModule would still boot and answer 403 to every admin; no unit
 * test of the controller or the service would notice. Hence these pins.
 */

const metadata = (key: string) =>
  (Reflect.getMetadata(key, MarketAvailabilityModule) ?? []) as unknown[];

type Provided = { provide?: unknown };

/** The Mongo connection the app's `MongooseModule.forRoot` makes global. */
@Global()
@Module({
  providers: [{ provide: getConnectionToken(), useValue: {} }],
  exports: [getConnectionToken()],
})
class FakeConnectionModule {}

/** Every model the module graph registers: no database is opened. */
function modelTokens(): string[] {
  const names = new Set<string>();
  const visit = (mod: unknown, seen: Set<unknown>) => {
    if (!mod || seen.has(mod)) return;
    seen.add(mod);
    const imports =
      (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) as unknown[]) ?? [];
    for (const entry of imports) {
      const dynamic = entry as { module?: unknown; providers?: Provided[] };
      for (const provider of dynamic.providers ?? []) {
        if (typeof provider.provide === 'string') names.add(provider.provide);
      }
      visit(dynamic.module ?? entry, seen);
    }
  };
  visit(MarketAvailabilityModule, new Set());
  visit(AdminGuardAccountsModule, new Set());
  return [...names].filter((name) => name.endsWith('Model'));
}

describe('MarketAvailabilityModule (#4361)', () => {
  it('imports AdminScopeModule, so the counts read each admin scope instead of refusing everyone', () => {
    expect(metadata(MODULE_METADATA.IMPORTS)).toEqual(
      expect.arrayContaining([AdminScopeModule]),
    );
  });

  it('provides the summary service beside the availability service and the guards', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toEqual(
      expect.arrayContaining([
        MarketAvailabilityService,
        MarketsSummaryService,
        AuthAdminGuard,
        RolesGuard,
      ]),
    );
  });

  it('registers the users and withdrawals models it counts, beside its own three', () => {
    const features = metadata(MODULE_METADATA.IMPORTS).find((entry) => {
      const providers = (entry as { providers?: unknown }).providers;
      return (
        Array.isArray(providers) &&
        providers.some(
          (provider: Provided) =>
            provider?.provide === getModelToken(MarketAvailabilityEntry.name),
        )
      );
    }) as { providers: Provided[] } | undefined;
    expect(features).toBeDefined();
    expect(features!.providers.map((provider) => provider.provide)).toEqual(
      expect.arrayContaining([
        getModelToken(MarketAvailabilityEntry.name),
        getModelToken(FeeRate.name),
        getModelToken(LegalDocument.name),
        getModelToken(User.name),
        getModelToken(Withdraw.name),
      ]),
    );
  });

  it('gives each adapter the model of each token, and each service its adapter (#6396 Part 9)', async () => {
    const stubs = new Map<string, { token: string }>();
    let builder = Test.createTestingModule({
      imports: [
        FakeConnectionModule,
        AdminGuardAccountsModule,
        MarketAvailabilityModule,
      ],
    });
    for (const token of modelTokens()) {
      const stub = { token };
      stubs.set(token, stub);
      builder = builder.overrideProvider(token).useValue(stub);
    }
    const moduleRef = await builder.compile();
    const modelOf = (name: string) => stubs.get(getModelToken(name));

    const rows = moduleRef.get(MarketAvailabilityPort);
    expect(rows).toBeInstanceOf(MongoMarketAvailabilityAdapter);
    expect(
      (moduleRef.get(MarketAvailabilityService) as unknown as { rows: unknown })
        .rows,
    ).toBe(rows);
    const rowsAdapter = rows as unknown as Record<string, unknown>;
    expect(rowsAdapter.entryModel).toBe(modelOf(MarketAvailabilityEntry.name));
    expect(rowsAdapter.feeRateModel).toBe(modelOf(FeeRate.name));
    expect(rowsAdapter.legalDocumentModel).toBe(modelOf(LegalDocument.name));

    const counts = moduleRef.get(MarketsSummaryPort);
    expect(counts).toBeInstanceOf(MongoMarketsSummaryAdapter);
    const summary = moduleRef.get(MarketsSummaryService) as unknown as {
      counts: unknown;
      availability: unknown;
    };
    expect(summary.counts).toBe(counts);
    expect(summary.availability).toBe(moduleRef.get(MarketAvailabilityService));
    const countsAdapter = counts as unknown as Record<string, unknown>;
    expect(countsAdapter.userModel).toBe(modelOf(User.name));
    expect(countsAdapter.withdrawModel).toBe(modelOf(Withdraw.name));
    for (const name of [
      MarketAvailabilityEntry.name,
      FeeRate.name,
      LegalDocument.name,
      User.name,
      Withdraw.name,
    ]) {
      expect(modelOf(name)).toBeDefined();
    }
    await moduleRef.close();
  });

  it('does not build the summary service without its port (#6396 Part 9)', async () => {
    await expect(
      Test.createTestingModule({
        providers: [
          MarketsSummaryService,
          { provide: MarketAvailabilityService, useValue: {} },
        ],
      }).compile(),
    ).rejects.toThrow(/MarketsSummaryPort/);
  });

  /**
   * #6396 Part 9 removed the folder's last named exceptions, so nothing
   * else fails if the folder leaves the data-access layer's lint list. Read
   * as the stage-1 audit reads the list (`audit/stage-1-modules.ts`).
   */
  it("lists market-availability on the data-access layer's lint list, with no named exception", () => {
    const lint = readFileSync(
      path.join(__dirname, '../../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    expect(entries).toContain('market-availability');
    expect(lint).toContain('EXCEPTIONS = Object.freeze([');
    expect([...lint.matchAll(/file: 'market-availability\//g)]).toEqual([]);
  });

  it('still exports only the availability service (PIN)', () => {
    expect(metadata(MODULE_METADATA.EXPORTS)).toEqual([
      MarketAvailabilityService,
    ]);
  });
});
