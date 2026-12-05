import { readFileSync } from 'node:fs';
import path from 'node:path';

import 'reflect-metadata';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PROPERTY_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { BrandReadPort } from 'src/brand/brand-read.port';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import {
  MongoOfferPublicCmsReadAdapter,
  OFFER_PUBLIC_CMS_READ_PORT_PROVIDER,
} from './offer-public-cms-read.mongo.adapter';
import { OfferPublicCmsReadPort } from './offer-public-cms-read.port';
import { OfferModule } from './offer.module';
import { OfferService } from './offer.service';
import { ALL_BRAND_BANNER_MODEL, Banner } from './schemas/banner.schema';
import { LandingRailConfig } from './schemas/landing-rail-config.schema';
import { Offer } from './schemas/offer.schema';
import { SPECIFIC_PAGE_BANNER_MODEL } from './schemas/specific-page-banner.schema';
import { TopBrandConfig } from './schemas/top-brand-config.schema';

/**
 * #6463 Part 8: OfferModule provides the public CMS read port OfferService
 * reads through. CI boots no Nest app against a database, so the wiring is
 * pinned here: a dropped provider would leave the service's port undefined.
 *
 * The adapter takes eight models. Two of them share the Banner schema and
 * three hold curated or banner documents of the same shape, so a pair
 * swapped, or one named twice, hands the adapter the wrong collection and
 * still compiles and boots. The constructor's tokens are compared as written,
 * and the resolve test gives each token its own stub and reads which stub
 * each field of the adapter holds.
 */
describe('Public CMS read port wiring (#6463 Part 8)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, OfferModule) as unknown[] | undefined) ?? [];

  /** The tokens a class asks for in its constructor, in parameter order. */
  const injectedTokensOf = (cls: unknown): unknown[] =>
    (
      (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, cls) ?? []) as {
        index: number;
        param: unknown;
      }[]
    )
      .slice()
      .sort((a, b) => a.index - b.index)
      .map((dep) => dep.param);

  /** Each field of the adapter and the model token it is given. */
  const FIELDS: Array<[string, string | typeof BrandReadPort]> = [
    ['bannerModel', getModelToken(Banner.name)],
    ['allBrandBannerModel', getModelToken(ALL_BRAND_BANNER_MODEL)],
    ['topBrandConfigModel', getModelToken(TopBrandConfig.name)],
    ['landingRailConfigModel', getModelToken(LandingRailConfig.name)],
    ['offerModel', getModelToken(Offer.name)],
    ['brandRead', BrandReadPort],
    ['conversionModel', getModelToken(Conversion.name)],
    ['specificPageBannerModel', getModelToken(SPECIFIC_PAGE_BANNER_MODEL)],
  ];

  it('lists the Mongo adapter as the public CMS read port provider in OfferModule', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toContain(
      OFFER_PUBLIC_CMS_READ_PORT_PROVIDER,
    );
    expect(OFFER_PUBLIC_CMS_READ_PORT_PROVIDER).toEqual({
      provide: OfferPublicCmsReadPort,
      useClass: MongoOfferPublicCmsReadAdapter,
    });
  });

  it('registers every model the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    for (const [, token] of FIELDS) {
      if (token !== BrandReadPort) expect(tokens).toContain(token);
    }
  });

  it('injects the seven model tokens and the Brand read port in order, the page banner model optional as it was', () => {
    expect(injectedTokensOf(MongoOfferPublicCmsReadAdapter)).toEqual(
      FIELDS.map(([, token]) => token),
    );
    expect(
      Reflect.getMetadata(
        OPTIONAL_DEPS_METADATA,
        MongoOfferPublicCmsReadAdapter,
      ),
    ).toEqual([7]);
  });

  it('asks for the port by type, as a property of OfferService', () => {
    const properties = (
      (Reflect.getMetadata(PROPERTY_DEPS_METADATA, OfferService) ??
        []) as Array<{ key: string; type: unknown }>
    ).map((dep) => [dep.key, dep.type]);

    expect(properties).toContainEqual(['publicCms', OfferPublicCmsReadPort]);
  });

  it('resolves the port from the module provider without a database, each model in its own field', async () => {
    const stubs = Object.fromEntries(
      FIELDS.map(([field]) => [field, { stub: field }]),
    );
    const moduleRef = await Test.createTestingModule({
      providers: [
        OFFER_PUBLIC_CMS_READ_PORT_PROVIDER,
        ...FIELDS.map(([field, token]) => ({
          provide: token,
          useValue: stubs[field],
        })),
      ],
    }).compile();

    try {
      const port = moduleRef.get(OfferPublicCmsReadPort);
      expect(port).toBeInstanceOf(MongoOfferPublicCmsReadAdapter);
      const held = port as unknown as Record<string, unknown>;
      for (const [field, stub] of Object.entries(stubs)) {
        expect(held[field]).toBe(stub);
      }
    } finally {
      await moduleRef.close();
    }
  });

  describe("OfferService's source", () => {
    const source = readFileSync(
      path.join(__dirname, 'offer.service.ts'),
      'utf8',
    );

    it('holds no call on the banner, page banner, all-brands banner or landing rail model', () => {
      for (const field of [
        'bannerModel',
        'specificPageBannerModel',
        'allBrandBannerModel',
        'landingRailConfigModel',
      ]) {
        expect(source).not.toMatch(new RegExp(`\\bthis\\.${field}\\b`));
      }
    });

    it('sends no aggregate: the conversion ranking goes through the port', () => {
      expect(source).not.toMatch(/\.aggregate\s*[<(]/);
    });
  });
});
