import { Global, Module } from '@nestjs/common';
import { Types, type Connection } from 'mongoose';
import request from 'supertest';

import { AnalyticsModule } from 'src/analytics/analytics.module';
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
import { GototrackUserSettingsSchema } from './schemas/gototrack-user-settings.schema';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';

/**
 * #6398 Part 6. What members and the GoGoTrack agent see from every gototrack
 * route, recorded on the code before the module moves behind the data-access
 * layer. Real `GototrackModule` on a throwaway replica set (`npm run test:mongo`;
 * skipped unless `QA_LOCAL_MONGO_URI` is loopback). Guards, Involve, analytics
 * and tracking-tap are stand-ins; driver commands on the six collections the
 * service touches are pinned per step. The mutant driver is
 * apps/api/scripts/gototrack-recorded-probes.mjs and the alone-step driver is
 * apps/api/scripts/gototrack-recorded-isolation.mjs.
 */
@Module({ imports: [GototrackModule] })
class GototrackRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const STEP_CLOCK = new Date('2099-11-15T05:00:00.000Z');
const FAR_EXPIRY = new Date('2100-06-01T00:00:00.000Z');

const MEMBER = '64b000000000000000000001';
const MEMBER2 = '64b000000000000000000002';
const OID = (n: number) =>
  new Types.ObjectId(`64b0${String(n).padStart(20, '0')}`);

/**
 * Settings upsert-inserts get a pinned `_id` so MongoDB does not mint a
 * server-side ObjectId (policy.recorded.mongo.spec.ts does the same).
 */
const SETTINGS_UPSERT_INSERT_ID = OID(254);
GototrackUserSettingsSchema.pre('findOneAndUpdate', function () {
  if (!this.getOptions().upsert) return;
  const update = this.getUpdate() as
    { $setOnInsert?: Record<string, unknown> } | undefined;
  if (update && typeof update === 'object' && !Array.isArray(update)) {
    update.$setOnInsert = {
      _id: SETTINGS_UPSERT_INSERT_ID,
      ...update.$setOnInsert,
    };
  }
});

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
  observedAt: '2099-11-15T05:05:00.000Z',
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

const createAffiliate = jest.fn(async () => ({
  deeplink: 'https://invol.co/affiliate/example-track',
  tracking_link: 'https://invol.co/affiliate/example-track',
}));

const involveUpstreamError = (status: number) => {
  const error = new Error(
    `Request failed with status code ${status}`,
  ) as Error & {
    response: { status: number; data: { status_code: number } };
  };
  error.response = { status, data: { status_code: status } };
  return error;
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
const DETECTION_FOR_AGENT_ACTIVATE = OID(502).toHexString();

describeLocalMongo(
  'gototrack routes, recorded before the port (#6398 Part 6)',
  () => {
    jest.setTimeout(180_000);
    const connRef = (): Connection => connection();
    const { replay, connection, server } = useRecordedApp(
      'gototrack',
      baseMongoUri!,
      {
        modules: [
          AdminGuardAccountsModule,
          MemberGuardAccountsModule,
          GototrackRecordedModule,
        ],
        standIns: [[AnalyticsModule, AnalyticsStandInModule]],
        guards: [FirebaseAuthGuard, TermsAcceptanceGuard],
        user: caller,
        providers: [
          [InvolveService, { createAffiliate }],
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
          CF_EDGE_SECRET: undefined,
          E2E_DISABLE_RATE_LIMIT: undefined,
          MAINTENANCE_WRITES_FROZEN_ENABLED: undefined,
        },
        effects: {
          warnings: loggerWarningLog(),
          commands: mongoCommandLog(connRef, WATCHED),
          'AnalyticsService.capture': analyticsCalls.source,
          TrackingTapService: tapCalls.source,
          'rows:gogosense_user_settings': changedRowsIn(
            connRef,
            'gogosense_user_settings',
            { omitInsertedId: true },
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
        {
          merchant_id: 'merchant-disabled',
          brand_id: 'brand-disabled',
          brand_slug: 'disabled-shop',
          merchant_name: 'Disabled Shop',
          android_packages: ['com.disabled.shop'],
          domains: ['disabled.example'],
          offer_id: 5099,
          network_merchant_id: 109999,
          cashback_rate: '1%',
          affiliate_network: 'involve',
          supported_platforms: ['android'],
          enabled: false,
          confidence_threshold: 0.75,
        },
        {
          merchant_id: 'merchant-lazada',
          brand_id: 'brand-lazada',
          brand_slug: 'lazada',
          merchant_name: 'Lazada',
          android_packages: [],
          domains: ['lazada.co.th'],
          offer_id: 5042,
          network_merchant_id: 104001,
          cashback_rate: '5%',
          affiliate_network: 'involve',
          supported_platforms: ['android', 'web'],
          enabled: true,
          confidence_threshold: 0.75,
        },
        {
          merchant_id: 'merchant-manual-review',
          brand_id: 'brand-manual',
          brand_slug: 'manual-review',
          merchant_name: 'Manual Review Shop',
          android_packages: ['com.manual.review'],
          domains: [],
          cashback_rate: '3%',
          affiliate_network: 'involve',
          supported_platforms: ['android'],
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
        {
          _id: OID(110),
          source: 'involve',
          offer_id: 5042,
          merchant_id: 104001,
          offer_name: 'Lazada Extra',
          offer_name_display: 'Lazada Extra',
          preview_url: 'https://www.lazada.co.th/shop',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
          countries_iso: ['TH'],
          commission_store: '5%',
          product_type: [],
        },
        {
          _id: OID(111),
          source: 'involve',
          offer_id: 5044,
          merchant_id: 104002,
          offer_name: 'Shopee Alt Programme',
          offer_name_display: 'Shopee',
          preview_url: 'https://shopee.sg/shop',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
          countries_iso: ['TH', 'SG'],
          commission_store: '4%',
          product_type: [],
        },
        {
          _id: OID(112),
          source: 'involve',
          offer_id: 5045,
          merchant_id: 104003,
          offer_name: 'SG Direct',
          offer_name_display: 'SG Direct',
          preview_url: 'https://www.sgdirect.sg/shop',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
          countries_iso: ['SG'],
          commission_store: '6%',
          product_type: [],
        },
        {
          _id: OID(113),
          source: 'involve',
          offer_id: 5046,
          merchant_id: 104004,
          offer_name: 'TH Direct',
          offer_name_display: 'TH Direct',
          preview_url: 'https://www.thdirect.co.th/shop',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
          countries_iso: ['TH'],
          commission_store: '8%',
          product_type: [],
        },
      ]);
      await db.collection('gogosense_screenshot_jobs').insertOne({
        _id: new Types.ObjectId('64b000000000000000000099'),
        user_id: MEMBER2,
        status: 'pending',
        expires_at: FAR_EXPIRY,
      });
      await db.collection('gogosense_user_settings').insertOne({
        user_id: MEMBER2,
        enabled: true,
        usage_stats_enabled: true,
        notification_listener_enabled: true,
        screenshot_recovery_enabled: true,
        background_prompts_enabled: false,
      });
      await db.collection('gogosense_detection_events').insertOne({
        _id: OID(801),
        user_id: MEMBER2,
        merchant_id: 'merchant-shopee',
        network_merchant_id: 103877,
        matched: true,
        detection_method: 'android_package',
        observed_at: new Date('2099-11-01T05:00:00.000Z'),
        expires_at: FAR_EXPIRY,
        recommended_action: 'activate',
      });
      await db.collection('gogosense_activation_events').insertOne({
        _id: OID(802),
        user_id: MEMBER2,
        merchant_id: 'merchant-shopee',
        source: 'gototrack',
        offer_id: 5031,
        network_merchant_id: 103877,
        deeplink: 'https://invol.co/other-member',
        createdAt: new Date('2099-10-01T05:00:00.000Z'),
        updatedAt: new Date('2099-10-01T05:00:00.000Z'),
      });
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
        expires_at: FAR_EXPIRY,
      });
      const store = new MongoRateLimitHitStore(connection());
      await store.ensureIndexes();
      setSharedRateLimitStore(store);
    });

    afterAll(() => {
      setSharedRateLimitStore(undefined);
    });

    beforeEach(async () => {
      delete process.env.GOGOTRACK_ENABLED;
      delete process.env.GOTOTRACK_ENABLED;
      jest.setSystemTime(STEP_CLOCK);
      const objectId = Types.ObjectId as unknown as {
        PROCESS_UNIQUE: Uint8Array;
        index: number;
      };
      objectId.PROCESS_UNIQUE = new Uint8Array([4, 1, 5, 9, 2]);
      objectId.index = 0;
      const db = connection().db!;
      await db.collection('gogosense_merchants').deleteMany({
        merchant_id: 'merchant-disallowed',
      });
      await db.collection('offers').deleteMany({ _id: OID(114) });
      await db.collection('gogosense_user_settings').deleteMany({
        user_id: MEMBER,
      });
      await db.collection('gogosense_detection_events').deleteMany({
        user_id: MEMBER,
      });
      await db.collection('gogosense_activation_events').deleteMany({
        user_id: MEMBER,
        source: { $ne: MANUAL_OFFER_ACTIVATION_SOURCE },
      });
      await db.collection('gogosense_activation_events').deleteMany({
        _id: OID(803),
      });
      await db.collection('gogosense_screenshot_jobs').deleteMany({
        user_id: MEMBER,
      });
      await db.collection('rate_limit_hits').deleteMany({});
      await db.collection('gogosense_user_settings').insertOne({
        _id: OID(255),
        user_id: MEMBER,
        enabled: true,
        usage_stats_enabled: true,
        notification_listener_enabled: true,
        screenshot_recovery_enabled: true,
        background_prompts_enabled: false,
      });
      createAffiliate.mockReset();
      createAffiliate.mockImplementation(async () => ({
        deeplink: 'https://invol.co/affiliate/example-track',
        tracking_link: 'https://invol.co/affiliate/example-track',
      }));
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
          observedAt: '2099-11-15T05:05:00.000Z',
          platform: 'android',
        }),
      ],
      [
        '05-detect-disabled-settings',
        post('/gototrack/detect', {
          method: 'android_package',
          packageName: 'com.shopee.th',
          observedAt: '2099-11-15T05:05:00.000Z',
          platform: 'android',
        }),
      ],
      [
        '06-detect-gate-off',
        post('/gototrack/detect', {
          method: 'android_package',
          packageName: 'com.shopee.th',
          observedAt: '2099-11-15T05:05:00.000Z',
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
      ['11-member-timeline-with-manual-row', get('/gototrack/timeline')],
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
          detectionEventId: DETECTION_FOR_AGENT_ACTIVATE,
          offerId: 5031,
          networkMerchantId: 103877,
        }),
      ],
      [
        '18-detection-expires-at-stamped',
        post('/gototrack/detect', {
          method: 'android_package',
          packageName: 'com.shopee.th',
          observedAt: '2099-11-15T05:08:00.000Z',
          platform: 'android',
        }),
      ],
      ['19-manual-ttl-index-present', get('/gototrack/settings')],
      [
        '20-detect-usage-stats-disabled',
        post('/gototrack/detect', {
          method: 'android_package',
          packageName: 'com.shopee.th',
          observedAt: '2099-11-15T05:05:01.000Z',
          platform: 'android',
        }),
      ],
      [
        '21-detect-notification-disabled',
        post('/gototrack/detect', {
          method: 'notification',
          notificationText: 'Your Shopee order shipped',
          observedAt: '2099-11-15T05:05:02.000Z',
          platform: 'android',
        }),
      ],
      [
        '22-detect-screenshot-ocr-missing-job',
        post('/gototrack/detect', {
          method: 'screenshot_ocr',
          observedAt: '2099-11-15T05:05:03.000Z',
          platform: 'android',
        }),
      ],
      [
        '23-detect-screenshot-ocr-invalid-job',
        post('/gototrack/detect', {
          method: 'screenshot_ocr',
          screenshotJobId: OID(998).toHexString(),
          observedAt: '2099-11-15T05:05:04.000Z',
          platform: 'android',
        }),
      ],
      [
        '24-detect-screenshot-ocr-found',
        post('/gototrack/detect', {
          method: 'screenshot_ocr',
          screenshotJobId: OID(601).toHexString(),
          observedAt: '2099-11-15T05:05:05.000Z',
          platform: 'android',
        }),
      ],
      [
        '25-detect-invalid-body',
        post('/gototrack/detect', {
          method: 'not_a_method',
          observedAt: '2099-11-15T05:05:06.000Z',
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
      [
        '41-activate-gate-off',
        post('/gototrack/activate', {
          merchantId: 'merchant-shopee',
          source: 'gototrack',
          detectionEventId: DETECTION_FOR_ACTIVATE,
        }),
      ],
      [
        '42-activate-consent-off',
        post('/gototrack/activate', {
          merchantId: 'merchant-shopee',
          source: 'gototrack',
          detectionEventId: DETECTION_FOR_ACTIVATE,
        }),
      ],
      [
        '43-activate-unknown-merchant',
        post('/gototrack/activate', {
          merchantId: 'merchant-does-not-exist',
          source: 'gototrack',
          detectionEventId: DETECTION_FOR_ACTIVATE,
        }),
      ],
      [
        '44-activate-merchant-not-activatable',
        post('/gototrack/activate', {
          merchantId: 'merchant-manual-review',
          source: 'gototrack',
          detectionEventId: OID(510).toHexString(),
        }),
      ],
      [
        '45-activate-bad-detection-id',
        post('/gototrack/activate', {
          merchantId: 'merchant-shopee',
          source: 'gototrack',
          detectionEventId: OID(599).toHexString(),
        }),
      ],
      [
        '46-activate-in-flight-409',
        post('/gototrack/activate', {
          merchantId: 'merchant-shopee',
          source: 'gototrack',
          detectionEventId: OID(511).toHexString(),
        }),
      ],
      [
        '47-activate-idempotent-retry',
        post('/gototrack/activate', {
          merchantId: 'merchant-shopee',
          source: 'gototrack',
          detectionEventId: OID(512).toHexString(),
        }),
      ],
      [
        '48-activate-involve-422',
        post('/gototrack/activate', {
          merchantId: 'merchant-shopee',
          source: 'gototrack',
          detectionEventId: OID(513).toHexString(),
        }),
      ],
      [
        '49-activate-involve-502',
        post('/gototrack/activate', {
          merchantId: 'merchant-shopee',
          source: 'gototrack',
          detectionEventId: OID(514).toHexString(),
        }),
      ],
      [
        '50-settings-update-gate-off',
        post('/gototrack/settings', { enabled: true }),
      ],
      [
        '51-agent-search-gate-off',
        get('/agent/v1/gototrack/merchants/search?q=shopee'),
      ],
      ['52-agent-timeline-gate-off', get('/agent/v1/gototrack/timeline')],
      ['53-screenshot-consent-off', post('/gototrack/screenshot', {})],
      [
        '54-settings-upsert-full-create',
        post('/gototrack/settings', {
          enabled: true,
          usageStatsEnabled: true,
          notificationListenerEnabled: true,
          screenshotRecoveryEnabled: true,
          backgroundPromptsEnabled: true,
        }),
      ],
      ['55-settings-get-defaults-no-row', get('/gototrack/settings')],
      [
        '56-detect-browser-url-match',
        post('/gototrack/detect', {
          method: 'browser_url',
          url: 'https://www.lazada.co.th/product/123',
          observedAt: '2099-11-15T05:06:10.000Z',
          platform: 'android',
        }),
      ],
      [
        '57-detect-notification-match',
        post('/gototrack/detect', {
          method: 'notification',
          notificationText: 'Shopee: your order is on the way',
          observedAt: '2099-11-15T05:06:11.000Z',
          platform: 'android',
        }),
      ],
      [
        '58-detect-manual-hint-match',
        post('/gototrack/detect', {
          method: 'manual',
          merchantHint: 'Shopee Thailand',
          observedAt: '2099-11-15T05:06:12.000Z',
          platform: 'android',
        }),
      ],
      [
        '59-detect-unmatched-privacy',
        post('/gototrack/detect', {
          method: 'android_package',
          packageName: 'com.unknown.nomatch',
          url: 'https://unknown.example/private?token=abc',
          notificationText: 'Unknown app email private@example.com',
          observedAt: '2099-11-15T05:06:13.000Z',
          platform: 'android',
        }),
      ],
      [
        '60-detect-notification-email-redaction',
        post('/gototrack/detect', {
          method: 'notification',
          notificationText:
            'Shopee receipt for user.test@example.com order 12345678901234',
          observedAt: '2099-11-15T05:06:14.000Z',
          platform: 'android',
        }),
      ],
      ['61-merchants-catalog-default-country', get('/gototrack/merchants')],
      [
        '62-merchants-catalog-malformed-country',
        get('/gototrack/merchants?country=sg'),
      ],
      [
        '72-settings-post-enabled-only',
        post('/gototrack/settings', { enabled: false }),
      ],
      [
        '63-merchants-search-empty-query',
        get('/gototrack/merchants/search?country=TH'),
      ],
      [
        '64-merchants-catalog-second-offer',
        get('/gototrack/merchants?country=TH'),
      ],
      ['65-timeline-two-detections-sort', get('/gototrack/timeline')],
      ['66-timeline-two-activations-sort', get('/gototrack/timeline')],
      ['67-agent-timeline-expired-status', get('/agent/v1/gototrack/timeline')],
      [
        '68-detect-manual-review-merchant',
        post('/gototrack/detect', {
          method: 'android_package',
          packageName: 'com.manual.review',
          observedAt: '2099-11-15T05:06:15.000Z',
          platform: 'android',
        }),
      ],
      [
        '70-activate-duplicate-key-e11000-409',
        post('/gototrack/activate', {
          merchantId: 'merchant-shopee',
          source: 'gototrack',
          detectionEventId: OID(520).toHexString(),
        }),
      ],
      [
        '73-screenshot-get-found',
        get(`/gototrack/screenshot/${OID(604).toHexString()}`),
      ],
      ['74-timeline-limit-50', get('/gototrack/timeline')],
      [
        '75-activate-cross-user-existing-isolation',
        post('/gototrack/activate', {
          merchantId: 'merchant-shopee',
          source: 'gototrack',
          detectionEventId: OID(522).toHexString(),
        }),
      ],
      [
        '76-activate-unmatched-detection',
        post('/gototrack/activate', {
          merchantId: 'merchant-shopee',
          source: 'gototrack',
          detectionEventId: OID(598).toHexString(),
        }),
      ],
      [
        '77-activate-disabled-merchant',
        post('/gototrack/activate', {
          merchantId: 'merchant-disabled',
          source: 'gototrack',
          detectionEventId: OID(521).toHexString(),
        }),
      ],
      [
        '78-agent-timeline-detections-and-statuses',
        get('/agent/v1/gototrack/timeline'),
      ],
      [
        '79-agent-merchants-search-empty',
        get('/agent/v1/gototrack/merchants/search?q=zzznomatch'),
      ],
      [
        '80-agent-match-merchant-unmatched',
        post('/agent/v1/gototrack/match-merchant', {
          merchantHint: 'zzznomatch',
          platform: 'android',
        }),
      ],
      [
        '81-activate-untrusted-stored-link-502',
        post('/gototrack/activate', {
          merchantId: 'merchant-shopee',
          source: 'gototrack',
          detectionEventId: OID(523).toHexString(),
        }),
      ],
      [
        '82-activate-cashback-disallowed-422',
        post('/gototrack/activate', {
          merchantId: 'merchant-disallowed',
          source: 'gototrack',
          detectionEventId: OID(524).toHexString(),
        }),
      ],
      [
        '85-detect-screenshot-ocr-disabled',
        post('/gototrack/detect', {
          method: 'screenshot_ocr',
          screenshotJobId: OID(601).toHexString(),
          observedAt: '2099-11-15T05:06:16.000Z',
          platform: 'android',
        }),
      ],
      [
        '86-activate-missing-settings',
        post('/gototrack/activate', {
          merchantId: 'merchant-shopee',
          source: 'gototrack',
          detectionEventId: DETECTION_FOR_ACTIVATE,
        }),
      ],
      [
        '89-merchants-catalog-invalid-country-fallback',
        get('/gototrack/merchants?country=invalid'),
      ],
      [
        '90-settings-disable-screenshot-recovery',
        post('/gototrack/settings', { screenshotRecoveryEnabled: false }),
      ],
    ];

    type CommandRow = { op?: string; collection?: string };
    type ConcurrentEntry = { concurrent: CommandRow[] };

    const assertConcurrentFinds = (
      entries: unknown,
      collections: string[],
    ): void => {
      expect(Array.isArray(entries)).toBe(true);
      const list = entries as ConcurrentEntry[];
      expect(list).toHaveLength(1);
      const concurrent = list[0].concurrent;
      expect(concurrent.every((row) => row.op === 'find')).toBe(true);
      expect(concurrent.map((row) => row.collection).sort()).toEqual(
        [...collections].sort(),
      );
    };

    const assertTtlIndex = async (
      collection: string,
      indexName: string,
      keyField: string,
      partialFilter?: Record<string, unknown>,
    ): Promise<void> => {
      const indexes = await connection().db!.collection(collection).indexes();
      const ttl = indexes.find((ix) => ix.name === indexName);
      if (!ttl || ttl.expireAfterSeconds !== 0) {
        throw new Error(`missing TTL index ${indexName} on ${collection}`);
      }
      const key = ttl.key as Record<string, number>;
      if (key[keyField] !== 1) {
        throw new Error(
          `TTL index ${indexName} on ${collection} must key ${keyField}`,
        );
      }
      if (partialFilter) {
        const partial = ttl.partialFilterExpression as
          Record<string, unknown> | undefined;
        for (const [field, value] of Object.entries(partialFilter)) {
          if (partial?.[field] !== value) {
            throw new Error(
              `TTL index ${indexName} on ${collection} partial ${field} mismatch`,
            );
          }
        }
      }
    };

    const seedMatchedDetection = async (
      id: number,
      overrides: Record<string, unknown> = {},
    ) => {
      await connection()
        .db!.collection('gogosense_detection_events')
        .insertOne({
          _id: OID(id),
          user_id: MEMBER,
          merchant_id: 'merchant-shopee',
          network_merchant_id: 103877,
          matched: true,
          detection_method: 'android_package',
          observed_at: new Date('2099-11-15T05:00:00.000Z'),
          expires_at: FAR_EXPIRY,
          confidence_score: 1,
          recommended_action: 'activate',
          ...overrides,
        });
    };

    async function runStep(name: string, req: RecordedRequest) {
      const db = connection().db!;
      if (name === '05-detect-disabled-settings') {
        await db
          .collection('gogosense_user_settings')
          .updateOne({ user_id: MEMBER }, { $set: { enabled: false } });
      }
      if (name === '06-detect-gate-off') {
        process.env.GOGOTRACK_ENABLED = 'false';
      }
      if (name === '16-activate-happy') {
        await seedMatchedDetection(501);
      }
      if (name === '17-agent-activate-cashback') {
        await seedMatchedDetection(502);
      }
      if (name === '20-detect-usage-stats-disabled') {
        await db
          .collection('gogosense_user_settings')
          .updateOne(
            { user_id: MEMBER },
            { $set: { usage_stats_enabled: false } },
          );
      }
      if (name === '21-detect-notification-disabled') {
        await db
          .collection('gogosense_user_settings')
          .updateOne(
            { user_id: MEMBER },
            { $set: { notification_listener_enabled: false } },
          );
      }
      if (name === '24-detect-screenshot-ocr-found') {
        await db.collection('gogosense_screenshot_jobs').insertOne({
          _id: OID(601),
          user_id: MEMBER,
          status: 'pending',
          expires_at: FAR_EXPIRY,
        });
      }
      if (name === '26-screenshot-recovery-disabled') {
        await db
          .collection('gogosense_user_settings')
          .updateOne(
            { user_id: MEMBER },
            { $set: { screenshot_recovery_enabled: false } },
          );
      }
      if (name === '27-screenshot-get-expired') {
        await db.collection('gogosense_screenshot_jobs').insertOne({
          _id: OID(602),
          user_id: MEMBER,
          status: 'pending',
          expires_at: new Date('2020-01-01T00:00:00.000Z'),
        });
      }
      if (name === '30-timeline-with-rows') {
        await db.collection('gogosense_detection_events').insertOne({
          _id: OID(701),
          user_id: MEMBER,
          merchant_id: 'merchant-shopee',
          network_merchant_id: 103877,
          matched: true,
          detection_method: 'android_package',
          observed_at: new Date('2099-11-10T05:00:00.000Z'),
          expires_at: FAR_EXPIRY,
          recommended_action: 'activate',
        });
        await db.collection('gogosense_activation_events').insertOne({
          _id: OID(702),
          user_id: MEMBER,
          merchant_id: 'merchant-shopee',
          source: 'gototrack',
          offer_id: 5031,
          network_merchant_id: 103877,
          deeplink: 'https://invol.co/prior',
          detection_event_id: OID(701).toHexString(),
          createdAt: new Date('2099-11-01T05:00:00.000Z'),
          updatedAt: new Date('2099-11-01T05:00:00.000Z'),
        });
      }
      if (name === '41-activate-gate-off') {
        process.env.GOGOTRACK_ENABLED = 'false';
        await seedMatchedDetection(501);
      }
      if (name === '42-activate-consent-off') {
        await seedMatchedDetection(501);
        await db
          .collection('gogosense_user_settings')
          .updateOne({ user_id: MEMBER }, { $set: { enabled: false } });
      }
      if (name === '43-activate-unknown-merchant') {
        await seedMatchedDetection(501);
      }
      if (name === '44-activate-merchant-not-activatable') {
        await db.collection('gogosense_detection_events').insertOne({
          _id: OID(510),
          user_id: MEMBER,
          merchant_id: 'merchant-manual-review',
          matched: true,
          detection_method: 'android_package',
          observed_at: new Date('2099-11-15T05:00:00.000Z'),
          expires_at: FAR_EXPIRY,
          recommended_action: 'manual_review',
        });
      }
      if (name === '45-activate-bad-detection-id') {
        await seedMatchedDetection(501);
      }
      if (name === '46-activate-in-flight-409') {
        await seedMatchedDetection(511);
        await db.collection('gogosense_activation_events').insertOne({
          _id: OID(711),
          user_id: MEMBER,
          detection_event_id: OID(511).toHexString(),
          merchant_id: 'merchant-shopee',
          offer_id: 5031,
          network_merchant_id: 103877,
          source: 'gototrack',
          deeplink: '',
        });
      }
      if (name === '47-activate-idempotent-retry') {
        await seedMatchedDetection(512);
        await db.collection('gogosense_activation_events').insertOne({
          _id: OID(712),
          user_id: MEMBER,
          detection_event_id: OID(512).toHexString(),
          merchant_id: 'merchant-shopee',
          offer_id: 5031,
          network_merchant_id: 103877,
          source: 'gototrack',
          deeplink: 'https://invol.co/prior-activation?aff_sub2=prior',
        });
      }
      if (name === '48-activate-involve-422') {
        await seedMatchedDetection(513);
        createAffiliate.mockRejectedValueOnce(involveUpstreamError(422));
      }
      if (name === '49-activate-involve-502') {
        await seedMatchedDetection(514);
        createAffiliate.mockRejectedValueOnce(involveUpstreamError(502));
      }
      let duplicateCreateSpy: jest.SpyInstance | undefined;
      if (name === '70-activate-duplicate-key-e11000-409') {
        await seedMatchedDetection(520);
        duplicateCreateSpy = jest
          .spyOn(connection().model('GototrackActivationEvent'), 'create')
          .mockImplementation(() =>
            Promise.reject(
              Object.assign(new Error('duplicate key on activation insert'), {
                code: 11000,
              }),
            ),
          );
      }
      if (name === '50-settings-update-gate-off') {
        process.env.GOGOTRACK_ENABLED = 'false';
      }
      if (name === '51-agent-search-gate-off') {
        process.env.GOGOTRACK_ENABLED = 'false';
      }
      if (name === '52-agent-timeline-gate-off') {
        process.env.GOGOTRACK_ENABLED = 'false';
      }
      if (name === '53-screenshot-consent-off') {
        await db
          .collection('gogosense_user_settings')
          .updateOne({ user_id: MEMBER }, { $set: { enabled: false } });
      }
      if (
        name === '54-settings-upsert-full-create' ||
        name === '55-settings-get-defaults-no-row'
      ) {
        await db.collection('gogosense_user_settings').deleteMany({
          user_id: MEMBER,
        });
      }
      if (name === '65-timeline-two-detections-sort') {
        await db.collection('gogosense_detection_events').insertMany([
          {
            _id: OID(721),
            user_id: MEMBER,
            merchant_id: 'merchant-shopee',
            network_merchant_id: 103877,
            matched: true,
            detection_method: 'android_package',
            observed_at: new Date('2099-11-01T05:00:00.000Z'),
            expires_at: FAR_EXPIRY,
            recommended_action: 'activate',
          },
          {
            _id: OID(722),
            user_id: MEMBER,
            merchant_id: 'merchant-shopee',
            network_merchant_id: 103877,
            matched: true,
            detection_method: 'android_package',
            observed_at: new Date('2099-11-20T05:00:00.000Z'),
            expires_at: FAR_EXPIRY,
            recommended_action: 'activate',
          },
        ]);
      }
      if (name === '66-timeline-two-activations-sort') {
        await db.collection('gogosense_activation_events').insertMany([
          {
            _id: OID(731),
            user_id: MEMBER,
            merchant_id: 'merchant-shopee',
            source: 'gototrack',
            offer_id: 5031,
            network_merchant_id: 103877,
            deeplink: 'https://invol.co/sort-older',
            createdAt: new Date('2099-10-01T05:00:00.000Z'),
            updatedAt: new Date('2099-10-01T05:00:00.000Z'),
          },
          {
            _id: OID(732),
            user_id: MEMBER,
            merchant_id: 'merchant-shopee',
            source: 'gototrack',
            offer_id: 5031,
            network_merchant_id: 103877,
            deeplink: 'https://invol.co/sort-newer',
            createdAt: new Date('2099-11-25T05:00:00.000Z'),
            updatedAt: new Date('2099-11-25T05:00:00.000Z'),
          },
        ]);
      }
      if (name === '67-agent-timeline-expired-status') {
        await db.collection('gogosense_activation_events').insertOne({
          _id: OID(733),
          user_id: MEMBER,
          merchant_id: 'merchant-shopee',
          source: 'gototrack',
          offer_id: 5031,
          network_merchant_id: 103877,
          deeplink: 'https://invol.co/expired-click',
          expires_at: new Date('2099-11-01T05:00:00.000Z'),
          createdAt: new Date('2099-10-15T05:00:00.000Z'),
          updatedAt: new Date('2099-10-15T05:00:00.000Z'),
        });
      }
      if (name === '73-screenshot-get-found') {
        await db.collection('gogosense_screenshot_jobs').insertOne({
          _id: OID(604),
          user_id: MEMBER,
          status: 'matched',
          merchant_id: 'merchant-shopee',
          confidence_score: 0.95,
          expires_at: FAR_EXPIRY,
        });
      }
      if (name === '74-timeline-limit-50') {
        const detectionRows = Array.from({ length: 51 }, (_, i) => ({
          _id: OID(1100 + i),
          user_id: MEMBER,
          merchant_id: 'merchant-shopee',
          network_merchant_id: 103877,
          matched: true,
          detection_method: 'android_package',
          observed_at: new Date(Date.UTC(2099, 10, 1, 0, i, 0)),
          expires_at: FAR_EXPIRY,
          recommended_action: 'activate',
        }));
        const activationRows = Array.from({ length: 51 }, (_, i) => ({
          _id: OID(1200 + i),
          user_id: MEMBER,
          merchant_id: 'merchant-shopee',
          source: 'gototrack',
          offer_id: 5031,
          network_merchant_id: 103877,
          deeplink: `https://invol.co/limit-row-${i}`,
          createdAt: new Date(Date.UTC(2099, 10, 1, 0, i, 0)),
          updatedAt: new Date(Date.UTC(2099, 10, 1, 0, i, 0)),
        }));
        await db
          .collection('gogosense_detection_events')
          .insertMany(detectionRows);
        await db
          .collection('gogosense_activation_events')
          .insertMany(activationRows);
      }
      if (name === '75-activate-cross-user-existing-isolation') {
        await seedMatchedDetection(522);
        await db.collection('gogosense_activation_events').insertOne({
          _id: OID(803),
          user_id: MEMBER2,
          detection_event_id: OID(522).toHexString(),
          merchant_id: 'merchant-shopee',
          offer_id: 5031,
          network_merchant_id: 103877,
          source: 'gototrack',
          deeplink: 'https://invol.co/member2-existing',
        });
      }
      if (name === '76-activate-unmatched-detection') {
        await seedMatchedDetection(598, {
          matched: false,
          recommended_action: 'ignore',
        });
      }
      if (name === '77-activate-disabled-merchant') {
        await seedMatchedDetection(521, {
          merchant_id: 'merchant-disabled',
          network_merchant_id: 109999,
        });
      }
      if (name === '78-agent-timeline-detections-and-statuses') {
        await seedMatchedDetection(740, {
          merchant_name: 'Shopee',
          offer_id: 5031,
          package_name: 'com.shopee.th',
          url: 'https://shopee.co.th/secret?token=1',
          notification_text: 'Order 123456789 shipped',
          screenshot_job_id: OID(604).toHexString(),
          observed_at: new Date('2099-11-12T05:00:00.000Z'),
        });
        await db.collection('gogosense_activation_events').insertMany([
          {
            _id: OID(741),
            user_id: MEMBER,
            detection_event_id: OID(740).toHexString(),
            merchant_id: 'merchant-shopee',
            source: 'gototrack',
            offer_id: 5031,
            network_merchant_id: 103877,
            deeplink: '',
            createdAt: new Date('2099-11-12T05:01:00.000Z'),
            updatedAt: new Date('2099-11-12T05:01:00.000Z'),
          },
          {
            _id: OID(742),
            user_id: MEMBER,
            merchant_id: 'merchant-lazada',
            source: 'gototrack',
            offer_id: 5042,
            network_merchant_id: 104001,
            deeplink: 'https://invol.co/no-expiry',
            createdAt: new Date('2099-11-11T05:00:00.000Z'),
            updatedAt: new Date('2099-11-11T05:00:00.000Z'),
          },
        ]);
      }
      if (name === '81-activate-untrusted-stored-link-502') {
        await seedMatchedDetection(523);
        await db.collection('gogosense_activation_events').insertOne({
          _id: OID(743),
          user_id: MEMBER,
          detection_event_id: OID(523).toHexString(),
          merchant_id: 'merchant-shopee',
          offer_id: 5031,
          network_merchant_id: 103877,
          source: 'gototrack',
          deeplink: 'https://evil.example/redirect',
        });
      }
      if (name === '82-activate-cashback-disallowed-422') {
        await db.collection('gogosense_merchants').insertOne({
          merchant_id: 'merchant-disallowed',
          brand_id: 'brand-disallowed',
          brand_slug: 'disallowed-shop',
          merchant_name: 'Disallowed Shop',
          android_packages: ['com.disallowed.shop'],
          domains: [],
          offer_id: 5047,
          network_merchant_id: 104007,
          cashback_rate: '2%',
          affiliate_network: 'involve',
          supported_platforms: ['android'],
          enabled: true,
          confidence_threshold: 0.75,
        });
        await db.collection('offers').insertOne({
          _id: OID(114),
          source: 'involve',
          offer_id: 5047,
          merchant_id: 104007,
          offer_name: 'Disallowed Shop',
          offer_name_display: 'Disallowed Shop',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: false,
          countries_iso: ['TH'],
          commission_store: '2%',
          product_type: [],
        });
        await seedMatchedDetection(524, {
          merchant_id: 'merchant-disallowed',
          network_merchant_id: 104007,
        });
      }
      if (name === '85-detect-screenshot-ocr-disabled') {
        await db.collection('gogosense_screenshot_jobs').insertOne({
          _id: OID(601),
          user_id: MEMBER,
          status: 'pending',
          expires_at: FAR_EXPIRY,
        });
        await db
          .collection('gogosense_user_settings')
          .updateOne(
            { user_id: MEMBER },
            { $set: { screenshot_recovery_enabled: false } },
          );
      }
      if (name === '86-activate-missing-settings') {
        await seedMatchedDetection(501);
        await db.collection('gogosense_user_settings').deleteMany({
          user_id: MEMBER,
        });
      }
      if (name === '19-manual-ttl-index-present') {
        await assertTtlIndex(
          'gogosense_activation_events',
          MANUAL_OFFER_ACTIVATION_TTL_INDEX,
          'expires_at',
          { source: MANUAL_OFFER_ACTIVATION_SOURCE },
        );
      }
      if (name === '28-detection-ttl-index-present') {
        await assertTtlIndex(
          'gogosense_detection_events',
          'ttl_gototrack_detection_event',
          'expires_at',
        );
      }
      if (name === '29-screenshot-ttl-index-present') {
        await assertTtlIndex(
          'gogosense_screenshot_jobs',
          'ttl_gototrack_screenshot_job',
          'expires_at',
        );
      }
      try {
        await replay(name, req);
      } finally {
        duplicateCreateSpy?.mockRestore();
        if (name === '75-activate-cross-user-existing-isolation') {
          await db.collection('gogosense_activation_events').deleteMany({
            _id: OID(803),
          });
        }
        if (name === '82-activate-cashback-disallowed-422') {
          await db.collection('gogosense_merchants').deleteMany({
            merchant_id: 'merchant-disallowed',
          });
          await db.collection('offers').deleteMany({ _id: OID(114) });
        }
        if (
          name === '06-detect-gate-off' ||
          name === '41-activate-gate-off' ||
          name === '50-settings-update-gate-off' ||
          name === '51-agent-search-gate-off' ||
          name === '52-agent-timeline-gate-off'
        ) {
          delete process.env.GOGOTRACK_ENABLED;
        }
      }
    }

    it.each(STEPS)('%s', async (name, req) => runStep(name, req));

    it('71-parallel-promise-all-read-order', async () => {
      jest.setSystemTime(STEP_CLOCK);
      const commands = mongoCommandLog(connRef, WATCHED);
      commands.begin();
      await commands.concurrently(() =>
        request(server()).get('/gototrack/merchants?country=TH').expect(200),
      );
      assertConcurrentFinds(commands.end(), ['gogosense_merchants', 'offers']);
      commands.begin();
      await commands.concurrently(() =>
        request(server()).get('/gototrack/timeline').expect(200),
      );
      assertConcurrentFinds(commands.end(), [
        'gogosense_detection_events',
        'gogosense_activation_events',
      ]);
    });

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
      jest.setSystemTime(STEP_CLOCK);
      await connection()
        .db!.collection('gogosense_detection_events')
        .insertOne({
          _id: OID(503),
          user_id: MEMBER,
          merchant_id: 'merchant-shopee',
          network_merchant_id: 103877,
          matched: true,
          detection_method: 'android_package',
          observed_at: new Date('2099-11-15T05:00:00.000Z'),
          expires_at: FAR_EXPIRY,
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
      jest.setSystemTime(STEP_CLOCK);
      for (let hit = 0; hit < 30; hit += 1) {
        await request(server())
          .post('/gototrack/detect')
          .send({
            method: 'android_package',
            packageName: 'com.shopee.th',
            observedAt: '2099-11-15T05:09:00.000Z',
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
      jest.setSystemTime(STEP_CLOCK);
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

    it('69-agent-search-rate-limited', async () => {
      jest.setSystemTime(STEP_CLOCK);
      for (let hit = 0; hit < 60; hit += 1) {
        await request(server())
          .get('/agent/v1/gototrack/merchants/search?q=burn')
          .expect((res) => {
            if (res.status !== 200 && res.status !== 503) {
              throw new Error(
                `burn agent search expected 200 or 503, got ${res.status}`,
              );
            }
          });
      }
      await replay(
        '69-agent-search-rate-limited',
        get('/agent/v1/gototrack/merchants/search?q=shopee'),
      );
    });

    it('83-agent-detect-shared-rate-limit-429', async () => {
      jest.setSystemTime(STEP_CLOCK);
      for (let hit = 0; hit < 30; hit += 1) {
        await request(server())
          .post('/gototrack/detect')
          .send({
            method: 'android_package',
            packageName: 'com.shopee.th',
            observedAt: '2099-11-15T05:09:00.000Z',
            platform: 'android',
          })
          .expect(201);
      }
      await replay(
        '83-agent-detect-shared-rate-limit-429',
        post('/agent/v1/gototrack/match-merchant', {
          packageName: 'com.shopee.th',
          platform: 'android',
        }),
      );
    });

    it('84-agent-activate-shared-rate-limit-429', async () => {
      jest.setSystemTime(STEP_CLOCK);
      for (let hit = 0; hit < 10; hit += 1) {
        await request(server())
          .post('/gototrack/activate')
          .send({})
          .expect(400);
      }
      await replay(
        '84-agent-activate-shared-rate-limit-429',
        post('/agent/v1/gototrack/activate-cashback', {
          merchantId: 'merchant-shopee',
          detectionEventId: DETECTION_FOR_AGENT_ACTIVATE,
          offerId: 5031,
          networkMerchantId: 103877,
        }),
      );
    });

    it('87-timeline-activations-store-failure', () =>
      storeDown(
        connection(),
        'GototrackActivationEvent',
        'find',
        replay,
        '87-timeline-activations-store-failure',
        get('/gototrack/timeline'),
      ));

    it('88-merchants-catalog-offers-store-failure', () =>
      storeDown(
        connection(),
        'Offer',
        'find',
        replay,
        '88-merchants-catalog-offers-store-failure',
        get('/gototrack/merchants?country=TH'),
      ));
  },
);
