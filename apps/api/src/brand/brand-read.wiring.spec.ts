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
import type { ListBrandsDto } from './dto/list-brands.dto';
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
  list: BrandService['list'];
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

describe('BrandService lists brands through BrandReadPort (#6464 Part 6)', () => {
  const brandA = new Types.ObjectId();
  const brandB = new Types.ObjectId();
  const brandC = new Types.ObjectId();
  const programId = new Types.ObjectId();
  const hq = { scope: { kind: 'hq' }, countrySet: 'all' } as const;
  const thTeam = {
    scope: { kind: 'country', countryCodes: ['TH'] },
    countrySet: ['TH'],
  } as const;
  const dto = (fields: Partial<ListBrandsDto>) => fields as ListBrandsDto;

  it('in a country with programs required: reads both id lists, pages the brands they share and embeds the programs open there', async () => {
    const port = {
      listBrandIdsWithPrograms: jest.fn().mockResolvedValue([brandA, brandB]),
      listBrandIdsWithProgramsInCountry: jest
        .fn()
        .mockResolvedValue([brandB, brandC]),
      listBrandIdsWithProgramsInCountrySet: jest.fn(),
      listBrandPage: jest.fn().mockResolvedValue({
        rows: [
          {
            _id: brandB,
            brand_name: 'Klook',
            is_global: false,
            disabled: false,
          },
        ],
        total: 6,
      }),
      listBrandListVariants: jest.fn().mockResolvedValue([
        {
          _id: programId,
          brand_id: brandB,
          offer_name: 'Klook TH',
          countries: 'Thailand',
        },
      ]),
    };
    const service = serviceWith(port);

    const result = await service.list(
      dto({
        page: 2,
        limit: 5,
        search: 'kl',
        is_global: 'false',
        country: 'Thailand',
        without_offer: 'false',
      }),
      hq as never,
    );

    expect(port.listBrandIdsWithProgramsInCountry).toHaveBeenCalledWith(
      'Thailand',
    );
    expect(port.listBrandPage).toHaveBeenCalledWith({
      skip: 5,
      limit: 5,
      search: 'kl',
      isGlobal: false,
      ids: { only: [brandB] },
    });
    expect(port.listBrandListVariants).toHaveBeenCalledWith(
      [brandB],
      'Thailand',
    );
    expect(port.listBrandIdsWithProgramsInCountrySet).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      page: 2,
      limit: 5,
      total: 6,
      totalPages: 2,
    });
    expect(result.data).toHaveLength(1);
    expect(result.data[0]).toMatchObject({ brand_name: 'Klook' });
    expect(result.data[0].variants).toEqual([
      expect.objectContaining({ _id: programId, offer_name: 'Klook TH' }),
    ]);
  });

  it("for a country team: reads the team's program brands and pages the global brands or those", async () => {
    const port = {
      listBrandIdsWithPrograms: jest.fn(),
      listBrandIdsWithProgramsInCountry: jest.fn(),
      listBrandIdsWithProgramsInCountrySet: jest
        .fn()
        .mockResolvedValue([brandA]),
      listBrandPage: jest.fn().mockResolvedValue({ rows: [], total: 0 }),
      listBrandListVariants: jest.fn().mockResolvedValue([]),
    };
    const service = serviceWith(port);

    await expect(service.list(dto({}), thTeam as never)).resolves.toMatchObject(
      { data: [], total: 0, totalPages: 1 },
    );

    expect(port.listBrandIdsWithProgramsInCountrySet).toHaveBeenCalledWith([
      'TH',
    ]);
    expect(port.listBrandPage).toHaveBeenCalledWith({
      skip: 0,
      limit: 20,
      globalOrIds: [brandA],
    });
    expect(port.listBrandListVariants).toHaveBeenCalledWith([], undefined);
    expect(port.listBrandIdsWithPrograms).not.toHaveBeenCalled();
    expect(port.listBrandIdsWithProgramsInCountry).not.toHaveBeenCalled();
  });

  it('without programs, in a country: pages every brand but those with programs, by default country', async () => {
    const port = {
      listBrandIdsWithPrograms: jest.fn().mockResolvedValue([brandA]),
      listBrandIdsWithProgramsInCountry: jest.fn(),
      listBrandIdsWithProgramsInCountrySet: jest.fn(),
      listBrandPage: jest.fn().mockResolvedValue({ rows: [], total: 0 }),
      listBrandListVariants: jest.fn().mockResolvedValue([]),
    };
    const service = serviceWith(port);

    await service.list(
      dto({ without_offer: 'true', country: 'Vietnam' }),
      hq as never,
    );

    expect(port.listBrandPage).toHaveBeenCalledWith({
      skip: 0,
      limit: 20,
      ids: { except: [brandA] },
      defaultCountry: 'Vietnam',
    });
    expect(port.listBrandIdsWithProgramsInCountry).not.toHaveBeenCalled();
    expect(port.listBrandIdsWithProgramsInCountrySet).not.toHaveBeenCalled();
  });

  it('stops before the page when programs are required and no program has a brand', async () => {
    const port = {
      listBrandIdsWithPrograms: jest.fn().mockResolvedValue([]),
      listBrandPage: jest.fn(),
      listBrandListVariants: jest.fn(),
    };
    const service = serviceWith(port);

    await expect(
      service.list(dto({ without_offer: 'false' }), hq as never),
    ).resolves.toEqual({
      data: [],
      page: 1,
      limit: 20,
      total: 0,
      totalPages: 1,
    });
    expect(port.listBrandPage).not.toHaveBeenCalled();
    expect(port.listBrandListVariants).not.toHaveBeenCalled();
  });

  it('propagates a port failure instead of answering an empty list', async () => {
    const service = serviceWith({
      listBrandIdsWithPrograms: jest.fn(),
      listBrandPage: jest.fn().mockRejectedValue(new Error('store down')),
      listBrandListVariants: jest.fn(),
    });

    await expect(service.list(dto({}), hq as never)).rejects.toThrow(
      'store down',
    );
  });
});
