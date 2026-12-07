import 'reflect-metadata';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { BrandGrouping } from 'src/admin/brand-grouping/brand-grouping.schema';
import { CatalogProduct } from 'src/catalog/schemas/catalog-product.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { BrandTermsVersion } from 'src/withdraw/schemas/brand-terms-version.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  BRAND_OPS_PORT_PROVIDER,
  MongoBrandOpsAdapter,
} from './brand-ops.mongo.adapter';
import { BrandOpsPort } from './brand-ops.port';
import { BrandModule } from './brand.module';
import { BrandService } from './brand.service';
import { AffiliateProductImport } from './schemas/affiliate-product-import.schema';
import { Brand } from './schemas/brand.schema';

const PORT_INDEX = 11;

describe('BrandService ops port wiring (Wave 4D-2)', () => {
  it('registers BRAND_OPS_PORT_PROVIDER in BrandModule', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, BrandModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toContain(BRAND_OPS_PORT_PROVIDER);
    expect(BRAND_OPS_PORT_PROVIDER).toEqual({
      provide: BrandOpsPort,
      useClass: MongoBrandOpsAdapter,
    });
  });

  it('injects BrandOpsPort non-optionally on BrandService with zero Mongoose model tokens', () => {
    const paramTypes = Reflect.getMetadata(
      'design:paramtypes',
      BrandService,
    ) as unknown[];
    const optional =
      (Reflect.getMetadata(OPTIONAL_DEPS_METADATA, BrandService) as
        number[] | undefined) ?? [];
    const declared =
      (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, BrandService) as
        unknown[] | undefined) ?? [];

    expect(paramTypes[PORT_INDEX]).toBe(BrandOpsPort);
    expect(optional).not.toContain(PORT_INDEX);
    expect(declared).toEqual([]);
  });

  it('injects the seven models into MongoBrandOpsAdapter with BrandTermsVersion optional', async () => {
    const optional =
      (Reflect.getMetadata(OPTIONAL_DEPS_METADATA, MongoBrandOpsAdapter) as
        number[] | undefined) ?? [];
    expect(optional).toEqual([6]);

    const declared = (
      (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, MongoBrandOpsAdapter) ??
        []) as Array<{ index: number; param: unknown }>
    )
      .sort((a, b) => a.index - b.index)
      .map((entry) => entry.param);
    expect(declared).toEqual([
      getModelToken(Brand.name),
      getModelToken(Offer.name),
      getModelToken(AffiliateProductImport.name),
      getModelToken(CatalogProduct.name),
      getModelToken(FeeRate.name),
      getModelToken(BrandGrouping.name),
      getModelToken(BrandTermsVersion.name),
    ]);

    const moduleRef = await Test.createTestingModule({
      providers: [
        BRAND_OPS_PORT_PROVIDER,
        ...[
          Brand,
          Offer,
          AffiliateProductImport,
          CatalogProduct,
          FeeRate,
          BrandGrouping,
          BrandTermsVersion,
        ].map((model) => ({
          provide: getModelToken(model.name),
          useValue: {},
        })),
      ],
    }).compile();

    expect(moduleRef.get(BrandOpsPort)).toBeInstanceOf(MongoBrandOpsAdapter);
    await moduleRef.close();
  });
});
