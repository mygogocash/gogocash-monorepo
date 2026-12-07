import { NotFoundException } from '@nestjs/common';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
} from '@nestjs/common/constants';
import type { FactoryProvider } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import {
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { storedMediaAsset } from 'src/test-support/stored-media-asset';

import { MongoBrandWriteAdapter } from './brand-write.mongo.adapter';
import {
  type BrandMediaFields,
  type NewBrandFields,
  type StoredBrandRow,
  BrandWritePort,
} from './brand-write.port';
import { PostgresBrandWriteAdapter } from './brand-write.postgres.adapter';
import { BrandModule } from './brand.module';
import { BrandService } from './brand.service';
import { Brand } from './schemas/brand.schema';
import { openTransactionSession } from './testing/open-transaction-session';

/**
 * #6464 Part 5: BrandService's brand create (legacy and fenced), the media
 * create's and media update's owner commits and their committed-owner reads
 * go through `BrandWritePort`, and no longer touch the Brand model. The
 * service here has only the ports: any model access throws. Each write that
 * runs inside a caller's session-form transaction must join it through a
 * token for that very session.
 */
const PORT_INDEX = 17;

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

type Row = Record<string, unknown>;

type CreateBrand = BrandWritePort['createBrand'];
type SetBrandMedia = BrandWritePort['setBrandMedia'];
type CommittedBrand = BrandWritePort['committedBrand'];

/** A whole stored brand, as the port answers one. */
function storedBrandRow(
  id: Types.ObjectId,
  brand_name: string,
  extra: Readonly<Record<string, unknown>> = {},
): StoredBrandRow {
  return {
    _id: id,
    brand_name,
    brand_slug: 'klook',
    is_global: false,
    description: '',
    categories: [],
    disabled: false,
    route_mode: 'legacy',
    ...extra,
  };
}

const LOGO = storedMediaAsset('https://media.gogocash.co/brands/wire.webp');
const COVER = storedMediaAsset(
  'https://media.gogocash.co/brand-banners/wire.webp',
);
const FILE = {
  originalname: 'wire.png',
  mimetype: 'image/png',
  size: 3,
  buffer: Buffer.from('png'),
} as Express.Multer.File;

function serviceWith(write: Partial<BrandWritePort>) {
  const session = openTransactionSession({ id: 'caller-session' });
  const deps = {
    categoryIntegrity: {
      withNormalWrite: jest.fn(
        (branches: {
          legacy: () => Promise<unknown>;
          enforced: () => Promise<unknown>;
        }) => branches.enforced(),
      ),
      withIntegrityMutation: jest.fn(
        (writer: (session: unknown) => Promise<unknown>) => writer(session),
      ),
    },
    policyMediaWrite: {
      execute: jest.fn(
        async (input: {
          commit: (assets: Row, session: unknown) => Promise<unknown>;
          readCommittedOwner: () => Promise<unknown>;
        }) => {
          committed.push(
            await input.commit({ logo: LOGO, banner: COVER }, session),
          );
          committedReads.push(await input.readCommittedOwner());
          return committed[committed.length - 1];
        },
      ),
    },
  };
  const committed: unknown[] = [];
  const committedReads: unknown[] = [];
  const service = Object.create(BrandService.prototype) as Record<
    string,
    unknown
  >;
  service.brandModel = noModel('Brand');
  service.offerModel = noModel('Offer');
  service.feeRateModel = noModel('FeeRate');
  service.categoryIntegrity = deps.categoryIntegrity;
  service.policyMediaWrite = deps.policyMediaWrite;
  service.mediaRegistry = { touchAttachInSession: jest.fn() };
  service.adminActivity = { append: jest.fn() };
  service.categoryResolver = {
    resolveForWrite: jest.fn(async () => undefined),
  };
  service.brandRead = {
    isBrandSlugTaken: jest.fn(async () => false),
    isShopSlugTaken: jest.fn(async () => false),
  };
  service.brandWrite = write;
  return {
    service: service as unknown as BrandService,
    session,
    deps,
    committed,
    committedReads,
  };
}

describe('BrandService writes brands through BrandWritePort (#6464 Part 5)', () => {
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
  });

  it('wires BrandWritePort via createStorePortProvider in BrandModule (Mongo default and fail-closed Postgres)', async () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      BrandModule,
    ) as unknown[];
    expect(imports).toContain(DataAccessModule);

    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      BrandModule,
    ) as unknown[];
    expect(providers).toContain(MongoBrandWriteAdapter);
    const writeProvider = providers.find(
      (p): p is FactoryProvider =>
        typeof p === 'object' &&
        p !== null &&
        'provide' in p &&
        (p as { provide?: unknown }).provide === BrandWritePort,
    );
    expect(writeProvider).toBeDefined();

    delete process.env.DATA_STORE;
    const mongoMod = await Test.createTestingModule({
      providers: [
        MongoBrandWriteAdapter,
        writeProvider!,
        { provide: getModelToken(Brand.name), useValue: {} },
      ],
    }).compile();
    expect(mongoMod.get(BrandWritePort)).toBeInstanceOf(MongoBrandWriteAdapter);

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = [
      'postgresql://test_user',
      ':test_password',
      '@db.example.test:5432/gogocash?sslmode=verify-full',
    ].join('');
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
    } as unknown as Pool;
    const pgMod = await Test.createTestingModule({
      providers: [
        { provide: POSTGRES_POOL, useValue: fakePool },
        MongoBrandWriteAdapter,
        writeProvider!,
        { provide: getModelToken(Brand.name), useValue: {} },
      ],
    }).compile();
    expect(pgMod.get(BrandWritePort)).toBeInstanceOf(PostgresBrandWriteAdapter);

    await expect(
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: null },
          MongoBrandWriteAdapter,
          writeProvider!,
          { provide: getModelToken(Brand.name), useValue: {} },
        ],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });

  it('takes the port as a required constructor argument', () => {
    const params = Reflect.getMetadata(
      PARAMTYPES_METADATA,
      BrandService,
    ) as unknown[];
    expect(params[PORT_INDEX]).toBe(BrandWritePort);
    const optional =
      (Reflect.getMetadata(OPTIONAL_DEPS_METADATA, BrandService) as
        number[] | undefined) ?? [];
    expect(optional).not.toContain(PORT_INDEX);
  });

  it('creates a brand on the legacy path through the port, outside any run, and answers the row', async () => {
    const row = storedBrandRow(new Types.ObjectId(), 'Klook');
    const createBrand = jest.fn<
      ReturnType<CreateBrand>,
      Parameters<CreateBrand>
    >(async () => row);
    const { service, deps } = serviceWith({ createBrand });
    deps.categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
      legacy(),
    );

    await expect(
      service.create({ brand_name: 'Klook', brand_slug: 'klook' } as never),
    ).resolves.toBe(row);

    expect(createBrand).toHaveBeenCalledTimes(1);
    expect(createBrand).toHaveBeenCalledWith(
      { brand_name: 'Klook', brand_slug: 'klook' },
      null,
    );
    expect(deps.categoryIntegrity.withIntegrityMutation).not.toHaveBeenCalled();
  });

  it("creates a brand on the fenced path through the port, in the integrity mutation's own transaction", async () => {
    const row = storedBrandRow(new Types.ObjectId(), 'Klook');
    const seen: Array<TransactionToken | null> = [];
    const createBrand = jest.fn<
      ReturnType<CreateBrand>,
      Parameters<CreateBrand>
    >(async (_fields: NewBrandFields, tx: TransactionToken | null) => {
      seen.push(tx);
      return row;
    });
    const { service, session } = serviceWith({ createBrand });

    await expect(
      service.create({ brand_name: 'Klook', brand_slug: 'klook' } as never),
    ).resolves.toBe(row);

    expect(createBrand).toHaveBeenCalledWith(
      { brand_name: 'Klook', brand_slug: 'klook' },
      expect.anything(),
    );
    expect(seen).toHaveLength(1);
    expect(mongoSessionOf(seen[0]!)).toBe(session);
  });

  it("commits a media create's brand through the port in the media write's transaction, and reads the committed owner by the same id", async () => {
    const tokens: Array<TransactionToken | null> = [];
    const createBrand = jest.fn<
      ReturnType<CreateBrand>,
      Parameters<CreateBrand>
    >(async (fields: NewBrandFields, tx: TransactionToken | null) => {
      tokens.push(tx);
      return storedBrandRow(fields._id as Types.ObjectId, 'Klook', fields);
    });
    const committedBrand = jest.fn<
      ReturnType<CommittedBrand>,
      Parameters<CommittedBrand>
    >(async (id: Types.ObjectId) => storedBrandRow(id, 'read back'));
    const { service, session, committedReads } = serviceWith({
      createBrand,
      committedBrand,
    });

    await service.createWithMedia(
      { brand_name: 'Klook', brand_slug: 'klook' } as never,
      { logo: [FILE], banner: [FILE] },
    );

    expect(createBrand).toHaveBeenCalledTimes(1);
    const [fields] = createBrand.mock.calls[0] as unknown as [Row];
    expect(fields).toStrictEqual({
      brand_name: 'Klook',
      brand_slug: 'klook',
      _id: expect.any(Types.ObjectId),
      logo: LOGO.url,
      logo_asset: LOGO,
      banner: COVER.url,
      banner_asset: COVER,
    });
    expect(mongoSessionOf(tokens[0]!)).toBe(session);
    expect(committedBrand).toHaveBeenCalledTimes(1);
    const [readId] = committedBrand.mock.calls[0] as unknown as [
      Types.ObjectId,
    ];
    expect(String(readId)).toBe(String(fields._id));
    expect(committedReads).toEqual([storedBrandRow(readId, 'read back')]);
  });

  it("commits a media update through the port in the media write's transaction, and reads the committed owner by the brand's id", async () => {
    const brandId = new Types.ObjectId();
    const tokens: TransactionToken[] = [];
    const setBrandMedia = jest.fn<
      ReturnType<SetBrandMedia>,
      Parameters<SetBrandMedia>
    >(
      async (
        id: Types.ObjectId,
        fields: BrandMediaFields,
        tx: TransactionToken,
      ) => {
        tokens.push(tx);
        return storedBrandRow(id, 'Klook', fields);
      },
    );
    const committedBrand = jest.fn<
      ReturnType<CommittedBrand>,
      Parameters<CommittedBrand>
    >(async (id: Types.ObjectId) => storedBrandRow(id, 'read back'));
    const { service, session } = serviceWith({ setBrandMedia, committedBrand });

    const answer = await service.updateMedia(String(brandId), {
      logo: [FILE],
      banner: [FILE],
    });

    expect(setBrandMedia).toHaveBeenCalledTimes(1);
    const [id, fields] = setBrandMedia.mock.calls[0] as unknown as [
      Types.ObjectId,
      Row,
    ];
    expect(String(id)).toBe(String(brandId));
    expect(fields).toStrictEqual({
      logo: LOGO.url,
      logo_asset: LOGO,
      banner: COVER.url,
      banner_asset: COVER,
    });
    expect(mongoSessionOf(tokens[0]!)).toBe(session);
    expect(committedBrand).toHaveBeenCalledTimes(1);
    expect(String(committedBrand.mock.calls[0]![0])).toBe(String(brandId));
    expect(answer).toEqual(
      expect.objectContaining({ brand_name: 'Klook', logo: LOGO.url }),
    );
  });

  it('answers 404 inside the commit when the port finds no brand to update', async () => {
    const setBrandMedia = jest.fn<
      ReturnType<SetBrandMedia>,
      Parameters<SetBrandMedia>
    >(async () => null);
    const committedBrand = jest.fn<
      ReturnType<CommittedBrand>,
      Parameters<CommittedBrand>
    >();
    const { service } = serviceWith({ setBrandMedia, committedBrand });

    await expect(
      service.updateMedia(String(new Types.ObjectId()), { logo: [FILE] }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(committedBrand).not.toHaveBeenCalled();
  });
});
