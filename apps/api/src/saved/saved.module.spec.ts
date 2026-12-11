import 'reflect-metadata';
import {
  type FactoryProvider,
  Global,
  Module,
  type Provider,
} from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import {
  getConnectionToken,
  getModelToken,
  MongooseModule,
} from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { JwtModule } from '@nestjs/jwt';
import type { Pool } from 'pg';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { LegalDocumentService } from 'src/legal-documents/legal-document.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { INVOLVE_XTRA_PORT_PROVIDER } from 'src/involve-xtra/involve-xtra.mongo.adapter';
import { ExploreService } from 'src/involve-xtra/explore.service';
import { InvolveXtraPort } from 'src/involve-xtra/involve-xtra.port';
import {
  InvolveCampaign,
  InvolveCampaignSchema,
} from 'src/involve-xtra/schemas/involve-campaign.schema';
import {
  InvolveShop,
  InvolveShopSchema,
} from 'src/involve-xtra/schemas/involve-shop.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { SavedController } from './saved.controller';
import { SavedItemsDataModule } from './saved-items-data.module';
import { MongoSavedItemsMemberDataAdapter } from './saved-items-member-data.mongo.adapter';
import { SavedItemsMemberDataPort } from './saved-items-member-data.port';
import { PostgresSavedItemsMemberDataAdapter } from './saved-items-member-data.postgres.adapter';
import { SavedItemsMemberDataService } from './saved-items-member-data.service';
import {
  MongoSavedItemsAdapter,
  SAVED_ITEMS_PORT_PROVIDER,
} from './saved-items.mongo.adapter';
import { SavedItemsPort } from './saved-items.port';
import { PostgresSavedItemsAdapter } from './saved-items.postgres.adapter';
import { SavedItemsService } from './saved-items.service';
import { SavedModule } from './saved.module';
import { SavedItem, SavedItemSchema } from './schemas/saved-item.schema';

/** A model stand-in: the graph must build without a live Mongo. */
function fakeConnection() {
  const models: Record<string, unknown> = {};
  return {
    models,
    model(name: string) {
      models[name] ??= { modelName: name };
      return models[name];
    },
  };
}

/**
 * The route inventory boots AppModule with `preview: true`, which never builds
 * a provider, so a missing provider in this module would only show at deploy.
 * This builds the real modules over stand-ins for exactly what the real boot
 * supplies globally: the Mongo connection and LegalDocumentService (the
 * TermsAcceptanceGuard dependency, from the global LegalDocumentModule).
 */
describe('SavedModule wiring', () => {
  @Global()
  @Module({
    providers: [
      { provide: getConnectionToken(), useValue: fakeConnection() },
      { provide: LegalDocumentService, useValue: {} },
    ],
    exports: [getConnectionToken(), LegalDocumentService],
  })
  class GlobalBootStandIns {}

  it('SavedModule > given the global boot providers > then builds the controller, its guards and the service', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [GlobalBootStandIns, MemberGuardAccountsModule, SavedModule],
    }).compile();

    expect(moduleRef.get(SavedController)).toBeInstanceOf(SavedController);
    expect(moduleRef.get(SavedItemsService)).toBeInstanceOf(SavedItemsService);
    await moduleRef.close();
  });

  it('SavedItemsDataModule > given only the connection > then builds and exports the member-data service the PDPA duties inject', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [GlobalBootStandIns, SavedItemsDataModule],
    }).compile();

    expect(moduleRef.get(SavedItemsMemberDataService)).toBeInstanceOf(
      SavedItemsMemberDataService,
    );
    await moduleRef.close();
  });
});

@Global()
@Module({
  providers: [{ provide: TermsAcceptanceGuard, useValue: {} }],
  exports: [TermsAcceptanceGuard],
})
class FakeLegalDocumentModule {}

/**
 * GolinkModule and SavedModule inline `INVOLVE_XTRA_PORT_PROVIDER` so they do
 * not import the whole sync graph. The adapter injects Offer for offer resolve
 * on sync and for schema registration symmetry with Explore reads.
 */
describe('SavedModule Xtra port wiring (#6398 Part 8)', () => {
  it('compiles SavedModule with Offer registered for MongoInvolveXtraAdapter', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        FakeLegalDocumentModule,
        MemberGuardAccountsModule,
        SavedModule,
      ],
    })
      .overrideProvider(getModelToken(SavedItem.name))
      .useValue({})
      .overrideProvider(getModelToken(InvolveShop.name))
      .useValue({})
      .overrideProvider(getModelToken(InvolveCampaign.name))
      .useValue({})
      .overrideProvider(getModelToken(Offer.name))
      .useValue({})
      .overrideProvider(getModelToken(User.name))
      .useValue({})
      .overrideProvider(getModelToken(FeeRate.name))
      .useValue({})
      .overrideProvider(LegalDocumentService)
      .useValue({})
      .overrideGuard(TermsAcceptanceGuard)
      .useValue({ canActivate: () => true })
      .compile();
    try {
      expect(moduleRef.get(InvolveXtraPort)).toBeTruthy();
      expect(moduleRef.get(ExploreService)).toBeInstanceOf(ExploreService);
      expect(moduleRef.get(SavedItemsService)).toBeInstanceOf(
        SavedItemsService,
      );
    } finally {
      await moduleRef.close();
    }
  });

  it('mutant: saved-shaped module without Offer refuses to build InvolveXtraPort', async () => {
    @Module({
      imports: [
        JwtModule.register({ secret: 'test' }),
        MongooseModule.forFeature([
          { name: SavedItem.name, schema: SavedItemSchema },
          { name: InvolveShop.name, schema: InvolveShopSchema },
          { name: InvolveCampaign.name, schema: InvolveCampaignSchema },
          { name: User.name, schema: UserSchema },
          { name: FeeRate.name, schema: FeeRateSchema },
        ]),
      ],
      providers: [
        SAVED_ITEMS_PORT_PROVIDER,
        INVOLVE_XTRA_PORT_PROVIDER,
        SavedItemsService,
        ExploreService,
        FirebaseAuthGuard,
        RateLimitGuard,
      ],
    })
    class SavedWithoutOfferModule {}

    await expect(
      Test.createTestingModule({ imports: [SavedWithoutOfferModule] })
        .overrideProvider(getModelToken(SavedItem.name))
        .useValue({})
        .overrideProvider(getModelToken(InvolveShop.name))
        .useValue({})
        .overrideProvider(getModelToken(InvolveCampaign.name))
        .useValue({})
        .overrideProvider(getModelToken(User.name))
        .useValue({})
        .overrideProvider(getModelToken(FeeRate.name))
        .useValue({})
        .compile(),
    ).rejects.toThrow(/OfferModel/i);
  });
});

describe('Saved DATA_STORE store-provider wiring', () => {
  const VALID_POSTGRES_URL =
    'postgresql://test_user:test_password@db.example.test:5432/gogocash?sslmode=verify-full';
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
  });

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

  const fakePool = {
    query: jest.fn(),
    connect: jest.fn(),
    end: jest.fn(),
  } as unknown as Pool;

  it('SavedModule imports DataAccessModule and switches SavedItemsPort on DATA_STORE, failing closed without POSTGRES_POOL', async () => {
    const imports = (Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      SavedModule,
    ) ?? []) as unknown[];
    const providers = (Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      SavedModule,
    ) ?? []) as Provider[];
    expect(imports).toContain(DataAccessModule);
    expect(providers).toContain(MongoSavedItemsAdapter);

    const build = (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: poolValue },
          { provide: getModelToken(SavedItem.name), useValue: {} },
          { provide: getModelToken(InvolveShop.name), useValue: {} },
          MongoSavedItemsAdapter,
          findFactoryProvider(providers, SavedItemsPort),
        ],
      }).compile();

    delete process.env.DATA_STORE;
    const mongoRef = await build(null);
    expect(mongoRef.get(SavedItemsPort)).toBeInstanceOf(MongoSavedItemsAdapter);
    await mongoRef.close();

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = VALID_POSTGRES_URL;
    const pgRef = await build(fakePool);
    expect(pgRef.get(SavedItemsPort)).toBeInstanceOf(PostgresSavedItemsAdapter);
    await pgRef.close();

    await expect(build(null)).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });

  it('SavedItemsDataModule imports DataAccessModule and switches SavedItemsMemberDataPort on DATA_STORE, failing closed without POSTGRES_POOL', async () => {
    const imports = (Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      SavedItemsDataModule,
    ) ?? []) as unknown[];
    const providers = (Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      SavedItemsDataModule,
    ) ?? []) as Provider[];
    expect(imports).toContain(DataAccessModule);
    expect(providers).toContain(MongoSavedItemsMemberDataAdapter);

    const build = (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: poolValue },
          { provide: getModelToken(SavedItem.name), useValue: {} },
          MongoSavedItemsMemberDataAdapter,
          findFactoryProvider(providers, SavedItemsMemberDataPort),
        ],
      }).compile();

    delete process.env.DATA_STORE;
    const mongoRef = await build(null);
    expect(mongoRef.get(SavedItemsMemberDataPort)).toBeInstanceOf(
      MongoSavedItemsMemberDataAdapter,
    );
    await mongoRef.close();

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = VALID_POSTGRES_URL;
    const pgRef = await build(fakePool);
    expect(pgRef.get(SavedItemsMemberDataPort)).toBeInstanceOf(
      PostgresSavedItemsMemberDataAdapter,
    );
    await pgRef.close();

    await expect(build(null)).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });
});
