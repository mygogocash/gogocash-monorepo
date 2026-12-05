import { NotFoundException } from '@nestjs/common';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
} from '@nestjs/common/constants';
import { Types, type ClientSession } from 'mongoose';

import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { BRAND_READ_PORT_PROVIDER } from './brand-read.mongo.adapter';
import { BrandReadModule } from './brand-read.module';
import { BrandReadPort } from './brand-read.port';
import { BrandModule } from './brand.module';
import { BrandService } from './brand.service';
import { openTransactionSession } from './testing/open-transaction-session';

/**
 * #6464 Part 4: BrandService's guards and helpers read through
 * `BrandReadPort` and no longer touch the Brand, Offer or FeeRate model. The
 * service here has only the port: any model access throws.
 */
const PORT_INDEX = 16;

function noModel(name: string): unknown {
  return new Proxy(
    {},
    {
      get(_target, key) {
        throw new Error(`${name} model touched: ${String(key)}`);
      },
    },
  );
}

type Guards = {
  loadBulkPlatformFeePercent(): Promise<number>;
  loadMemberRateFeePercent(): Promise<number>;
  assertSlugAvailability(
    brandSlug: string | undefined,
    shopSlug: string | undefined,
    excludeBrandId?: Types.ObjectId,
    session?: ClientSession,
  ): Promise<void>;
  assertExistingBrandMutable(id: string, access: unknown): Promise<void>;
};

function serviceWith(port: Partial<BrandReadPort>): Guards {
  const service = Object.create(BrandService.prototype) as Record<
    string,
    unknown
  >;
  service.brandModel = noModel('Brand');
  service.offerModel = noModel('Offer');
  service.feeRateModel = noModel('FeeRate');
  service.brandRead = port;
  return service as unknown as Guards;
}

describe('BrandService reads its guards through BrandReadPort (#6464 Part 4)', () => {
  it('exports the MongoDB read port for BrandModule and its consumers', () => {
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, BrandModule)).toContain(
      BrandReadModule,
    );
    expect(
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, BrandReadModule),
    ).toContain(BRAND_READ_PORT_PROVIDER);
    expect(
      Reflect.getMetadata(MODULE_METADATA.EXPORTS, BrandReadModule),
    ).toContain(BrandReadPort);
  });

  it('takes the port as a required constructor argument', () => {
    const params = Reflect.getMetadata(
      PARAMTYPES_METADATA,
      BrandService,
    ) as unknown[];
    expect(params[PORT_INDEX]).toBe(BrandReadPort);
    const optional =
      (Reflect.getMetadata(OPTIONAL_DEPS_METADATA, BrandService) as
        number[] | undefined) ?? [];
    expect(optional).not.toContain(PORT_INDEX);
  });

  it('reads the Fee Structure percent through the port', async () => {
    const findFeeStructureSystem = jest
      .fn()
      .mockResolvedValue({ _id: new Types.ObjectId(), system: 12 });
    const service = serviceWith({ findFeeStructureSystem });
    await expect(service.loadBulkPlatformFeePercent()).resolves.toBe(12);
    await expect(service.loadMemberRateFeePercent()).resolves.toBe(12);
    expect(findFeeStructureSystem).toHaveBeenCalledTimes(2);
  });

  it('reads the brand for a scope check through the port, and stops when it is missing', async () => {
    const findBrandForScopeCheck = jest.fn().mockResolvedValue(null);
    const listProgramCountries = jest.fn();
    const service = serviceWith({
      findBrandForScopeCheck,
      listProgramCountries,
    });
    const id = new Types.ObjectId();
    await expect(
      service.assertExistingBrandMutable(String(id), {
        scope: { kind: 'country', countryCodes: ['TH'] },
        countrySet: ['TH'],
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(findBrandForScopeCheck).toHaveBeenCalledWith(id);
    expect(listProgramCountries).not.toHaveBeenCalled();
  });

  it("joins the caller's transaction for both slug checks, and sends no token without a session", async () => {
    const seen: Array<[string, TransactionToken | undefined]> = [];
    const service = serviceWith({
      isBrandSlugTaken: jest.fn(async (_slug, _except, tx) => {
        seen.push(['brand', tx]);
        return false;
      }),
      isShopSlugTaken: jest.fn(async (_slug, _except, tx) => {
        seen.push(['shop', tx]);
        return false;
      }),
    });
    const session = openTransactionSession({ id: 'caller-session' });

    await service.assertSlugAvailability(
      'klook',
      'klook-shop',
      undefined,
      session as unknown as ClientSession,
    );
    expect(seen.map(([kind]) => kind)).toEqual(['brand', 'shop']);
    for (const [, tx] of seen) {
      expect(tx).toBeDefined();
      expect(mongoSessionOf(tx!)).toBe(session);
    }

    seen.length = 0;
    await service.assertSlugAvailability('klook', 'klook-shop');
    expect(seen).toEqual([
      ['brand', undefined],
      ['shop', undefined],
    ]);
  });
});
