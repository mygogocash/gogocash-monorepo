import { Global, Module } from '@nestjs/common';
import { Types, type Connection } from 'mongoose';
import request from 'supertest';

import { AnalyticsService } from 'src/analytics/analytics.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { MongoRateLimitHitStore } from 'src/auth/mongo-rate-limit.store';
import { setSharedRateLimitStore } from 'src/auth/rate-limit.store';
import { InvolveService } from 'src/involve/involve.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import {
  MANUAL_OFFER_ACTIVATION_SOURCE,
  MANUAL_OFFER_ACTIVATION_TTL_INDEX,
} from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { TrackingTapService } from 'src/tracking-tap/tracking-tap.service';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  callLog,
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  loggerWarningLog,
  mongoCommandLog,
} from 'src/test-support/recorded-service-call';

import { GototrackModule } from './gototrack.module';

/**
 * #6398 Part 6. What members and the GoGoTrack agent see from every gototrack
 * route, recorded on the code before the module moves behind the data-access
 * layer. Real `GototrackModule` on a throwaway replica set (`npm run test:mongo`;
 * skipped unless `QA_LOCAL_MONGO_URI` is loopback). Guards, Involve, analytics
 * and tracking-tap are stand-ins; driver commands on the six collections the
 * service touches are pinned per step.
 */
@Module({ imports: [GototrackModule] })
class GototrackRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const MEMBER = '64b000000000000000000001';
const OID = (n: number) =>
  new Types.ObjectId(`64b0${String(n).padStart(20, '0')}`);

const WATCHED = [
  'gogosense_merchants',
  'gogosense_user_settings',
  'gogosense_detection_events',
  'gogosense_activation_events',
  'gogosense_screenshot_jobs',
  'offers',
  'rate_limit_hits',
] as const;

const DETECT_POST = post('/gototrack/detect', {
  method: 'android_package',
  packageName: 'com.shopee.th',
  observedAt: '2026-11-15T05:05:00.000Z',
  platform: 'android',
});

async function storeDown(
  connection: Connection,
  modelName: string,
  method: string,
  replay: (name: string, req: RecordedRequest) => Promise<void>,
  name: string,
  req: RecordedRequest,
): Promise<void> {
  const spy = jest
    .spyOn(connection.model(modelName), method as 'find')
    .mockImplementation(() => {
      throw new Error('mongo down');
    });
  try {
    await replay(name, req);
  } finally {
    spy.mockRestore();
  }
}

const analyticsCalls = callLog();
const tapCalls = callLog();

const involveStandIn = {
  createAffiliate: async () => ({
    deeplink: 'https://invol.co/affiliate/example-track',
    tracking_link: 'https://invol.co/affiliate/example-track',
  }),
};

@Global()
@Module({
  providers: [
    {
      provide: AnalyticsService,
      useValue: {
        capture: (...args: unknown[]) => analyticsCalls.record(args),
      },
    },
  ],
  exports: [AnalyticsService],
})
class AnalyticsStandInModule {}

const caller = { sub: MEMBER };

function get(path: string): RecordedRequest {
  return { method: 'GET', path };
}
function post(path: string, body: unknown): RecordedRequest {
  return { method: 'POST', path, body };
}

const DETECTION_FOR_ACTIVATE = OID(501).toHexString();

describeLocalMongo(
  'gototrack routes, recorded before the port (#6398 Part 6)',
  () => {
    jest.setTimeout(180_000);
    const connRef = (): Connection => connection();
    const { replay, connection, server } = useRecordedApp(
      'gototrack',
      baseMongoUri!,
      {
        modules: [GototrackRecordedModule, AnalyticsStandInModule],
        guards: [FirebaseAuthGuard, TermsAcceptanceGuard],
        user: caller,
        providers: [
          [InvolveService, involveStandIn],
          [
            TrackingTapService,
            {
              recordSuccess: (...args: unknown[]) =>
                tapCalls.record(['ok', ...args]),
              recordFailure: (...args: unknown[]) =>
                tapCalls.record(['fail', ...args]),
              stampResult: (_tap: unknown, result: unknown) => result,
            },
          ],
        ],
        mongo: { monitorCommands: true },
        env: {
          GOGOTRACK_ENABLED: undefined,
          GOTOTRACK_ENABLED: undefined,
        },
        effects: {
          warnings: loggerWarningLog(),
          commands: mongoCommandLog(connRef, WATCHED),
          'AnalyticsService.capture': analyticsCalls.source,
          TrackingTapService: tapCalls.source,
          'rows:gogosense_user_settings': changedRowsIn(
            connRef,
            'gogosense_user_settings',
          ),
          'rows:gogosense_detection_events': changedRowsIn(
            connRef,
            'gogosense_detection_events',
            { omitInsertedId: true },
          ),
          'rows:gogosense_activation_events': changedRowsIn(
            connRef,
            'gogosense_activation_events',
            { omitInsertedId: true },
          ),
          'rows:gogosense_screenshot_jobs': changedRowsIn(
            connRef,
            'gogosense_screenshot_jobs',
            { omitInsertedId: true },
          ),
        },
      },
    );

    beforeAll(async () => {
      const db = connection().db!;
      await db.collection('gogosense_merchants').insertMany([
        {
          merchant_id: 'merchant-shopee',
          brand_id: 'brand-shopee',
          brand_slug: 'shopee',
          merchant_name: 'Shopee',
          android_packages: ['com.shopee.th'],
          domains: ['shopee.co.th'],
          offer_id: 5031,
          network_merchant_id: 103877,
          cashback_rate: '7.5%',
          affiliate_network: 'involve',
          supported_platforms: ['android', 'web'],
          enabled: true,
          confidence_threshold: 0.75,
        },
      ]);
      await db.collection('offers').insertMany([
        {
          _id: OID(100),
          source: 'involve',
          offer_id: 5031,
          merchant_id: 103877,
          offer_name: 'Shopee',
          offer_name_display: 'Shopee',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
          countries_iso: ['TH'],
          commission_store: '7.5%',
          product_type: [],
        },
      ]);
      const models = connection().models;
      await models.GototrackMerchant?.createIndexes();
      await models.GototrackUserSettings?.createIndexes();
      await models.GototrackDetectionEvent?.createIndexes();
      await models.GototrackActivationEvent?.createIndexes();
      await models.GototrackScreenshotJob?.createIndexes();
      await models.Offer?.createIndexes();
      await db.collection('gogosense_activation_events').insertOne({
        _id: OID(900),
        user_id: MEMBER,
        source: MANUAL_OFFER_ACTIVATION_SOURCE,
        merchant_id: 'manual-offer',
        offer_id: 1,
        network_merchant_id: 1,
        deeplink: 'https://invol.co/manual',
        expires_at: new Date('2026-12-01T05:00:00.000Z'),
      });
      const store = new MongoRateLimitHitStore(connection());
      await store.ensureIndexes();
      setSharedRateLimitStore(store);
    });

    afterAll(() => {
      setSharedRateLimitStore(undefined);
    });

    beforeEach(async () => {
      const objectId = Types.ObjectId as unknown as {
        PROCESS_UNIQUE: Uint8Array;
        index: number;
      };
      objectId.PROCESS_UNIQUE = new Uint8Array([4, 1, 5, 9, 2]);
      objectId.index = 0;
      const db = connection().db!;
      await db.collection('gogosense_user_settings').deleteMany({});
      await db.collection('gogosense_detection_events').deleteMany({});
      await db
        .collection('gogosense_activation_events')
        .deleteMany({ source: { $ne: MANUAL_OFFER_ACTIVATION_SOURCE } });
      await db.collection('gogosense_screenshot_jobs').deleteMany({});
      await db.collection('rate_limit_hits').deleteMany({});
      await db.collection('gogosense_user_settings').insertOne({
        user_id: MEMBER,
        enabled: true,
        usage_stats_enabled: true,
        notification_listener_enabled: true,
        screenshot_recovery_enabled: true,
        background_prompts_enabled: false,
      });
    });

    const STEPS: Array<[string, RecordedRequest]> = [
      ['01-merchants-catalog', get('/gototrack/merchants?country=TH')],
      [
        '02-merchants-search-hit',
        get('/gototrack/merchants/search?q=shopee&country=TH'),
      ],
      [
        '03-merchants-search-empty',
        get('/gototrack/merchants/search?q=zzznomatch&country=TH'),
      ],
      [
        '04-detect-package-match',
        post('/gototrack/detect', {
          method: 'android_package',
          packageName: 'com.shopee.th',
          observedAt: '2026-11-15T05:05:00.000Z',
          platform: 'android',
        }),
      ],
      [
        '05-detect-disabled-settings',
        post('/gototrack/detect', {
          method: 'android_package',
          packageName: 'com.shopee.th',
          observedAt: '2026-11-15T05:05:00.000Z',
          platform: 'android',
        }),
      ],
      [
        '06-detect-gate-off',
        post('/gototrack/detect', {
          method: 'android_package',
          packageName: 'com.shopee.th',
          observedAt: '2026-11-15T05:05:00.000Z',
          platform: 'android',
        }),
      ],
      ['07-screenshot-create', post('/gototrack/screenshot', {})],
      [
        '08-screenshot-get-missing',
        get('/gototrack/screenshot/64b000000000000000000099'),
      ],
      ['09-settings-get', get('/gototrack/settings')],
      [
        '10-settings-upsert-partial',
        post('/gototrack/settings', { backgroundPromptsEnabled: true }),
      ],
      ['11-timeline-empty', get('/gototrack/timeline')],
      [
        '12-activate-missing-detection',
        post('/gototrack/activate', {
          merchantId: 'merchant-shopee',
          source: 'gototrack',
        }),
      ],
      [
        '13-agent-merchants-search',
        get('/agent/v1/gototrack/merchants/search?q=shopee'),
      ],
      [
        '14-agent-match-merchant',
        post('/agent/v1/gototrack/match-merchant', {
          packageName: 'com.shopee.th',
          observedAt: '2026-11-15T05:06:00.000Z',
          platform: 'android',
        }),
      ],
      ['15-agent-timeline', get('/agent/v1/gototrack/timeline')],
      [
        '16-activate-happy',
        post('/gototrack/activate', {
          merchantId: 'merchant-shopee',
          source: 'gototrack',
          detectionEventId: DETECTION_FOR_ACTIVATE,
        }),
      ],
      [
        '17-agent-activate-cashback',
        post('/agent/v1/gototrack/activate-cashback', {
          merchantId: 'merchant-shopee',
          source: 'gototrack_agent',
          detectionEventId: DETECTION_FOR_ACTIVATE,
        }),
      ],
      [
        '18-detection-expires-at-stamped',
        post('/gototrack/detect', {
          method: 'android_package',
          packageName: 'com.shopee.th',
          observedAt: '2026-11-15T05:08:00.000Z',
          platform: 'android',
        }),
      ],
      ['19-manual-ttl-index-present', get('/gototrack/settings')],
      [
        '20-detect-usage-stats-disabled',
        post('/gototrack/detect', {
          method: 'android_package',
          packageName: 'com.shopee.th',
          observedAt: '2026-11-15T05:05:01.000Z',
          platform: 'android',
        }),
      ],
      [
        '21-detect-notification-disabled',
        post('/gototrack/detect', {
          method: 'notification',
          notificationText: 'Your Shopee order shipped',
          observedAt: '2026-11-15T05:05:02.000Z',
          platform: 'android',
        }),
      ],
      [
        '22-detect-screenshot-ocr-missing-job',
        post('/gototrack/detect', {
          method: 'screenshot_ocr',
          observedAt: '2026-11-15T05:05:03.000Z',
          platform: 'android',
        }),
      ],
      [
        '23-detect-screenshot-ocr-invalid-job',
        post('/gototrack/detect', {
          method: 'screenshot_ocr',
          screenshotJobId: OID(998).toHexString(),
          observedAt: '2026-11-15T05:05:04.000Z',
          platform: 'android',
        }),
      ],
      [
        '24-detect-screenshot-ocr-found',
        post('/gototrack/detect', {
          method: 'screenshot_ocr',
          screenshotJobId: OID(601).toHexString(),
          observedAt: '2026-11-15T05:05:05.000Z',
          platform: 'android',
        }),
      ],
      [
        '25-detect-invalid-body',
        post('/gototrack/detect', {
          method: 'not_a_method',
          observedAt: '2026-11-15T05:05:06.000Z',
          platform: 'android',
        }),
      ],
      ['26-screenshot-recovery-disabled', post('/gototrack/screenshot', {})],
      [
        '27-screenshot-get-expired',
        get(`/gototrack/screenshot/${OID(602).toHexString()}`),
      ],
      ['28-detection-ttl-index-present', get('/gototrack/settings')],
      ['29-screenshot-ttl-index-present', get('/gototrack/settings')],
      ['30-timeline-with-rows', get('/gototrack/timeline')],
    ];

    async function runStep(name: string, req: RecordedRequest) {
      if (name === '05-detect-disabled-settings') {
        await connection()
          .db!.collection('gogosense_user_settings')
          .updateOne({ user_id: MEMBER }, { $set: { enabled: false } });
      }
      if (name === '06-detect-gate-off') {
        process.env.GOGOTRACK_ENABLED = 'false';
      }
      if (
        name === '16-activate-happy' ||
        name === '17-agent-activate-cashback'
      ) {
        await connection()
          .db!.collection('gogosense_detection_events')
          .insertOne({
            _id: OID(501),
            user_id: MEMBER,
            merchant_id: 'merchant-shopee',
            network_merchant_id: 103877,
            matched: true,
            detection_method: 'android_package',
            observed_at: new Date('2026-11-15T05:00:00.000Z'),
            expires_at: new Date('2026-02-13T05:00:00.000Z'),
            confidence_score: 1,
            recommended_action: 'activate',
          });
      }
      if (name === '20-detect-usage-stats-disabled') {
        await connection()
          .db!.collection('gogosense_user_settings')
          .updateOne(
            { user_id: MEMBER },
            { $set: { usage_stats_enabled: false } },
          );
      }
      if (name === '21-detect-notification-disabled') {
        await connection()
          .db!.collection('gogosense_user_settings')
          .updateOne(
            { user_id: MEMBER },
            { $set: { notification_listener_enabled: false } },
          );
      }
      if (name === '24-detect-screenshot-ocr-found') {
        await connection()
          .db!.collection('gogosense_screenshot_jobs')
          .insertOne({
            _id: OID(601),
            user_id: MEMBER,
            status: 'pending',
            expires_at: new Date('2026-12-01T05:00:00.000Z'),
          });
      }
      if (name === '26-screenshot-recovery-disabled') {
        await connection()
          .db!.collection('gogosense_user_settings')
          .updateOne(
            { user_id: MEMBER },
            { $set: { screenshot_recovery_enabled: false } },
          );
      }
      if (name === '27-screenshot-get-expired') {
        await connection()
          .db!.collection('gogosense_screenshot_jobs')
          .insertOne({
            _id: OID(602),
            user_id: MEMBER,
            status: 'pending',
            expires_at: new Date('2020-01-01T00:00:00.000Z'),
          });
      }
      if (name === '30-timeline-with-rows') {
        await connection()
          .db!.collection('gogosense_detection_events')
          .insertOne({
            _id: OID(701),
            user_id: MEMBER,
            merchant_id: 'merchant-shopee',
            network_merchant_id: 103877,
            matched: true,
            detection_method: 'android_package',
            observed_at: new Date('2026-11-15T05:00:00.000Z'),
            expires_at: new Date('2026-02-13T05:00:00.000Z'),
            recommended_action: 'activate',
          });
        await connection()
          .db!.collection('gogosense_activation_events')
          .insertOne({
            _id: OID(702),
            user_id: MEMBER,
            merchant_id: 'merchant-shopee',
            source: 'gototrack',
            offer_id: 5031,
            network_merchant_id: 103877,
            deeplink: 'https://invol.co/prior',
            detection_event_id: OID(701),
          });
      }
      const assertTtlIndex = async (
        collection: string,
        indexName: string,
      ): Promise<void> => {
        const indexes = await connection().db!.collection(collection).indexes();
        const ttl = indexes.find((ix) => ix.name === indexName);
        if (!ttl || ttl.expireAfterSeconds !== 0) {
          throw new Error(`missing TTL index ${indexName} on ${collection}`);
        }
      };
      if (name === '19-manual-ttl-index-present') {
        await assertTtlIndex(
          'gogosense_activation_events',
          MANUAL_OFFER_ACTIVATION_TTL_INDEX,
        );
      }
      if (name === '28-detection-ttl-index-present') {
        await assertTtlIndex(
          'gogosense_detection_events',
          'ttl_gototrack_detection_event',
        );
      }
      if (name === '29-screenshot-ttl-index-present') {
        await assertTtlIndex(
          'gogosense_screenshot_jobs',
          'ttl_gototrack_screenshot_job',
        );
      }
      try {
        await replay(name, req);
      } finally {
        if (name === '06-detect-gate-off') delete process.env.GOGOTRACK_ENABLED;
      }
    }

    it.each(STEPS)('%s', async (name, req) => runStep(name, req));

    it('31-merchants-catalog-store-failure', () =>
      storeDown(
        connection(),
        'GototrackMerchant',
        'find',
        replay,
        '31-merchants-catalog-store-failure',
        get('/gototrack/merchants?country=TH'),
      ));

    it('32-detect-write-store-failure', () =>
      storeDown(
        connection(),
        'GototrackDetectionEvent',
        'create',
        replay,
        '32-detect-write-store-failure',
        DETECT_POST,
      ));

    it('33-settings-get-store-failure', () =>
      storeDown(
        connection(),
        'GototrackUserSettings',
        'findOne',
        replay,
        '33-settings-get-store-failure',
        get('/gototrack/settings'),
      ));

    it('34-settings-post-store-failure', () =>
      storeDown(
        connection(),
        'GototrackUserSettings',
        'findOneAndUpdate',
        replay,
        '34-settings-post-store-failure',
        post('/gototrack/settings', { usageStatsEnabled: false }),
      ));

    it('35-timeline-store-failure', () =>
      storeDown(
        connection(),
        'GototrackDetectionEvent',
        'find',
        replay,
        '35-timeline-store-failure',
        get('/gototrack/timeline'),
      ));

    it('36-screenshot-create-store-failure', () =>
      storeDown(
        connection(),
        'GototrackScreenshotJob',
        'create',
        replay,
        '36-screenshot-create-store-failure',
        post('/gototrack/screenshot', {}),
      ));

    it('37-screenshot-get-store-failure', () =>
      storeDown(
        connection(),
        'GototrackScreenshotJob',
        'findOne',
        replay,
        '37-screenshot-get-store-failure',
        get(`/gototrack/screenshot/${OID(603).toHexString()}`),
      ));

    it('38-activate-write-store-failure', async () => {
      await connection()
        .db!.collection('gogosense_detection_events')
        .insertOne({
          _id: OID(503),
          user_id: MEMBER,
          merchant_id: 'merchant-shopee',
          network_merchant_id: 103877,
          matched: true,
          detection_method: 'android_package',
          observed_at: new Date('2026-11-15T05:00:00.000Z'),
          expires_at: new Date('2026-02-13T05:00:00.000Z'),
          recommended_action: 'activate',
        });
      return storeDown(
        connection(),
        'GototrackActivationEvent',
        'create',
        replay,
        '38-activate-write-store-failure',
        post('/gototrack/activate', {
          merchantId: 'merchant-shopee',
          source: 'gototrack',
          detectionEventId: OID(503).toHexString(),
        }),
      );
    });

    it('39-detect-rate-limited', async () => {
      for (let hit = 0; hit < 30; hit += 1) {
        await request(server())
          .post('/gototrack/detect')
          .send({
            method: 'android_package',
            packageName: 'com.shopee.th',
            observedAt: '2026-11-15T05:09:00.000Z',
            platform: 'android',
          })
          .expect((res) => {
            if (res.status !== 201 && res.status !== 400) {
              throw new Error(
                `burn detect expected 201 or 400, got ${res.status}`,
              );
            }
          });
      }
      await replay('39-detect-rate-limited', DETECT_POST);
    });

    it('40-activate-rate-limited', async () => {
      for (let hit = 0; hit < 10; hit += 1) {
        await request(server())
          .post('/gototrack/activate')
          .send({})
          .expect(400);
      }
      await replay(
        '40-activate-rate-limited',
        post('/gototrack/activate', {
          merchantId: 'merchant-shopee',
          source: 'gototrack',
        }),
      );
    });
  },
);
