import { Global, Module } from '@nestjs/common';
import { Types, type Connection } from 'mongoose';

import { AnalyticsService } from 'src/analytics/analytics.service';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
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
] as const;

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
    const { replay, connection } = useRecordedApp('gototrack', baseMongoUri!, {
      modules: [GototrackRecordedModule, AnalyticsStandInModule],
      guards: [FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard],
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
    });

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
      if (name === '19-manual-ttl-index-present') {
        const indexes = await connection()
          .db!.collection('gogosense_activation_events')
          .indexes();
        const ttl = indexes.find(
          (ix) => ix.name === MANUAL_OFFER_ACTIVATION_TTL_INDEX,
        );
        if (!ttl || ttl.expireAfterSeconds !== 0) {
          throw new Error(`missing ${MANUAL_OFFER_ACTIVATION_TTL_INDEX}`);
        }
      }
      try {
        await replay(name, req);
      } finally {
        if (name === '06-detect-gate-off') delete process.env.GOGOTRACK_ENABLED;
      }
    }

    it.each(STEPS)('%s', async (name, req) => runStep(name, req));
  },
);
