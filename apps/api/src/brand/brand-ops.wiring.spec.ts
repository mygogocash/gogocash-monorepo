import 'reflect-metadata';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import { BrandGrouping } from 'src/admin/brand-grouping/brand-grouping.schema';
import { CatalogProduct } from 'src/catalog/schemas/catalog-product.schema';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Offer } from 'src/offer/schemas/offer.schema';
import { BrandTermsVersion } from 'src/withdraw/schemas/brand-terms-version.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  BRAND_OPS_PORT_PROVIDER,
  MongoBrandOpsAdapter,
} from './brand-ops.mongo.adapter';
import { BrandOpsPort } from './brand-ops.port';
import { PostgresBrandOpsAdapter } from './brand-ops.postgres.adapter';
import { BrandModule } from './brand.module';
import { BrandService } from './brand.service';
import { AffiliateProductImport } from './schemas/affiliate-product-import.schema';
import { Brand } from './schemas/brand.schema';

const VALID_POSTGRES_URL =
  'postgresql://' + 'user:placeholder@localhost:5432/test?sslmode=require';

const fakePool = {
  query: jest.fn(),
  connect: jest.fn(),
  end: jest.fn(),
} as unknown as Pool;

const PORT_INDEX = 11;

describe('BrandService ops port wiring (Wave 4D-2)', () => {
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
  });

  it('registers BRAND_OPS_PORT_PROVIDER and DataAccessModule in BrandModule', () => {
    const imports =
      (Reflect.getMetadata(MODULE_METADATA.IMPORTS, BrandModule) as
        unknown[] | undefined) ?? [];
    expect(imports).toContain(DataAccessModule);
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, BrandModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toContain(BRAND_OPS_PORT_PROVIDER);
    expect(BRAND_OPS_PORT_PROVIDER).toEqual(
      expect.objectContaining({
        provide: BrandOpsPort,
        useFactory: expect.any(Function),
      }),
    );
  });

  it('switches to PostgresBrandOpsAdapter on DATA_STORE=postgres and fails closed without POSTGRES_POOL', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = VALID_POSTGRES_URL;

    const okRef = await Test.createTestingModule({
      providers: [
        { provide: POSTGRES_POOL, useValue: fakePool },
        BRAND_OPS_PORT_PROVIDER,
      ],
    }).compile();
    expect(okRef.get(BrandOpsPort)).toBeInstanceOf(PostgresBrandOpsAdapter);
    await okRef.close();

    await expect(
      Test.createTestingModule({
        providers: [BRAND_OPS_PORT_PROVIDER],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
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
