import type { Provider } from '@nestjs/common';
import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  MODULE_METADATA,
  PARAMTYPES_METADATA,
  PATH_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { decodeHomeFeedCursor } from '@gogocash/contracts';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';
import { MongoBrandReadAdapter } from 'src/brand/brand-read.mongo.adapter';
import { BrandReadPort } from 'src/brand/brand-read.port';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { InvolveCampaign } from 'src/involve-xtra/schemas/involve-campaign.schema';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { HomeFeedController } from './home-feed.controller';
import {
  HOME_FEED_PORT_PROVIDER,
  MongoHomeFeedAdapter,
} from './home-feed.mongo.adapter';
import { HomeFeedPort } from './home-feed.port';
import { PostgresHomeFeedAdapter } from './home-feed.postgres.adapter';
import { HOME_FEED_ENABLED_ENV, HomeFeedService } from './home-feed.service';
import { OfferController } from './offer.controller';
import { OfferModule } from './offer.module';
import { OfferService } from './offer.service';
import { Coupon } from './schemas/coupon.schema';
import { Offer } from './schemas/offer.schema';

function chainModel(rows: unknown[]) {
  const chain = {
    select: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn(() => Promise.resolve(rows)),
  };
  return { find: jest.fn().mockReturnValue(chain) };
}

const handler = HomeFeedController.prototype.getHomeFeed;

describe('HomeFeedController metadata', () => {
  it('is a public, rate-limited GET /offer/home-feed', () => {
    expect(Reflect.getMetadata(PATH_METADATA, HomeFeedController)).toBe(
      'offer',
    );
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe('home-feed');
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.GET,
    );
    const guards = [
      ...(Reflect.getMetadata(GUARDS_METADATA, HomeFeedController) ?? []),
      ...(Reflect.getMetadata(GUARDS_METADATA, handler) ?? []),
    ];
    expect(guards).toEqual([RateLimitGuard]);
    expect(Reflect.getMetadata(RATE_LIMIT_KEY, handler)).toEqual({
      windowMs: 60_000,
      max: 60,
    });
  });
});

describe('OfferModule registration', () => {
  it('registers the feed controller before OfferController and its :id route', () => {
    const controllers: unknown[] =
      Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, OfferModule) ?? [];
    const feed = controllers.indexOf(HomeFeedController);
    const offer = controllers.indexOf(OfferController);
    expect(feed).toBeGreaterThanOrEqual(0);
    expect(offer).toBeGreaterThan(feed);
  });

  it('provides the feed service, HomeFeedPort via createStorePortProvider, and the guard it uses', () => {
    const providers: unknown[] =
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, OfferModule) ?? [];
    expect(
      Reflect.getMetadata(MODULE_METADATA.IMPORTS, OfferModule) ?? [],
    ).toContain(DataAccessModule);
    expect(providers).toEqual(
      expect.arrayContaining([
        HomeFeedService,
        MongoHomeFeedAdapter,
        expect.objectContaining({ provide: HomeFeedPort }),
        RateLimitGuard,
      ]),
    );
    expect(Reflect.getMetadata(PARAMTYPES_METADATA, HomeFeedService)).toEqual([
      HomeFeedPort,
    ]);
  });

  it('switches HomeFeedPort between Mongo and Postgres based on DATA_STORE', async () => {
    const providers = (Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      OfferModule,
    ) ?? []) as Provider[];
    const storeProviders = providers.filter(
      (provider) =>
        provider === MongoHomeFeedAdapter ||
        (typeof provider === 'object' &&
          'provide' in provider &&
          provider.provide === HomeFeedPort),
    );
    const deps = [
      { token: getModelToken(Offer.name), value: chainModel([]) },
      {
        token: BrandReadPort,
        value: MongoBrandReadAdapter.forPublicReads(chainModel([]) as never),
      },
      { token: getModelToken(Coupon.name), value: chainModel([]) },
      { token: getModelToken(InvolveCampaign.name), value: chainModel([]) },
    ].map(({ token, value }) => ({ provide: token, useValue: value }));
    const savedStore = process.env.DATA_STORE;
    const savedPgUrl = process.env.POSTGRES_URL;
    try {
      delete process.env.DATA_STORE;
      const mongoRef = await Test.createTestingModule({
        providers: [...storeProviders, ...deps],
      }).compile();
      expect(mongoRef.get(HomeFeedPort)).toBeInstanceOf(MongoHomeFeedAdapter);
      await mongoRef.close();

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = [
        'postgresql://test_user',
        ':test_password',
        '@db.example.test:5432/gogocash?sslmode=verify-full',
      ].join('');
      const fakePool = { query: jest.fn() } as unknown as Pool;
      const pgRef = await Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: fakePool },
          ...storeProviders,
          ...deps,
        ],
      }).compile();
      expect(pgRef.get(HomeFeedPort)).toBeInstanceOf(PostgresHomeFeedAdapter);
      await pgRef.close();

      await expect(
        Test.createTestingModule({
          providers: [
            { provide: POSTGRES_POOL, useValue: null },
            ...storeProviders,
            ...deps,
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (savedStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = savedStore;
      if (savedPgUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = savedPgUrl;
    }
  });

  it('registers every model token the feed adapter injects', () => {
    const injected = (
      (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, MongoHomeFeedAdapter) ??
        []) as { param: unknown }[]
    ).map((dep) => dep.param);
    expect(injected).toEqual(
      expect.arrayContaining([
        getModelToken(Offer.name),
        BrandReadPort,
        getModelToken(Coupon.name),
        getModelToken(InvolveCampaign.name),
      ]),
    );
    const imports = (Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      OfferModule,
    ) ?? []) as { providers?: { provide?: unknown }[] }[];
    const provided = new Set(
      imports.flatMap((entry) =>
        (entry?.providers ?? []).map((provider) => provider?.provide),
      ),
    );
    for (const token of injected) {
      if (token !== BrandReadPort) expect(provided).toContain(token);
    }
  });
});

describe('GET /offer/home-feed (HTTP, real OfferModule route order)', () => {
  let app: INestApplication;
  const offerService = { findOne: jest.fn() };
  const savedFlag = process.env[HOME_FEED_ENABLED_ENV];
  const offerId = new Types.ObjectId('0000000000000000000000a1');
  const secondOfferId = new Types.ObjectId('0000000000000000000000b1');

  beforeAll(async () => {
    // Same controllers, in the same order, as the real module.
    const controllers = (
      (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, OfferModule) ??
        []) as unknown[]
    ).filter(
      (controller) =>
        controller === HomeFeedController || controller === OfferController,
    ) as never[];
    const pass = { canActivate: () => true };
    const moduleRef = await Test.createTestingModule({
      controllers,
      providers: [
        HOME_FEED_PORT_PROVIDER,
        HomeFeedService,
        RateLimitGuard,
        { provide: OfferService, useValue: offerService },
        { provide: AdminScopeService, useValue: {} },
        {
          provide: getModelToken(Offer.name),
          useValue: chainModel([
            {
              _id: offerId,
              offer_id: 101,
              merchant_id: 201,
              offer_name: 'Alpha',
              countries_iso: ['TH'],
              commission_store: 5,
              tracking_link: 'https://track.example/alpha',
            },
            {
              _id: secondOfferId,
              offer_id: 102,
              merchant_id: 202,
              offer_name: 'Bravo',
              countries_iso: ['TH'],
              commission_store: 3,
            },
          ]),
        },
        {
          provide: BrandReadPort,
          useValue: MongoBrandReadAdapter.forPublicReads(
            chainModel([]) as never,
          ),
        },
        { provide: getModelToken(Coupon.name), useValue: chainModel([]) },
        {
          provide: getModelToken(InvolveCampaign.name),
          useValue: chainModel([]),
        },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(pass)
      .overrideGuard(RolesGuard)
      .useValue(pass)
      .overrideGuard(FirebaseAuthGuard)
      .useValue(pass)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(pass)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    if (savedFlag === undefined) delete process.env[HOME_FEED_ENABLED_ENV];
    else process.env[HOME_FEED_ENABLED_ENV] = savedFlag;
    await app.close();
  });

  beforeEach(() => {
    delete process.env[HOME_FEED_ENABLED_ENV];
  });

  it('answers the flag-off shape with the flag unset, not the :id route', async () => {
    const response = await request(app.getHttpServer())
      .get('/offer/home-feed')
      .expect(200);
    expect(response.body).toEqual({
      items: [],
      nextCursor: null,
      snapshotAt: null,
    });
    expect(offerService.findOne).not.toHaveBeenCalled();
  });

  it('serves a page, then continues from the cursor it issued', async () => {
    process.env[HOME_FEED_ENABLED_ENV] = '1';
    const first = await request(app.getHttpServer())
      .get('/offer/home-feed')
      .query({ country: 'TH', limit: '1' })
      .expect(200);
    expect(first.body.items).toEqual([
      expect.objectContaining({
        kind: 'brand',
        id: String(offerId),
        brandId: String(offerId),
        cashbackRate: '5%',
      }),
    ]);
    expect(decodeHomeFeedCursor(first.body.nextCursor)).toEqual(
      expect.objectContaining({ v: 1, offset: 1 }),
    );

    const second = await request(app.getHttpServer())
      .get('/offer/home-feed')
      .query({ country: 'TH', limit: '1', cursor: first.body.nextCursor })
      .expect(200);
    expect(second.body.items).toEqual([
      expect.objectContaining({
        id: String(secondOfferId),
        cashbackRate: '3%',
      }),
    ]);
    expect(second.body.nextCursor).toBeNull();
    expect(JSON.stringify([first.body, second.body])).not.toContain(
      'track.example',
    );
    expect(offerService.findOne).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown key', { country: 'TH', page: '2' }],
    ['a repeated key', 'country=TH&country=VN'],
    ['an over-long country', { country: 'x'.repeat(61) }],
    ['an over-long cursor', { cursor: 'a'.repeat(513) }],
    ['a non-base64url cursor', { cursor: 'abc$def' }],
    ['a padded cursor', { cursor: 'eyJ2IjoxfQ==' }],
    ['an undecodable cursor', { cursor: 'bm90LWpzb24' }],
    ['an over-long limit', { limit: '1234567' }],
  ])('400s %s', async (_label, query) => {
    process.env[HOME_FEED_ENABLED_ENV] = '1';
    await request(app.getHttpServer())
      .get('/offer/home-feed')
      .query(query)
      .expect(400);
  });

  it('still routes /offer/:id to OfferController', async () => {
    offerService.findOne.mockResolvedValueOnce({ _id: 'x' });
    await request(app.getHttpServer())
      .get(`/offer/${String(offerId)}`)
      .expect(200);
    expect(offerService.findOne).toHaveBeenCalledWith(String(offerId));
  });
});
