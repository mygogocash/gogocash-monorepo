import { Global, Module } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import type { FactoryProvider, Provider } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { ExploreService } from 'src/involve-xtra/explore.service';
import { INVOLVE_XTRA_PORT_PROVIDER } from 'src/involve-xtra/involve-xtra.mongo.adapter';
import {
  InvolveCampaign,
  InvolveCampaignSchema,
} from 'src/involve-xtra/schemas/involve-campaign.schema';
import {
  InvolveShop,
  InvolveShopSchema,
} from 'src/involve-xtra/schemas/involve-shop.schema';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { GolinkController } from './golink.controller';
import { GolinkModule } from './golink.module';
import { MongoGolinkAdapter } from './golink.mongo.adapter';
import { GolinkPort } from './golink.port';
import { PostgresGolinkAdapter } from './golink.postgres.adapter';
import { GoLinkPreviewSignInGuard } from './golink-preview-sign-in.guard';
import { GolinkResolveService } from './golink-resolve.service';

const VALID_POSTGRES_URL =
  'postgresql://user:pass@localhost:5432/gogocash_test?sslmode=require';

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
    throw new Error(`FactoryProvider for ${token.name} not found`);
  }
  return found;
}

/**
 * The app's global LegalDocumentModule exports TermsAcceptanceGuard, which
 * GoLinkPreviewSignInGuard injects; this stands in for it here.
 */
@Global()
@Module({
  providers: [{ provide: TermsAcceptanceGuard, useValue: {} }],
  exports: [TermsAcceptanceGuard],
})
class FakeLegalDocumentModule {}

describe('GolinkModule', () => {
  it('wires the resolver into the preview controller', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        FakeLegalDocumentModule,
        MemberGuardAccountsModule,
        GolinkModule,
      ],
    })
      .overrideProvider(getModelToken(Offer.name))
      .useValue({})
      // #3129 item 4 — ExploreService reads Fee Structure for the Xtra member rate.
      .overrideProvider(getModelToken(FeeRate.name))
      .useValue({})
      .overrideProvider(getModelToken(InvolveShop.name))
      .useValue({})
      .overrideProvider(getModelToken(InvolveCampaign.name))
      .useValue({})
      .overrideProvider(getModelToken(User.name))
      .useValue({})
      .compile();

    expect(moduleRef.get(GolinkController)).toBeInstanceOf(GolinkController);
    expect(moduleRef.get(GolinkResolveService)).toBeInstanceOf(
      GolinkResolveService,
    );
    expect(moduleRef.get(FirebaseAuthGuard)).toBeInstanceOf(FirebaseAuthGuard);
    expect(moduleRef.get(GoLinkPreviewSignInGuard)).toBeInstanceOf(
      GoLinkPreviewSignInGuard,
    );
    await moduleRef.close();
  });

  // #2587 — the preview route requires a member while
  // GOLINK_PREVIEW_REQUIRE_SIGNIN=1, so this module must be able to construct
  // the gate and the member guard it delegates to.
  it('mutant: golink-shaped module without Offer refuses to build InvolveXtraPort', async () => {
    @Module({
      imports: [
        MongooseModule.forFeature([
          { name: InvolveShop.name, schema: InvolveShopSchema },
          { name: InvolveCampaign.name, schema: InvolveCampaignSchema },
          { name: FeeRate.name, schema: FeeRateSchema },
          { name: User.name, schema: UserSchema },
        ]),
      ],
      providers: [INVOLVE_XTRA_PORT_PROVIDER, ExploreService],
    })
    class GolinkWithoutOfferModule {}

    await expect(
      Test.createTestingModule({ imports: [GolinkWithoutOfferModule] })
        .overrideProvider(getModelToken(InvolveShop.name))
        .useValue({})
        .overrideProvider(getModelToken(InvolveCampaign.name))
        .useValue({})
        .overrideProvider(getModelToken(FeeRate.name))
        .useValue({})
        .overrideProvider(getModelToken(User.name))
        .useValue({})
        .compile(),
    ).rejects.toThrow(/OfferModel/i);
  });

  it('provides the sign-in gate and the member auth guard next to the rate limiter', () => {
    expect(
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, GolinkModule),
    ).toEqual(
      expect.arrayContaining([
        GoLinkPreviewSignInGuard,
        FirebaseAuthGuard,
        RateLimitGuard,
      ]),
    );
  });

  describe('GolinkPort store switching', () => {
    const originalDataStore = process.env.DATA_STORE;
    const originalPostgresUrl = process.env.POSTGRES_URL;

    afterEach(() => {
      if (originalDataStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = originalDataStore;
      if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = originalPostgresUrl;
    });

    it('imports DataAccessModule and switches GolinkPort on DATA_STORE, failing closed without POSTGRES_POOL', async () => {
      expect(
        Reflect.getMetadata(MODULE_METADATA.IMPORTS, GolinkModule),
      ).toContain(DataAccessModule);
      const providers = Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        GolinkModule,
      ) as Provider[];
      expect(providers).toContain(MongoGolinkAdapter);
      const factory = findFactoryProvider(providers, GolinkPort);
      const fakePool = {
        query: jest.fn(),
        connect: jest.fn(),
        end: jest.fn(),
      } as unknown as Pool;

      const buildModule = (poolValue: Pool | null) =>
        Test.createTestingModule({
          providers: [
            { provide: POSTGRES_POOL, useValue: poolValue },
            { provide: getModelToken(Offer.name), useValue: {} },
            MongoGolinkAdapter,
            factory,
          ],
        }).compile();

      delete process.env.DATA_STORE;
      const mongoRef = await buildModule(null);
      expect(mongoRef.get(GolinkPort)).toBeInstanceOf(MongoGolinkAdapter);

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = VALID_POSTGRES_URL;
      const pgRef = await buildModule(fakePool);
      expect(pgRef.get(GolinkPort)).toBeInstanceOf(PostgresGolinkAdapter);

      await expect(buildModule(null)).rejects.toThrow(
        POSTGRES_POOL_MISSING_MESSAGE,
      );
    });
  });
});
