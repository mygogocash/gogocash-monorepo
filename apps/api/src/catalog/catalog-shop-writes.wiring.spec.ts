import { ConflictException, NotFoundException } from '@nestjs/common';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
} from '@nestjs/common/constants';
import { Types } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import type { AdminGeoAccess } from 'src/admin/scope/admin-geo-scope';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { BrandReadModule } from '../brand/brand-read.module';
import { BrandReadPort } from '../brand/brand-read.port';
import { BRAND_WRITE_PORT_PROVIDER } from '../brand/brand-write.mongo.adapter';
import { BrandWritePort } from '../brand/brand-write.port';
import { openTransactionSession } from '../brand/testing/open-transaction-session';
import { CatalogBannersPort } from './catalog-banners.port';
import { CatalogProductsPort } from './catalog-products.port';
import { CatalogModule } from './catalog.module';
import { CatalogService } from './catalog.service';
import type { CreateCatalogProductDto } from './dto/catalog.dto';

/**
 * #6464 Part K5: CatalogService saves a shop and reads the brand and its
 * programs for its country-team checks and activity rows only through
 * `BrandReadPort` and `BrandWritePort`; it holds no model. The recordings
 * pin the wire commands of the shop save. This pins the wiring, and what no
 * recording reaches: a country team's check inside the Brand import
 * approval reads in the approval's own transaction.
 */
const BRAND = new Types.ObjectId('64640b5d0000000000000a01');
const ADMIN = { userId: 'admin-1', email: 'ops@example.invalid' };
const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

type Read = Pick<
  BrandReadPort,
  | 'findCatalogBrand'
  | 'listCatalogProgramCountries'
  | 'isShopSlugHeldByOtherBrand'
  | 'isEnabledBrand'
>;

function ports(overrides: Partial<Read> = {}) {
  const read = {
    findCatalogBrand: jest.fn<
      ReturnType<Read['findCatalogBrand']>,
      Parameters<Read['findCatalogBrand']>
    >(async () => ({
      _id: BRAND,
      brand_name: 'Tea',
      is_global: false,
      default_country: 'TH',
    })),
    listCatalogProgramCountries: jest.fn<
      ReturnType<Read['listCatalogProgramCountries']>,
      Parameters<Read['listCatalogProgramCountries']>
    >(async () => [{ _id: new Types.ObjectId(), countries_iso: ['VN'] }]),
    isShopSlugHeldByOtherBrand: jest.fn<
      ReturnType<Read['isShopSlugHeldByOtherBrand']>,
      Parameters<Read['isShopSlugHeldByOtherBrand']>
    >(async () => false),
    isEnabledBrand: jest.fn<
      ReturnType<Read['isEnabledBrand']>,
      Parameters<Read['isEnabledBrand']>
    >(async () => true),
    ...overrides,
  };
  const setShopFields = jest.fn<
    ReturnType<BrandWritePort['setShopFields']>,
    Parameters<BrandWritePort['setShopFields']>
  >(async (id, fields) => ({
    _id: id,
    brand_name: 'Tea',
    ...fields,
  }));
  const products = {
    isSlugTaken: jest.fn(async () => false),
    create: jest.fn(async (document: Record<string, unknown>) => ({
      _id: new Types.ObjectId(),
      ...document,
    })),
  };
  const adminActivity = { append: jest.fn(async () => undefined) };
  const service = new CatalogService(
    {} as never,
    products as never,
    read as never,
    { setShopFields } as never,
    adminActivity as never,
  );
  return { service, read, setShopFields, products, adminActivity };
}

describe('CatalogService shop writes through the Brand ports (#6464 Part K5)', () => {
  it('provides the MongoDB write port in CatalogModule, beside the read port module', () => {
    expect(
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, CatalogModule),
    ).toContain(BRAND_WRITE_PORT_PROVIDER);
    expect(
      Reflect.getMetadata(MODULE_METADATA.IMPORTS, CatalogModule),
    ).toContain(BrandReadModule);
  });

  it('takes the ports as required constructor arguments, and no model', () => {
    expect(Reflect.getMetadata(PARAMTYPES_METADATA, CatalogService)).toEqual([
      CatalogBannersPort,
      CatalogProductsPort,
      BrandReadPort,
      BrandWritePort,
      AdminActivityService,
    ]);
    expect(Reflect.getMetadata(OPTIONAL_DEPS_METADATA, CatalogService)).toEqual(
      [4],
    );
  });

  it('checks the shop slug against the other brands, writes the built fields, and records the activity from the port reads', async () => {
    const { service, read, setShopFields, adminActivity } = ports();

    const shop = await service.updateShop(
      BRAND.toHexString(),
      { shop_slug: 'new-tea-shop', shop_visible: false },
      ADMIN,
    );

    expect(read.isShopSlugHeldByOtherBrand).toHaveBeenCalledWith(
      'new-tea-shop',
      BRAND,
    );
    expect(setShopFields).toHaveBeenCalledTimes(1);
    expect(setShopFields).toHaveBeenCalledWith(BRAND, {
      updated_by: ADMIN.email,
      shop_slug: 'new-tea-shop',
      shop_visible: false,
      fulfillment_owner: 'gogocash',
    });
    expect(shop).toEqual(
      expect.objectContaining({ _id: BRAND, shop_slug: 'new-tea-shop' }),
    );
    // Head office checks nothing; the activity row reads the brand and its
    // programs, outside any transaction.
    expect(read.findCatalogBrand.mock.calls).toEqual([[BRAND]]);
    expect(read.listCatalogProgramCountries.mock.calls).toEqual([[BRAND]]);
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'catalog.shop.updated',
        entity_id: String(BRAND),
        metadata: expect.objectContaining({
          market: ['TH', 'VN'],
          brand_id: String(BRAND),
        }),
      }),
    );
  });

  it('refuses a shop slug another brand holds with a conflict, and writes nothing', async () => {
    const { service, setShopFields, adminActivity } = ports({
      isShopSlugHeldByOtherBrand: jest.fn(async () => true),
    });

    await expect(
      service.updateShop(BRAND.toHexString(), { shop_slug: 'taken' }, ADMIN),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(setShopFields).not.toHaveBeenCalled();
    expect(adminActivity.append).not.toHaveBeenCalled();
  });

  it('answers not found when the write finds no brand, and records nothing', async () => {
    const { service, setShopFields, adminActivity } = ports();
    setShopFields.mockResolvedValueOnce(null);

    await expect(
      service.updateShop(BRAND.toHexString(), { shop_visible: true }, ADMIN),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(adminActivity.append).not.toHaveBeenCalled();
  });

  it("stops a country team's save when the brand is missing, before its programs and the write", async () => {
    const { service, read, setShopFields } = ports({
      findCatalogBrand: jest.fn(async () => null),
    });

    await expect(
      service.updateShop(
        BRAND.toHexString(),
        { shop_visible: true },
        ADMIN,
        TH_ACCESS,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(read.listCatalogProgramCountries).not.toHaveBeenCalled();
    expect(setShopFields).not.toHaveBeenCalled();
  });

  it("joins the import approval's transaction for both country-team reads", async () => {
    const { service, read } = ports();
    const session = openTransactionSession({ id: 'approval-session' });

    await service.createProductInSession(
      {
        title: 'Jasmine tin',
        slug: 'jasmine-tin',
        brand_id: BRAND.toHexString(),
        default_sku: 'JAS-1',
        price_amount: 120,
        currency: 'thb',
        inventory_quantity: 4,
        status: 'draft',
      } as CreateCatalogProductDto,
      ADMIN,
      session as never,
      TH_ACCESS,
    );

    const tokens: Array<TransactionToken | undefined> = [
      read.findCatalogBrand.mock.calls[0]?.[1],
      read.listCatalogProgramCountries.mock.calls[0]?.[1],
    ];
    expect(read.findCatalogBrand).toHaveBeenCalledTimes(1);
    expect(read.listCatalogProgramCountries).toHaveBeenCalledTimes(1);
    expect(read.findCatalogBrand.mock.calls[0]?.[0]).toEqual(BRAND);
    expect(read.listCatalogProgramCountries.mock.calls[0]?.[0]).toEqual(BRAND);
    for (const tx of tokens) {
      expect(tx).toBeDefined();
      expect(mongoSessionOf(tx as TransactionToken)).toBe(session);
    }
  });
});
