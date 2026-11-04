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

import { BrandCategoryResolver } from './brand-category-resolver';
import { BrandCountriesService } from './brand-countries.service';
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
      expect.arrayContaining([BrandCategoryResolver, BrandCountriesService]),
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
        BrandCountriesService,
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

    const brandCountries = moduleRef.get(BrandCountriesService);
    expect(
      (brandCountries as unknown as { countries: unknown }).countries,
    ).toBe(countries);
  });
});
