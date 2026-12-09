import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import {
  AFFILIATE_CATALOGUE_PORT_PROVIDER,
  MongoAffiliateCatalogueAdapter,
} from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { AffiliateCataloguePort } from 'src/affiliate/affiliate-catalogue.port';
import { PartnerFeedBaseline } from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { Brand } from 'src/brand/schemas/brand.schema';
import {
  MongoOfferCashbackAllowedAdapter,
  OFFER_CASHBACK_ALLOWED_PORT_PROVIDER,
} from 'src/offer/offer-cashback-allowed.mongo.adapter';
import { OfferCashbackAllowedPort } from 'src/offer/offer-cashback-allowed.port';
import { Offer } from 'src/offer/schemas/offer.schema';
import { BrandTermsVersion } from 'src/withdraw/schemas/brand-terms-version.schema';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import {
  FLAGGED_PROGRAMME_HOLD_PORT_PROVIDER,
  MongoFlaggedProgrammeHoldAdapter,
} from './flagged-programme-hold.mongo.adapter';
import { PostgresFlaggedProgrammeHoldAdapter } from './flagged-programme-hold.postgres.adapter';
import { FlaggedProgrammeHoldPort } from './flagged-programme-hold.port';
import { FlaggedProgrammeHoldService } from './flagged-programme-hold.service';
import { InvolveModule } from './involve.module';

/**
 * #6398 Part 7a, #6896 review M1: the cap-currency hold reads the
 * programme's catalogue rows through the injected catalogue port, as
 * production wires it. InvolveModule lists the port's provider beside the
 * service, the service takes the port as a required argument, and the
 * adapter reads the Offer model by its own token. Each token has its own
 * stand-in that answers in its own name, so a crossed `@InjectModel`, a
 * dropped provider or a model fallback fails here, in PR CI.
 */
const PORT_INDEX = 1;

function standIns(calls: string[]) {
  const offers = {
    find: (filter: unknown, projection: unknown) => {
      calls.push(`Offer.find ${JSON.stringify([filter, projection])}`);
      return {
        lean: async () => [{ _id: 'offer-row', currency: 'USD', max_cap: 500 }],
      };
    },
  };
  const baselines = {
    findOne: (filter: unknown) => {
      calls.push(`PartnerFeedBaseline.findOne ${JSON.stringify(filter)}`);
      return {
        lean: () => ({
          exec: async () => ({ _id: 'involve', last_good_count: 4321 }),
        }),
      };
    },
  };
  return { offers, baselines };
}

type HoldInternals = { affiliateCatalogue: unknown };

describe("FlaggedProgrammeHoldService's catalogue port wiring (#6398 Part 7a)", () => {
  const OLD_FROM = process.env.BRAND_TERMS_HISTORY_FROM;
  beforeEach(() => {
    delete process.env.BRAND_TERMS_HISTORY_FROM;
  });
  afterAll(() => {
    if (OLD_FROM === undefined) delete process.env.BRAND_TERMS_HISTORY_FROM;
    else process.env.BRAND_TERMS_HISTORY_FROM = OLD_FROM;
  });

  it('lists the hold service and its ports in InvolveModule', () => {
    const imports = (Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      InvolveModule,
    ) ?? []) as unknown[];
    expect(imports).toContain(DataAccessModule);
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      InvolveModule,
    ) as unknown[];
    expect(providers).toContain(FlaggedProgrammeHoldService);
    expect(providers).toContain(OFFER_CASHBACK_ALLOWED_PORT_PROVIDER);
    expect(providers).toContain(AFFILIATE_CATALOGUE_PORT_PROVIDER);
    expect(providers).toContain(FLAGGED_PROGRAMME_HOLD_PORT_PROVIDER);
  });

  it('switches FlaggedProgrammeHoldPort to PostgresFlaggedProgrammeHoldAdapter when DATA_STORE=postgres and fails closed without POSTGRES_POOL', async () => {
    const prevStore = process.env.DATA_STORE;
    const prevPgUrl = process.env.POSTGRES_URL;
    try {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://' +
        'user:placeholder@localhost:5432/test?sslmode=require';

      const pgModule = await Test.createTestingModule({
        providers: [
          FLAGGED_PROGRAMME_HOLD_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: { query: jest.fn() } },
        ],
      }).compile();
      expect(pgModule.get(FlaggedProgrammeHoldPort)).toBeInstanceOf(
        PostgresFlaggedProgrammeHoldAdapter,
      );
      await pgModule.close();

      await expect(
        Test.createTestingModule({
          providers: [
            FLAGGED_PROGRAMME_HOLD_PORT_PROVIDER,
            { provide: POSTGRES_POOL, useValue: null },
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (prevStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevStore;
      if (prevPgUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevPgUrl;
    }
  });

  it('takes only ports with no direct Mongoose model tokens', () => {
    const paramtypes = Reflect.getMetadata(
      'design:paramtypes',
      FlaggedProgrammeHoldService,
    ) as unknown[];
    expect(paramtypes[0]).toBe(OfferCashbackAllowedPort);
    expect(paramtypes[PORT_INDEX]).toBe(AffiliateCataloguePort);
    expect(paramtypes[2]).toBe(FlaggedProgrammeHoldPort);
    expect(
      (Reflect.getMetadata(
        OPTIONAL_DEPS_METADATA,
        FlaggedProgrammeHoldService,
      ) ?? []) as number[],
    ).toEqual([2]);
    const declared = (Reflect.getMetadata(
      SELF_DECLARED_DEPS_METADATA,
      FlaggedProgrammeHoldService,
    ) ?? []) as Array<{ index: number; param: unknown }>;
    expect(declared).toEqual([]);
  });

  it('builds the hold terms-history adapter from an optional BrandTermsVersion token at index 0', () => {
    expect(
      (Reflect.getMetadata(
        OPTIONAL_DEPS_METADATA,
        MongoFlaggedProgrammeHoldAdapter,
      ) ?? []) as number[],
    ).toEqual([0]);
    const declared = (
      (Reflect.getMetadata(
        SELF_DECLARED_DEPS_METADATA,
        MongoFlaggedProgrammeHoldAdapter,
      ) ?? []) as Array<{ index: number; param: unknown }>
    ).map((entry) => [entry.index, entry.param]);
    expect(declared).toEqual([[0, getModelToken(BrandTermsVersion.name)]]);
  });

  it('refuses to boot without the catalogue port', async () => {
    const boot = Test.createTestingModule({
      providers: [FlaggedProgrammeHoldService],
    })
      .useMocker((token) => (token === AffiliateCataloguePort ? undefined : {}))
      .compile();
    await expect(boot).rejects.toThrow(AffiliateCataloguePort.name);
  });

  it('builds the adapter from the Offer token at index 0 and the PartnerFeedBaseline token at index 1', () => {
    const declared = (
      (Reflect.getMetadata(
        SELF_DECLARED_DEPS_METADATA,
        MongoAffiliateCatalogueAdapter,
      ) ?? []) as Array<{ index: number; param: unknown }>
    )
      .map((entry) => [entry.index, entry.param])
      .sort(([a], [b]) => (a as number) - (b as number));
    expect(declared).toEqual([
      [0, getModelToken(Offer.name)],
      [1, getModelToken(PartnerFeedBaseline.name)],
    ]);
  });

  it('answers the hold from the Offer model, through the injected adapter', async () => {
    const calls: string[] = [];
    const { offers, baselines } = standIns(calls);
    const moduleRef = await Test.createTestingModule({
      providers: [
        FlaggedProgrammeHoldService,
        OFFER_CASHBACK_ALLOWED_PORT_PROVIDER,
        AFFILIATE_CATALOGUE_PORT_PROVIDER,
        FLAGGED_PROGRAMME_HOLD_PORT_PROVIDER,
        { provide: getModelToken(Offer.name), useValue: offers },
        { provide: getModelToken(Brand.name), useValue: {} },
        {
          provide: getModelToken(PartnerFeedBaseline.name),
          useValue: baselines,
        },
        { provide: getModelToken(BrandTermsVersion.name), useValue: {} },
      ],
    }).compile();
    expect(moduleRef.get(OfferCashbackAllowedPort)).toBeInstanceOf(
      MongoOfferCashbackAllowedAdapter,
    );
    expect(moduleRef.get(FlaggedProgrammeHoldPort)).toBeInstanceOf(
      MongoFlaggedProgrammeHoldAdapter,
    );
    const port = moduleRef.get(AffiliateCataloguePort);
    expect(port).toBeInstanceOf(MongoAffiliateCatalogueAdapter);
    const hold = moduleRef.get(FlaggedProgrammeHoldService);
    expect((hold as unknown as HoldInternals).affiliateCatalogue).toBe(port);

    // The Offer stand-in's row has a USD cap, so a THB purchase is held.
    await expect(
      hold.capCurrencyMismatch('involve', {
        offer_id: 6896,
        currency: 'THB',
      }),
    ).resolves.toEqual({ capCurrency: 'USD', purchaseCapCurrency: 'THB' });
    expect(calls).toEqual([
      `Offer.find ${JSON.stringify([
        { offer_id: 6896, source: { $in: ['involve', null] } },
        { currency: 1, cap_currency: 1, max_cap: 1, upsize_max_cap: 1 },
      ])}`,
    ]);
    await expect(port.readFeedBaseline('involve')).resolves.toBe(4321);
    await moduleRef.close();
  });
});
