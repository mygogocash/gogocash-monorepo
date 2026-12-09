import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  OPTIONAL_PROPERTY_DEPS_METADATA,
  PROPERTY_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import {
  AFFILIATE_CATALOGUE_PORT_PROVIDER,
  MongoAffiliateCatalogueAdapter,
} from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { AffiliateCataloguePort } from 'src/affiliate/affiliate-catalogue.port';
import { planCapCurrencyWrite } from 'src/affiliate/cap-currency-guard';
import { PartnerFeedBaseline } from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { Brand } from 'src/brand/schemas/brand.schema';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  MongoOptimiseAdapter,
  OPTIMISE_PORT_PROVIDER,
} from './optimise.mongo.adapter';
import { OptimiseModule } from './optimise.module';
import { OptimisePort } from './optimise.port';

/**
 * #6398 Part 7a, #6896 review M1: the Optimise adapter reads the short-list
 * baseline, runs the hide sweep and settles held currencies through the
 * injected catalogue port, as production wires it. OptimiseModule lists the
 * port's provider and registers both models its adapter injects; the Optimise
 * adapter takes the port as a required argument and injects no baseline
 * model; and the catalogue adapter gets each model by its own token. Each
 * token has its own stand-in that logs and answers in its own name, so a
 * crossed `@InjectModel`, a dropped provider or a model fallback fails here,
 * in PR CI.
 */
const PORT_INDEX = 2;
const PROGRAM_ID = 'optimise-program-1';

function standIns(calls: string[]) {
  const offers = {
    updateOne: async (filter: unknown) => {
      calls.push(`Offer.updateOne ${JSON.stringify(filter)}`);
      return { matchedCount: 1 };
    },
  };
  const baselines = {
    findOne: (filter: unknown) => {
      calls.push(`PartnerFeedBaseline.findOne ${JSON.stringify(filter)}`);
      return {
        lean: () => ({
          exec: async () => ({ _id: 'optimise', last_good_count: 4321 }),
        }),
      };
    },
  };
  return { offers, baselines };
}

function registeredModelTokens(): unknown[] {
  return (
    (Reflect.getMetadata(MODULE_METADATA.IMPORTS, OptimiseModule) as
      unknown[] | undefined) ?? []
  )
    .flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers ?? [],
    )
    .map((provider) => provider?.provide);
}

describe("the Optimise adapter's catalogue port wiring (#6398 Part 7a)", () => {
  it('lists the Optimise port and the catalogue port in OptimiseModule, with both models the catalogue adapter injects', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      OptimiseModule,
    ) as unknown[];
    expect(providers).toContain(OPTIMISE_PORT_PROVIDER);
    expect(providers).toContain(AFFILIATE_CATALOGUE_PORT_PROVIDER);
    expect(registeredModelTokens()).toEqual(
      expect.arrayContaining([
        getModelToken(Offer.name),
        getModelToken(PartnerFeedBaseline.name),
      ]),
    );
  });

  it('takes the port as a required argument and injects no baseline model', () => {
    const paramtypes = Reflect.getMetadata(
      'design:paramtypes',
      MongoOptimiseAdapter,
    ) as unknown[];
    expect(paramtypes).toHaveLength(4);
    expect(paramtypes[PORT_INDEX]).toBe(AffiliateCataloguePort);
    expect(
      (Reflect.getMetadata(OPTIONAL_DEPS_METADATA, MongoOptimiseAdapter) ??
        []) as number[],
    ).toEqual([3]);
    const declared = (
      (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, MongoOptimiseAdapter) ??
        []) as Array<{ index: number; param: unknown }>
    )
      .map((entry) => [entry.index, entry.param])
      .sort(([a], [b]) => (a as number) - (b as number));
    expect(declared).toEqual([
      [0, getModelToken(Offer.name)],
      [1, getModelToken(Deeplink.name)],
      [3, getModelToken(FeeRate.name)],
    ]);
    expect(declared.map(([index]) => index)).not.toContain(PORT_INDEX);
  });

  it('refuses to boot without the catalogue port', async () => {
    const boot = Test.createTestingModule({
      providers: [OPTIMISE_PORT_PROVIDER],
    })
      .useMocker((token) => (token === AffiliateCataloguePort ? undefined : {}))
      .compile();
    await expect(boot).rejects.toThrow(AffiliateCataloguePort.name);
  });

  it('builds the catalogue adapter from the Offer token at index 0 and the PartnerFeedBaseline token at index 1', () => {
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

  it('#6398 Part 7c > registers Brand, which the adapter takes as a required property', () => {
    expect(registeredModelTokens()).toContain(getModelToken(Brand.name));
    expect(
      Reflect.getMetadata(
        PROPERTY_DEPS_METADATA,
        MongoAffiliateCatalogueAdapter,
      ),
    ).toContainEqual({ key: 'brands', type: getModelToken(Brand.name) });
    expect(
      Reflect.getMetadata(
        OPTIONAL_PROPERTY_DEPS_METADATA,
        MongoAffiliateCatalogueAdapter,
      ) ?? [],
    ).not.toContain('brands');
  });

  it('#6398 Part 8 > registers FeeRate, which the adapter takes as an optional property beside the required Brand', () => {
    expect(registeredModelTokens()).toContain(getModelToken(FeeRate.name));
    expect(
      Reflect.getMetadata(
        PROPERTY_DEPS_METADATA,
        MongoAffiliateCatalogueAdapter,
      ),
    ).toEqual([
      { key: 'brands', type: getModelToken(Brand.name) },
      { key: 'feeRates', type: getModelToken(FeeRate.name) },
    ]);
    expect(
      Reflect.getMetadata(
        OPTIONAL_PROPERTY_DEPS_METADATA,
        MongoAffiliateCatalogueAdapter,
      ),
    ).toEqual(['feeRates']);
  });

  it('reads the baseline from the PartnerFeedBaseline model and settles on the Offer model, through the injected adapter', async () => {
    const calls: string[] = [];
    const { offers, baselines } = standIns(calls);
    const moduleRef = await Test.createTestingModule({
      providers: [
        OPTIMISE_PORT_PROVIDER,
        AFFILIATE_CATALOGUE_PORT_PROVIDER,
        { provide: getModelToken(Offer.name), useValue: offers },
        { provide: getModelToken(Deeplink.name), useValue: {} },
        { provide: getModelToken(Brand.name), useValue: {} },
        {
          provide: getModelToken(PartnerFeedBaseline.name),
          useValue: baselines,
        },
        { provide: getModelToken(FeeRate.name), useValue: {} },
      ],
    }).compile();
    const port = moduleRef.get(AffiliateCataloguePort);
    expect(port).toBeInstanceOf(MongoAffiliateCatalogueAdapter);
    const optimise = moduleRef.get(OptimisePort);
    expect(optimise).toBeInstanceOf(MongoOptimiseAdapter);
    expect(
      (optimise as unknown as { affiliateCatalogue: unknown })
        .affiliateCatalogue,
    ).toBe(port);

    await expect(optimise.readFeedBaseline()).resolves.toEqual({
      count: 4321,
      unavailable: false,
    });
    const before = {
      _id: PROGRAM_ID,
      currency: 'THB',
      max_cap: 0,
      upsize_max_cap: 0,
    };
    await expect(
      optimise.settleHeldCurrency(
        planCapCurrencyWrite('on', before, { currency: 'SGD' }),
        before,
        [],
      ),
    ).resolves.toEqual({ currency: 'SGD' });
    expect(calls).toEqual([
      `PartnerFeedBaseline.findOne ${JSON.stringify({ _id: 'optimise' })}`,
      `Offer.updateOne ${JSON.stringify({
        _id: PROGRAM_ID,
        max_cap: { $not: { $gt: 0 } },
        upsize_max_cap: { $not: { $gt: 0 } },
      })}`,
    ]);
    await moduleRef.close();
  });
});
