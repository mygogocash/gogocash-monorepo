import 'reflect-metadata';
import {
  Global,
  INestApplication,
  Logger,
  Module,
  ValidationPipe,
} from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { MongooseModule, getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AppModule } from './app.module';
import { RewardedAdsModule } from './ads/rewarded-ads.module';
import { AnalyticsService } from './analytics/analytics.service';
import { Brand, BrandSchema } from './brand/schemas/brand.schema';
import { SanitisedExceptionFilter } from './common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from './common/validation-pipe.options';
import { DailyCheckinMemberDataService } from './daily-checkin/daily-checkin-member-data.service';
import { DailyCheckinModule } from './daily-checkin/daily-checkin.module';
import { FlashSaleModule } from './flash-sale/flash-sale.module';
import { FloatingWidgetModule } from './floating-widget/floating-widget.module';
import {
  InvolveCampaign,
  InvolveCampaignSchema,
} from './involve-xtra/schemas/involve-campaign.schema';
import { LegalDocumentService } from './legal-documents/legal-document.service';
import { HomeFeedController } from './offer/home-feed.controller';
import { HomeFeedService } from './offer/home-feed.service';
import { OfferController } from './offer/offer.controller';
import { OfferModule } from './offer/offer.module';
import { Coupon, CouponSchema } from './offer/schemas/coupon.schema';
import { Offer, OfferSchema } from './offer/schemas/offer.schema';
import { PdpaModule } from './pdpa/pdpa.module';
import { SavedItemsDataModule } from './saved/saved-items-data.module';
import { SavedItemsMemberDataService } from './saved/saved-items-member-data.service';
import { SavedModule } from './saved/saved.module';
import { UserModule } from './user/user.module';

/**
 * v2 Home engagement wiring (I-api).
 *
 * The route inventory boots AppModule with `preview: true`, which never builds
 * a provider, and there is no harness that boots the whole AppModule without a
 * live Mongo. So this spec proves two things instead:
 *
 * 1. The module graph: AppModule mounts every engagement module, and the two
 *    PDPA duties (erasure in UserModule, export in PdpaModule) can resolve
 *    DailyCheckinMemberDataService. Both inject it `@Optional()`, so a missing
 *    import would skip silently rather than fail the boot.
 * 2. A flag-off boot: the REAL engagement modules build and initialise with
 *    every engagement switch unset, and each public route answers its flag-off
 *    shape through the same global filter and pipe as main.ts, without a
 *    single database call.
 */

const ENGAGEMENT_ENV_KEYS = [
  'DAILY_CHECKIN_ENABLED',
  'DAILY_CHECKIN_COUPON_ENABLED',
  'DAILY_CHECKIN_SCHEDULE',
  'DAILY_CHECKIN_COUPON_TTL_DAYS',
  'HOME_FEED_ENABLED',
  'FLASH_SALE_ENABLED',
  'FLOATING_WIDGET_ENABLED',
  'REWARDED_ADS_ENABLED',
] as const;

function importsOf(moduleClass: unknown): unknown[] {
  return (Reflect.getMetadata(MODULE_METADATA.IMPORTS, moduleClass as object) ??
    []) as unknown[];
}

describe('AppModule engagement wiring (module graph)', () => {
  it.each([
    ['DailyCheckinModule', DailyCheckinModule],
    ['FlashSaleModule', FlashSaleModule],
    ['FloatingWidgetModule', FloatingWidgetModule],
    ['OfferModule (carries the More feed)', OfferModule],
  ])('AppModule imports %s', (_label, moduleClass) => {
    expect(importsOf(AppModule)).toContain(moduleClass);
  });

  it('OfferModule mounts the More feed ahead of OfferController, so GET /offer/:id cannot swallow it', () => {
    const controllers = (Reflect.getMetadata(
      MODULE_METADATA.CONTROLLERS,
      OfferModule,
    ) ?? []) as unknown[];
    expect(controllers).toContain(HomeFeedController);
    expect(controllers.indexOf(HomeFeedController)).toBeLessThan(
      controllers.indexOf(OfferController),
    );
  });

  it.each([
    ['UserModule (account erasure)', UserModule],
    ['PdpaModule (PDPA export)', PdpaModule],
    ['RewardedAdsModule (ad boost)', RewardedAdsModule],
  ])(
    '%s imports DailyCheckinModule — its @Optional injection would otherwise skip silently',
    (_label, moduleClass) => {
      expect(importsOf(moduleClass)).toContain(DailyCheckinModule);
    },
  );

  it('DailyCheckinModule exports the member-data service the PDPA duties inject', () => {
    const exported = (Reflect.getMetadata(
      MODULE_METADATA.EXPORTS,
      DailyCheckinModule,
    ) ?? []) as unknown[];
    expect(exported).toContain(DailyCheckinMemberDataService);
  });

  // Saved shops and saved products: mounted by AppModule, and erased / exported
  // with the account through SavedItemsDataModule. Both PDPA duties inject the
  // member-data service `@Optional()`, so a missing import would skip silently.
  it('AppModule imports SavedModule (saved shops and saved products)', () => {
    expect(importsOf(AppModule)).toContain(SavedModule);
  });

  it.each([
    ['UserModule (account erasure)', UserModule],
    ['PdpaModule (PDPA export)', PdpaModule],
  ])(
    '%s imports SavedItemsDataModule — its @Optional injection would otherwise skip silently',
    (_label, moduleClass) => {
      expect(importsOf(moduleClass)).toContain(SavedItemsDataModule);
    },
  );

  it('SavedItemsDataModule exports the member-data service the PDPA duties inject', () => {
    const exported = (Reflect.getMetadata(
      MODULE_METADATA.EXPORTS,
      SavedItemsDataModule,
    ) ?? []) as unknown[];
    expect(exported).toContain(SavedItemsMemberDataService);
  });
});

/**
 * A query/model stand-in that records every call and resolves to `null`.
 * Boot-time seeds (built-in admin roles, the admin region, the country
 * registry) resolve quietly; the flag-off assertions then require that no
 * public request touched it at all.
 */
function inertModel(name: string, touches: string[]): unknown {
  const chain: unknown = new Proxy(function chainTarget() {}, {
    get(_target, prop) {
      if (prop === 'then') {
        return (resolve: (value: unknown) => void) => resolve(null);
      }
      return () => chain;
    },
    apply: () => chain,
  });
  return new Proxy(function modelTarget() {}, {
    get(_target, prop) {
      if (prop === 'modelName') return name;
      if (prop === 'then') return undefined;
      return (..._args: unknown[]) => {
        touches.push(`${name}.${String(prop)}`);
        return chain;
      };
    },
  });
}

function fakeConnection(touches: string[]) {
  const models: Record<string, unknown> = {};
  return {
    models,
    model(name: string) {
      models[name] ??= inertModel(name, touches);
      return models[name];
    },
  };
}

describe('AppModule engagement wiring (flag-off boot)', () => {
  const touches: string[] = [];
  let bootTouches: string[] = [];
  const saved: Record<string, string | undefined> = {};
  let app: INestApplication | undefined;
  let logSpies: jest.SpyInstance[] = [];

  /**
   * Stands in for exactly what the real boot supplies globally: the Mongo
   * connection (MongooseModule.forRoot), and the @Global AnalyticsModule and
   * LegalDocumentModule exports the Daily Rewards service and guard inject.
   */
  @Global()
  @Module({
    providers: [
      { provide: getConnectionToken(), useValue: fakeConnection(touches) },
      { provide: AnalyticsService, useValue: { capture: jest.fn() } },
      { provide: LegalDocumentService, useValue: {} },
    ],
    exports: [getConnectionToken(), AnalyticsService, LegalDocumentService],
  })
  class GlobalBootStandIns {}

  /** The More feed's slice of OfferModule, over the same connection. */
  @Module({
    imports: [
      MongooseModule.forFeature([
        { name: Offer.name, schema: OfferSchema },
        { name: Brand.name, schema: BrandSchema },
        { name: Coupon.name, schema: CouponSchema },
        { name: InvolveCampaign.name, schema: InvolveCampaignSchema },
      ]),
    ],
    controllers: [HomeFeedController],
    providers: [HomeFeedService],
  })
  class HomeFeedSlice {}

  beforeAll(async () => {
    for (const key of ENGAGEMENT_ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    logSpies = (['log', 'warn', 'error'] as const).map((level) =>
      jest.spyOn(Logger.prototype, level).mockImplementation(() => {}),
    );

    const moduleRef = await Test.createTestingModule({
      imports: [
        GlobalBootStandIns,
        DailyCheckinModule,
        FlashSaleModule,
        FloatingWidgetModule,
        HomeFeedSlice,
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new SanitisedExceptionFilter());
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
    // Boot seeds are allowed; from here on nothing may reach the store.
    bootTouches = [...touches];
    touches.length = 0;
  });

  afterAll(async () => {
    await app?.close();
    for (const key of ENGAGEMENT_ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    for (const spy of logSpies) spy.mockRestore();
  });

  afterEach(() => {
    expect(touches).toEqual([]);
  });

  it('boots the real modules with every switch unset (and the recorder is live: boot seeds were seen)', () => {
    expect(bootTouches).toEqual(
      expect.arrayContaining([expect.stringMatching(/\.updateOne$/)]),
    );
  });

  it('GET /rewards/daily-checkin/schedule answers 404 DAILY_CHECKIN_DISABLED, code intact through the filter', async () => {
    const res = await request(app!.getHttpServer())
      .get('/rewards/daily-checkin/schedule')
      .expect(404);
    expect(res.body).toMatchObject({
      statusCode: 404,
      code: 'DAILY_CHECKIN_DISABLED',
    });
  });

  it.each([
    ['GET', '/rewards/daily-checkin'],
    ['POST', '/rewards/daily-checkin/claim'],
  ] as const)(
    '%s %s answers 404 DAILY_CHECKIN_DISABLED before any auth',
    async (method, path) => {
      const server = request(app!.getHttpServer());
      const res = await (
        method === 'GET' ? server.get(path) : server.post(path).send({})
      ).expect(404);
      expect(res.body).toMatchObject({ code: 'DAILY_CHECKIN_DISABLED' });
    },
  );

  it('GET /offer/home-feed answers the empty page', async () => {
    const res = await request(app!.getHttpServer())
      .get('/offer/home-feed')
      .query({ country: 'TH' })
      .expect(200);
    expect(res.body).toEqual({ items: [], nextCursor: null, snapshotAt: null });
  });

  it('GET /offer/home-feed with a bad cursor keeps HOME_FEED_CURSOR_INVALID through the filter', async () => {
    const res = await request(app!.getHttpServer())
      .get('/offer/home-feed')
      .query({ country: 'TH', cursor: 'not-a-cursor' })
      .expect(400);
    expect(res.body).toMatchObject({ code: 'HOME_FEED_CURSOR_INVALID' });
  });

  it('GET /flash-sale/current answers none, with serverNow always present', async () => {
    const res = await request(app!.getHttpServer())
      .get('/flash-sale/current')
      .query({ country: 'TH' })
      .expect(200);
    expect(res.body).toEqual({
      status: 'none',
      serverNow: expect.any(String),
      campaign: null,
    });
    expect(Number.isNaN(Date.parse(res.body.serverNow))).toBe(false);
  });

  it('GET /floating-widget answers no widget', async () => {
    const res = await request(app!.getHttpServer())
      .get('/floating-widget')
      .query({ country: 'TH' })
      .expect(200);
    expect(res.body).toEqual({ widget: null });
  });
});

describe('AppModule Mongo connection identity (#3015 S1)', () => {
  const URI = 'mongodb://127.0.0.1:27017/gogocash';
  const IDENTITY_ENV_KEYS = [
    'MONGO_URI',
    'MONGO_APP_NAME',
    'RAILWAY_SERVICE_NAME',
  ] as const;
  type IdentityEnv = Partial<
    Record<(typeof IDENTITY_ENV_KEYS)[number], string>
  >;

  /**
   * MongooseModule.forRoot keeps its options in a closure, not in module
   * metadata, and AppModule calls it once at import. So the spec loads a fresh
   * copy of app.module with forRoot spied (calling through) and the given env.
   * No connection opens: the providers are never built.
   */
  function forRootCallsWith(env: IdentityEnv): {
    calls: unknown[][];
    factory: unknown;
  } {
    const saved = new Map<string, string | undefined>();
    for (const key of IDENTITY_ENV_KEYS) {
      saved.set(key, process.env[key]);
      // Blank, not deleted: AppModule's ConfigModule.forRoot copies a local
      // apps/api/.env into absent keys only, and the resolver ignores blanks.
      process.env[key] = env[key] ?? '';
    }
    try {
      let calls: unknown[][] = [];
      let factory: unknown;
      jest.isolateModules(() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.isolateModules() needs require
        const isolated = require('@nestjs/mongoose');
        const spy = jest.spyOn(isolated.MongooseModule, 'forRoot');
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.isolateModules() needs require
          require('./app.module');
          calls = spy.mock.calls.map((call) => [...call]);
          // Read from the same isolated registry as app.module, so the
          // function is the very object forRoot was given.
          // eslint-disable-next-line @typescript-eslint/no-require-imports -- jest.isolateModules() needs require
          factory =
            require('./common/migration-write-fence').legacyWriteFenceConnectionFactory;
        } finally {
          spy.mockRestore();
        }
      });
      return { calls, factory };
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }

  it('announces the Railway service name as the driver appName, keeping lazyConnection', () => {
    const { calls, factory } = forRootCallsWith({
      MONGO_URI: URI,
      RAILWAY_SERVICE_NAME: 'gogocash-worker',
    });
    expect(calls).toEqual([
      [
        URI,
        {
          lazyConnection: true,
          appName: 'gogocash-worker',
          connectionFactory: factory,
        },
      ],
    ]);
  });

  it('lets an appName already in MONGO_URI win by setting no option', () => {
    const uri = `${URI}?appName=from-uri`;
    const { calls, factory } = forRootCallsWith({
      MONGO_URI: uri,
      MONGO_APP_NAME: 'from-env',
      RAILWAY_SERVICE_NAME: 'gogocash-api',
    });
    expect(calls).toEqual([
      [uri, { lazyConnection: true, connectionFactory: factory }],
    ]);
  });
});
