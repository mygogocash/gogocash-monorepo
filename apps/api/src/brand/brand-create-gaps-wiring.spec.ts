import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AffiliateProviderRegistry } from 'src/affiliate/affiliate-provider.registry';
import { BrandGrouping } from 'src/admin/brand-grouping/brand-grouping.schema';
import { CatalogService } from 'src/catalog/catalog.service';
import { CatalogProduct } from 'src/catalog/schemas/catalog-product.schema';
import { CountriesService } from 'src/countries/countries.service';
import { Category } from 'src/offer/schemas/category.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { PolicyMediaAssetRegistryService } from 'src/policy/policy-media-asset-registry.service';
import { PolicyMediaWriteService } from 'src/policy/policy-media-write.service';
import { ProgrammeRulesService } from 'src/programme-rules/programme-rules.service';
import { BrandTermsVersion } from 'src/withdraw/schemas/brand-terms-version.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  BRAND_CATEGORY_LIST_PORT_PROVIDER,
  MongoBrandCategoryListAdapter,
} from './brand-category-list.mongo.adapter';
import { BrandCategoryListPort } from './brand-category-list.port';
import { BrandCategoryResolver } from './brand-category-resolver';
import {
  BRAND_COUNTRIES_PORT_PROVIDER,
  MongoBrandCountriesAdapter,
} from './brand-countries.mongo.adapter';
import { BrandCountriesPort } from './brand-countries.port';
import { BrandCountriesService } from './brand-countries.service';
import { BRAND_READ_PORT_PROVIDER } from './brand-read.mongo.adapter';
import { BRAND_WRITE_PORT_PROVIDER } from './brand-write.mongo.adapter';
import { BRAND_ROUTES_PORT_PROVIDER } from './brand-routes.mongo.adapter';
import { BRAND_OPS_PORT_PROVIDER } from './brand-ops.mongo.adapter';
import { BrandModule } from './brand.module';
import { BrandService } from './brand.service';
import { AffiliateProductImport } from './schemas/affiliate-product-import.schema';
import { BrandRoute } from './schemas/brand-route.schema';
import { Brand } from './schemas/brand.schema';

/*
 * #4365 (BE-26), review round 2 finding M1: the category check and the
 * country routes moved out of the founder-locked brand.service.ts into
 * providers of their own. BrandService keeps a model-less fallback resolver
 * for specs that build it by hand, so this pins that Nest injects the module's
 * resolver (with the category model) and the country registry; otherwise
 * every Create brand with a category would answer 503.
 */

describe('Brand create gaps wiring (#4365)', () => {
  it('registers the resolver and the country service in BrandModule', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      BrandModule,
    ) as unknown[];
    expect(providers).toEqual(
      expect.arrayContaining([
        BrandCategoryResolver,
        BRAND_CATEGORY_LIST_PORT_PROVIDER,
        BrandCountriesService,
        BRAND_COUNTRIES_PORT_PROVIDER,
      ]),
    );
  });

  it('injects the category model into the resolver BrandService uses, and the registry into the country service', async () => {
    const shopping = { _id: new Types.ObjectId(), name: 'Shopping' };
    const categoryModel = {
      find: jest.fn(() => ({
        select: jest.fn().mockReturnThis(),
        maxTimeMS: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([shopping]),
      })),
    };
    const countries = { listIso2Codes: jest.fn().mockResolvedValue(['TH']) };
    const models = [
      Brand,
      Offer,
      BrandRoute,
      AffiliateProductImport,
      CatalogProduct,
      FeeRate,
      BrandGrouping,
      BrandTermsVersion,
    ].map((model) => ({ provide: getModelToken(model.name), useValue: {} }));
    const services = [
      CatalogService,
      CategoryIntegrityService,
      PolicyMediaAssetRegistryService,
      PolicyMediaWriteService,
      AdminActivityService,
      AffiliateProviderRegistry,
      ProgrammeRulesService,
    ].map((service) => ({ provide: service, useValue: {} }));

    const moduleRef = await Test.createTestingModule({
      providers: [
        BrandService,
        BrandCategoryResolver,
        BRAND_CATEGORY_LIST_PORT_PROVIDER,
        BrandCountriesService,
        BRAND_COUNTRIES_PORT_PROVIDER,
        // #6464 Part 4: BrandService's read port.
        BRAND_READ_PORT_PROVIDER,
        // #6464 Part 5: BrandService's write port.
        BRAND_WRITE_PORT_PROVIDER,
        // #6464 Part 8: BrandService's route write port.
        BRAND_ROUTES_PORT_PROVIDER,
        // Wave 4D-2: BrandService's remaining store reads and writes.
        BRAND_OPS_PORT_PROVIDER,
        ...models,
        ...services,
        { provide: getModelToken(Category.name), useValue: categoryModel },
        { provide: CountriesService, useValue: countries },
      ],
    }).compile();

    const resolver = moduleRef.get(BrandCategoryResolver);
    const brandService = moduleRef.get(BrandService);
    expect(
      (brandService as unknown as { categoryResolver: unknown })
        .categoryResolver,
    ).toBe(resolver);
    await expect(resolver.resolveForWrite(['shopping'])).resolves.toEqual([
      'Shopping',
    ]);
    expect(categoryModel.find).toHaveBeenCalledTimes(1);
    // #6464 Part 2: the resolver reads the list through the port, whose
    // adapter holds the category model.
    const categoryList = moduleRef.get(BrandCategoryListPort);
    expect(categoryList).toBeInstanceOf(MongoBrandCategoryListAdapter);
    expect(
      (resolver as unknown as { categoryList: unknown }).categoryList,
    ).toBe(categoryList);
    expect(
      (categoryList as unknown as { categoryModel: unknown }).categoryModel,
    ).toBe(categoryModel);

    const brandCountries = moduleRef.get(BrandCountriesService);
    expect(
      (brandCountries as unknown as { countries: unknown }).countries,
    ).toBe(countries);
    // #6464 Part 3: the country service reads brands through the port.
    const port = moduleRef.get(BrandCountriesPort);
    expect(port).toBeInstanceOf(MongoBrandCountriesAdapter);
    expect((brandCountries as unknown as { port: unknown }).port).toBe(port);
    // Each model token reaches its own slot (a distinct stand-in per token).
    const injected = port as unknown as {
      brandModel: unknown;
      offerModel: unknown;
    };
    expect(injected.brandModel).toBe(moduleRef.get(getModelToken(Brand.name)));
    expect(injected.offerModel).toBe(moduleRef.get(getModelToken(Offer.name)));
    expect(injected.brandModel).not.toBe(injected.offerModel);
  });
});
