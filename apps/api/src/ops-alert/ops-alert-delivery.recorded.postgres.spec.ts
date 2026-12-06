import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { Controller, Module, Param, Post, type Type } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { Types, type Connection } from 'mongoose';
import request from 'supertest';

import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { ShopOrdersWatchAdminController } from 'src/admin/shop-orders-watch/shop-orders-watch-admin.controller';
import { UntaggedOrdersAdminController } from 'src/admin/untagged-orders/untagged-orders-admin.controller';
import { USER_ADMIN_COLLECTION } from 'src/admin/user-admin/schemas/user-admin.schema';
import envConfig from 'src/config/env.config';
import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import { EmailService } from 'src/email/email.service';
import { AFFILIATE_MINT_RESERVATION_COLLECTION } from 'src/involve/schemas/affiliate-mint-reservation.schema';
import { NotificationSkipCounterService } from 'src/notification/notification-skip-counter.service';
import { MISSION_ORDER_COLLECTION } from 'src/offer/schemas/missing-order.schema';
import {
  TRACKING_TAP_COLLECTION,
  TRACKING_TAP_RESULT_TIME_INDEX,
} from 'src/tracking-tap/schemas/tracking-tap.schema';
import { TRACKING_TAP_DROP_COUNTS_COLLECTION } from 'src/tracking-tap/tracking-tap-drop-count';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  prismaOnPool,
  type SpecPrismaClient,
} from 'src/test-support/prisma-on-pool';
import {
  RECORDED_BOOT_BUDGET_MS,
  RECORDED_BOOT_HOOK_TIMEOUT_MS,
  RECORDED_TEARDOWN_HOOK_TIMEOUT_MS,
  bootProgress,
  tearDownRecordedApp,
  withBootBudget,
} from 'src/test-support/recorded-boot';
import {
  RECORDED_HQ_ADMIN,
  callLog,
  startRecordedApp,
  type BootHandles,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';

import { PostgresAlertLedgerAdapter } from './alert-ledger.postgres.adapter';
import { AlertLedgerPort } from './alert-ledger.port';

import { ExternalHeartbeatService } from './external-heartbeat.service';
import { InvolveNoticeSilenceService } from './involve-notice-silence.service';
import { OfferPendingReviewAlertService } from './offer-pending-review-alert.service';
import { OnHoldConversionDigestService } from './on-hold-conversion-digest.service';
import { OpsAlertModule } from './ops-alert.module';
import { OpsAlertService } from './ops-alert.service';
import { OpsDailyReportService } from './ops-daily-report.service';
import { OverdueConfirmationService } from './overdue-confirmation.service';
import { PartnerOrderNoticeService } from './partner-order-notice.service';
import { ScheduledFlowHealthService } from './scheduled-flow-health.service';
import { SchedulerHealthyDigestService } from './scheduler-healthy-digest.service';
import { SchedulerHeartbeatWatchdogService } from './scheduler-heartbeat-watchdog.service';
import { SchedulerHeartbeatWriter } from './scheduler-heartbeat.writer';
import { PARTNER_ORDER_NOTICE_COLLECTION } from './schemas/partner-order-notice.schema';
import { SCHEDULED_FLOW_HEALTH_COLLECTION } from './schemas/scheduled-flow-health.schema';
import { SHOP_ORDERS_WATCH_RUN_COLLECTION } from './schemas/shop-orders-watch-run.schema';
import { UNTAGGED_ORDER_ALERT_SETTINGS_COLLECTION } from './schemas/untagged-order-alert-settings.schema';
import { ShopOrdersWatchService } from './shop-orders-watch.service';
import { StuckMintReservationAlertService } from './stuck-mint-reservation-alert.service';
import { TapsVsConversionsWeeklyService } from './taps-vs-conversions-weekly.service';
import { UntaggedOrdersWeeklyService } from './untagged-orders-weekly.service';
import { WithdrawSlaReminderService } from './withdraw-sla-reminder.service';

/** SchedulerHeartbeatWriter reads randomUUID from 'crypto' at instantiation. */
jest.mock('crypto', () => {
  const actual = jest.requireActual<typeof import('crypto')>('crypto');
  let issued = 0;
  return {
    ...actual,
    randomUUID: () => {
      issued += 1;
      return `00000000-0000-4000-8000-${String(issued).padStart(12, '0')}`;
    },
  };
});

/** Test-only controller driving ops-alert jobs without altering app routes. */
@Controller('_ops-alert-test')
class OpsAlertTestController {
  constructor(private readonly moduleRef: ModuleRef) {}

  private svc<T>(type: Type<T>): T {
    return this.moduleRef.get(type, { strict: false });
  }

  @Post(':job')
  async runJob(@Param('job') name: string): Promise<unknown> {
    switch (name) {
      case 'daily-report':
        return this.svc(OpsDailyReportService).sendDailyReport();
      case 'duplicate-claim': {
        const opsAlerts = this.svc(OpsAlertService);
        const input = {
          event: 'ops.withdrawal.sla_due' as const,
          occurrenceId: 'dup-check-1',
          vars: {
            amount: '250.00',
            currency: 'THB',
            method: 'bank_transfer',
            reference: '6550b0000000000000000099',
            userRef: '000001',
            occurredAt: '2026-11-12T05:00:00.000Z',
            dueAt: '17-11-2026',
            count: '2 of 3',
          },
        };
        const first = await opsAlerts.dispatch(input);
        const second = await opsAlerts.dispatch(input);
        await this.svc(NotificationSkipCounterService).idle();
        return { first, second };
      }
      case 'external-heartbeat':
        return { status: await this.svc(ExternalHeartbeatService).ping() };
      case 'heartbeat-watchdog':
        return {
          status: await this.svc(
            SchedulerHeartbeatWatchdogService,
          ).checkAndAlert(),
        };
      case 'healthy-digest':
        return {
          status: await this.svc(SchedulerHealthyDigestService).sendIfHealthy(),
        };
      case 'flow-health-ok':
        await this.svc(ScheduledFlowHealthService).record(
          'daily_points',
          async () => 'ok',
        );
        return { ok: true };
      case 'flow-health-failed':
        try {
          await this.svc(ScheduledFlowHealthService).record(
            'daily_points',
            async () => {
              throw new Error('recorded flow failure');
            },
          );
        } catch (error) {
          if (
            error instanceof Error &&
            error.message === 'recorded flow failure'
          ) {
            return { ok: false };
          }
          throw error;
        }
        return { ok: true };
      case 'heartbeat-beat':
        await this.svc(SchedulerHeartbeatWriter).beat();
        return { ok: true };
      case 'involve-silence':
        return this.svc(InvolveNoticeSilenceService).checkAndAlert();
      case 'partner-notice-saved':
        await this.svc(PartnerOrderNoticeService).record({
          partner: 'involve',
          outcome: 'saved',
          reason: 'matched',
          conversion_id: '9001',
          offer_id: 101,
          conversion_status: 'pending',
        });
        return { ok: true };
      case 'partner-notice-save-failed':
        await this.svc(PartnerOrderNoticeService).record({
          partner: 'involve',
          outcome: 'save_failed',
          reason: 'db_write_error',
          conversion_id: '9002',
          offer_id: 101,
        });
        return { ok: true };
      case 'offer-pending-review':
        return this.svc(OfferPendingReviewAlertService).sweepAndAlert();
      case 'stuck-mint':
        return this.svc(StuckMintReservationAlertService).sweepAndAlert();
      case 'on-hold-digest':
        return this.svc(OnHoldConversionDigestService).sweepAndAlert();
      case 'overdue-confirmation':
        return this.svc(OverdueConfirmationService).sweepAndAlert();
      case 'payment-overdue':
        return this.svc(OverdueConfirmationService).sweepPaymentOverdue();
      case 'withdraw-sla':
        return this.svc(WithdrawSlaReminderService).sweepAndAlert();
      case 'untagged-weekly':
        return this.svc(UntaggedOrdersWeeklyService).sweepAndAlert();
      case 'taps-vs-conversions':
        return this.svc(TapsVsConversionsWeeklyService).sendWeeklyReport();
      case 'shop-orders-watch':
        return this.svc(ShopOrdersWatchService).run();
      default:
        throw new Error(`Unknown test job: ${name}`);
    }
  }
}

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: true,
      load: [envConfig],
    }),
    OpsAlertModule,
    AdminScopeModule,
    AdminActivityModule,
  ],
  controllers: [
    UntaggedOrdersAdminController,
    ShopOrdersWatchAdminController,
    OpsAlertTestController,
  ],
})
class OpsAlertRecordedModule {}

/**
 * #6416 Part 1a: the recorded responses of the ops-alert routes, with
 * `AlertLedgerPort` on PostgreSQL and every other port on MongoDB, compared
 * with the SAME files `ops-alert.recorded.mongo.spec.ts` replays. The
 * `referral-digests` folder is not replayed. `opsalertdeliveries` is left out
 * of the effect comparison: the recordings hold that collection as MongoDB
 * rows, which this store does not write. Nothing here writes a recording.
 */
externalPostgresConfigured();

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const postgresSkip = postgresTestSkipReason();
const skipReason: string | null = !baseMongoUri
  ? 'no real MongoDB: QA_LOCAL_MONGO_URI is not a loopback URI (use npm run test:mongo)'
  : postgresSkip === null
    ? null
    : `no PostgreSQL: ${postgresSkip}`;
const describeBoth = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[ops-alert-delivery recorded postgres spec] skipped: ${skipReason}`,
  );
}

const RECORDING_DIR = path.join(
  __dirname,
  '../test-support/recorded/ops-alert',
);
const OMITTED_EFFECTS = ['opsalertdeliveries'] as const;
const RECORDED_NOW = new Date('2026-11-15T05:00:00.000Z');
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

const emailCalls = callLog();
let emailSeq = 0;

const ADMIN_ID = new Types.ObjectId('6550ad000000000000000001');
const MEMBER_ID = new Types.ObjectId('6550aa000000000000000001');
const OFFER_DOC_ID = new Types.ObjectId('6550ae000000000000000001');
const WITHDRAW_DOC_ID = new Types.ObjectId('6550b0000000000000000001');
const WITHDRAW_OTHER_ID = new Types.ObjectId('6550b0000000000000000002');

const job = (slug: string): RecordedRequest => ({
  method: 'POST',
  path: `/_ops-alert-test/${slug}`,
});
const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const convDoc = (
  idHex: string,
  convId: number,
  extra: Record<string, unknown>,
) => ({
  _id: new Types.ObjectId(idHex),
  conversion_id: convId,
  offer_id: 101,
  merchant_id: 501,
  offer_name: 'Shop Alpha',
  source: 'involve',
  ...extra,
});

const INVISIBLE_RE = new RegExp(
  '[\\u00AD\\u180E\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2069\\uFEFF\\uFE00-\\uFE0F' +
    '\\u{E0000}-\\u{E007F}\\u{E0100}-\\u{E01EF}]',
  'gu',
);

function escapeInvisible(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.replace(
      INVISIBLE_RE,
      (ch) =>
        `[U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`,
    );
  }
  if (Array.isArray(value)) return value.map(escapeInvisible);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, escapeInvisible(v)]),
    );
  }
  return value;
}

/** The rows a step added to `collection`, in insertion order, without `_id`. */
function newRowsIn(
  connection: () => Connection,
  collection: string,
): EffectSource {
  let before = new Set<string>();
  const rows = () =>
    connection()
      .collection(collection)
      .find({}, { sort: { $natural: 1 } })
      .toArray();
  return {
    begin: async () => {
      before = new Set((await rows()).map((row) => String(row._id)));
    },
    end: async () =>
      (await rows())
        .filter((row) => !before.has(String(row._id)))
        .map((row) => {
          const copy: Record<string, unknown> = { ...row };
          delete copy._id;
          delete copy.__v;
          return copy;
        }),
  };
}

function setEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

describeBoth(
  'ops-alert jobs and admin routes, recorded on PostgreSQL (#6416)',
  () => {
    const connRef = (): Connection => connection();
    let server: TestPostgres;
    let pool: ReturnType<TestPostgres['newPool']>;
    let prisma: SpecPrismaClient;
    let schema: string;
    let adapter: PostgresAlertLedgerAdapter;
    let started: Awaited<ReturnType<typeof startRecordedApp>> | undefined;
    let booting: ReturnType<typeof startRecordedApp> | undefined;
    const handles: BootHandles = {};
    const savedEnv = new Map<string, string | undefined>();
    const replayed = new Set<string>();

    function connection(): Connection {
      if (started === undefined) throw new Error('recorded app is not up');
      return started.connection;
    }

    const ledger: AlertLedgerPort = {
      claim: (row) => adapter.claim(row),
      markFailed: (key, kind) => adapter.markFailed(key, kind),
      markSent: (key, id, at) => adapter.markSent(key, id, at),
    };

    const effectSources: Array<[string, EffectSource]> = [
      ['admin_activity_events', newRowsIn(connRef, 'admin_activity_events')],
      ['EmailService.sendEmail', emailCalls.source],
      ['offers', changedRowsIn(connRef, 'offers')],
      [
        'affiliate_mint_reservations',
        changedRowsIn(connRef, AFFILIATE_MINT_RESERVATION_COLLECTION),
      ],
      ['scheduler_heartbeats', changedRowsIn(connRef, 'scheduler_heartbeats')],
      [
        'scheduled_flow_health',
        changedRowsIn(connRef, SCHEDULED_FLOW_HEALTH_COLLECTION),
      ],
      [
        'shop_orders_watch_runs',
        changedRowsIn(connRef, SHOP_ORDERS_WATCH_RUN_COLLECTION),
      ],
      [
        'untagged_order_alert_settings',
        changedRowsIn(connRef, UNTAGGED_ORDER_ALERT_SETTINGS_COLLECTION),
      ],
      [
        PARTNER_ORDER_NOTICE_COLLECTION,
        changedRowsIn(connRef, PARTNER_ORDER_NOTICE_COLLECTION, {
          omitInsertedId: true,
        }),
      ],
    ];

    const env: Record<string, string | undefined> = {
      CRON_ENABLED: 'false',
      SCHEDULER_LOCK_ENABLED: undefined,
      RAILWAY_SERVICE_NAME: 'recorded-worker',
      OPS_ALERT_EMAIL: 'ops@gogocash.test',
      ADMIN_APP_URL: 'https://admin.gogocash.test',
      EMAIL_LOGO_URL: 'https://media.gogocash.test/email/logo.png',
      JWT_ADMIN_SECRET: 'recorded-secret',
      OPS_HEARTBEAT_PING_URL: undefined,
      PURCHASE_PAYOUT_REPAIR: undefined,
      INVOLVE_NOTICE_SILENCE_ALERT_ENABLED: '1',
      CONVERSION_SAVE_FAILURE_ALERT_ENABLED: '1',
      OVERDUE_CONFIRMATION_ALERT_ENABLED: '1',
      SHOP_ORDERS_WATCH_ENABLED: '1',
      TAPS_VS_CONVERSIONS_WEEKLY_ENABLED: '1',
      UNTAGGED_ORDER_ALERT_ENABLED: '0',
      UNTAGGED_ORDER_WEEKLY_THRESHOLD: '3',
    };

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('recorded');
      pool = server.newPool(4);
      prisma = await prismaOnPool(pool);
      await applyMigrationFile(pool, '0011_ops_alert_deliveries.sql', schema);
      adapter = new PostgresAlertLedgerAdapter(prisma, schema);
      for (const [key, value] of Object.entries(env)) {
        savedEnv.set(key, process.env[key]);
        setEnv(key, value);
      }
      jest.useFakeTimers({
        now: RECORDED_NOW,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
      const database = `recorded_ops_alert_pg_${process.pid}_${Date.now()}`;
      const progress = bootProgress();
      booting = startRecordedApp(
        localMongoDatabaseUri(baseMongoUri!, database),
        {
          modules: [OpsAlertRecordedModule],
          guards: [AuthAdminGuard, RolesGuard],
          user: RECORDED_HQ_ADMIN,
          providers: [
            [AlertLedgerPort as never, ledger],
            [
              EmailService,
              {
                sendEmail: async (payload: unknown) => {
                  emailCalls.record(escapeInvisible(payload));
                  emailSeq += 1;
                  return { providerMessageId: `msg-recorded-${emailSeq}` };
                },
              },
            ],
          ],
        },
        handles,
        progress,
      );
      started = await withBootBudget(
        booting,
        RECORDED_BOOT_BUDGET_MS,
        progress,
      );
    }, RECORDED_BOOT_HOOK_TIMEOUT_MS);

    afterAll(async () => {
      try {
        await tearDownRecordedApp({
          booting,
          handles,
          booted: started !== undefined,
          restore: () => {
            jest.restoreAllMocks();
            jest.useRealTimers();
            for (const [key, value] of savedEnv) setEnv(key, value);
          },
          unreplayed: () =>
            readdirSync(RECORDING_DIR)
              .filter((file) => file.endsWith('.json') && !replayed.has(file))
              .sort(),
          dir: RECORDING_DIR,
        });
      } finally {
        await prisma?.$disconnect().catch(() => undefined);
        await server?.stop();
      }
    }, RECORDED_TEARDOWN_HOOK_TIMEOUT_MS);

    const replay = async (
      name: string,
      req: RecordedRequest,
    ): Promise<void> => {
      replayed.add(`${name}.json`);
      for (const [, source] of effectSources) await source.begin();
      const method = req.method.toLowerCase() as
        'get' | 'post' | 'put' | 'patch' | 'delete';
      const call = request(
        started!.app.getHttpServer() as Parameters<typeof request>[0],
      )[method](req.path);
      for (const [header, value] of Object.entries(req.headers ?? {})) {
        call.set(header, value);
      }
      const res = await (req.body === undefined
        ? call
        : call.send(req.body as object));
      const json = /\bjson\b/.test(String(res.headers['content-type']));
      const effects: Record<string, unknown> = {};
      for (const [key, source] of effectSources) {
        effects[key] = await source.end();
      }
      const live = {
        request: req,
        response: {
          status: res.status,
          headers: Object.fromEntries(
            Object.keys(res.headers)
              .filter((header) => !TRANSPORT_HEADERS.has(header))
              .sort()
              .map((header) => [header, res.headers[header]]),
          ),
          body: json ? JSON.parse(res.text) : res.text,
        },
        effects: JSON.parse(JSON.stringify(effects)) as Record<string, unknown>,
      };
      const file = path.join(RECORDING_DIR, `${name}.json`);
      const recorded = JSON.parse(readFileSync(file, 'utf8')) as {
        request: RecordedRequest;
        response: {
          status: number;
          headers: Record<string, unknown>;
          body: unknown;
        };
        effects: Record<string, unknown>;
      };
      const comparedEffects = { ...recorded.effects };
      for (const key of OMITTED_EFFECTS) {
        expect(comparedEffects).toHaveProperty(key);
        delete comparedEffects[key];
      }
      expect(live.request).toEqual(recorded.request);
      expect(live.response).toEqual(recorded.response);
      expect(res.text).toBe(
        json ? JSON.stringify(recorded.response.body) : recorded.response.body,
      );
      expect(live.effects).toEqual(comparedEffects);
    };

    beforeAll(async () => {
      emailSeq = 0;
      await connection().collection(USER_ADMIN_COLLECTION).insertOne({
        _id: ADMIN_ID,
        username: 'opslead',
        password: 'synthetic-password-hash',
        email: 'lead@gogocash.test',
        role: 'superadmin',
        token_version: 0,
      });
      await connection()
        .collection(TRACKING_TAP_COLLECTION)
        .createIndex(
          { result: 1, occurred_at: 1 },
          { name: TRACKING_TAP_RESULT_TIME_INDEX },
        );
    });

    it.each<[string, RecordedRequest]>([
      ['01-ops-daily-report-quiet', job('daily-report')],
      ['02-ops-alert-duplicate-claim', job('duplicate-claim')],
      ['03-external-heartbeat-skipped', job('external-heartbeat')],
      ['04-heartbeat-watchdog-quiet', job('heartbeat-watchdog')],
      ['05-healthy-digest-quiet', job('healthy-digest')],
      ['06-flow-health-record', job('flow-health-ok')],
      ['07-heartbeat-writer-beat', job('heartbeat-beat')],
      ['08-heartbeat-watchdog-healthy', job('heartbeat-watchdog')],
      ['09-healthy-digest-sent', job('healthy-digest')],
    ])('%s', (name, req) => replay(name, req));

    it('43-heartbeat-writer-refresh', async () => {
      jest.setSystemTime(new Date('2026-11-15T05:01:00.000Z'));
      try {
        await replay('43-heartbeat-writer-refresh', job('heartbeat-beat'));
      } finally {
        jest.setSystemTime(new Date('2026-11-15T05:00:00.000Z'));
      }
    });

    it('44-flow-health-failed', async () => {
      jest.setSystemTime(new Date('2026-11-15T05:02:00.000Z'));
      try {
        await replay('44-flow-health-failed', job('flow-health-failed'));
      } finally {
        jest.setSystemTime(new Date('2026-11-15T05:00:00.000Z'));
      }
    });

    it('make recorded-worker heartbeat stale', async () => {
      await connection()
        .collection('scheduler_heartbeats')
        .updateOne(
          { _id: 'recorded-worker' as unknown as Types.ObjectId },
          { $set: { beat_at: new Date('2026-11-15T04:00:00.000Z') } },
        );
    });

    it.each<[string, RecordedRequest]>([
      ['10-heartbeat-watchdog-stale', job('heartbeat-watchdog')],
      ['11-involve-silence-quiet', job('involve-silence')],
      ['12-partner-notice-saved', job('partner-notice-saved')],
      ['13-involve-silence-healthy', job('involve-silence')],
    ])('%s', (name, req) => replay(name, req));

    it('age partner order notice past 24 hours', async () => {
      await connection()
        .collection(PARTNER_ORDER_NOTICE_COLLECTION)
        .updateMany(
          {},
          { $set: { received_at: new Date('2026-11-14T04:00:00.000Z') } },
        );
    });

    it.each<[string, RecordedRequest]>([
      ['14-involve-silence-alerted', job('involve-silence')],
      ['15-partner-notice-save-failed', job('partner-notice-save-failed')],
      ['16-offer-pending-review-quiet', job('offer-pending-review')],
    ])('%s', (name, req) => replay(name, req));

    it('seed pending-review offer', async () => {
      await connection()
        .collection('offers')
        .insertOne({
          _id: OFFER_DOC_ID,
          offer_id: 101,
          merchant_id: 501,
          offer_name: 'Shop Alpha',
          offer_name_display: 'Shop Alpha',
          source: 'involve',
          status: 'pending_review',
          createdAt: new Date('2026-11-14T05:00:00.000Z'),
          updatedAt: new Date('2026-11-14T05:00:00.000Z'),
        });
    });

    it.each<[string, RecordedRequest]>([
      ['17-offer-pending-review-sent', job('offer-pending-review')],
      ['18-stuck-mint-quiet', job('stuck-mint')],
    ])('%s', (name, req) => replay(name, req));

    it('seed stuck mint reservation', async () => {
      await connection()
        .collection(AFFILIATE_MINT_RESERVATION_COLLECTION)
        .insertOne({
          _id: 'res-stuck-1' as unknown as Types.ObjectId,
          offer_id: 101,
          user_id: MEMBER_ID,
          status: 'provider_started',
          lease_expires_at: new Date('2026-11-15T04:00:00.000Z'),
        });
    });

    it.each<[string, RecordedRequest]>([
      ['19-stuck-mint-sent', job('stuck-mint')],
      ['20-on-hold-digest-quiet', job('on-hold-digest')],
    ])('%s', (name, req) => replay(name, req));

    it('seed quarantined conversion', async () => {
      await connection()
        .collection('conversions')
        .insertOne(
          convDoc('6550af000000000000000001', 8001, {
            user_id: MEMBER_ID,
            aff_sub1: `user_id:${MEMBER_ID.toHexString()}`,
            conversion_status: 'quarantined',
            flag_reason: 'unmatched_attribution',
            datetime_conversion: new Date('2026-10-10T10:00:00.000Z'),
          }),
        );
    });

    it.each<[string, RecordedRequest]>([
      ['21-on-hold-digest-sent', job('on-hold-digest')],
      ['22-overdue-confirmation-quiet', job('overdue-confirmation')],
      ['23-payment-overdue-quiet', job('payment-overdue')],
    ])('%s', (name, req) => replay(name, req));

    it('seed overdue confirmation and payment-overdue conversions', async () => {
      await connection()
        .collection('conversions')
        .insertMany([
          convDoc('6550af000000000000000002', 8002, {
            user_id: MEMBER_ID,
            aff_sub1: `user_id:${MEMBER_ID.toHexString()}`,
            conversion_status: 'pending',
            datetime_conversion: new Date('2026-08-01T10:00:00.000Z'),
          }),
          convDoc('6550af000000000000000003', 8003, {
            user_id: MEMBER_ID,
            aff_sub1: `user_id:${MEMBER_ID.toHexString()}`,
            conversion_status: 'approved',
            partner_status: 'approved',
            partner_paid_at: null,
            partner_approved_at: new Date('2026-08-15T10:00:00.000Z'),
            datetime_conversion: new Date('2026-08-01T10:00:00.000Z'),
          }),
        ]);
    });

    it.each<[string, RecordedRequest]>([
      ['24-overdue-confirmation-sent', job('overdue-confirmation')],
      ['25-payment-overdue-sent', job('payment-overdue')],
      ['26-withdraw-sla-quiet', job('withdraw-sla')],
    ])('%s', (name, req) => replay(name, req));

    it('seed overdue pending promptpay withdraw', async () => {
      await connection()
        .collection('withdraws')
        .insertOne({
          _id: WITHDRAW_OTHER_ID,
          user_id: MEMBER_ID,
          method: 'promptpay',
          status: 'pending',
          currency: 'THB',
          amount_total: 800,
          amount_net: 792,
          percent_fee: 1,
          withdraw_fee_final: 8,
          conversion_id: [8003],
          createdAt: new Date('2026-11-10T03:00:00.000Z'),
          updatedAt: new Date('2026-11-10T03:00:00.000Z'),
        });
    });

    it('45-withdraw-sla-other-method', () =>
      replay('45-withdraw-sla-other-method', job('withdraw-sla')));

    it('seed overdue pending bank withdraw', async () => {
      await connection()
        .collection('withdraws')
        .insertOne({
          _id: WITHDRAW_DOC_ID,
          user_id: MEMBER_ID,
          method: 'bank_transfer',
          status: 'pending',
          currency: 'THB',
          amount_total: 500,
          amount_net: 495,
          percent_fee: 1,
          withdraw_fee_final: 5,
          conversion_id: [8003],
          createdAt: new Date('2026-11-10T03:00:00.000Z'),
          updatedAt: new Date('2026-11-10T03:00:00.000Z'),
        });
    });

    it.each<[string, RecordedRequest]>([
      ['27-withdraw-sla-sent', job('withdraw-sla')],
      [
        '28-admin-untagged-settings-initial',
        get('/admin/untagged-orders/settings'),
      ],
      [
        '41-admin-untagged-settings-create',
        {
          method: 'PATCH',
          path: '/admin/untagged-orders/settings',
          body: { weekly_threshold: 5, alert_enabled: false },
        },
      ],
      [
        '29-admin-untagged-settings-patch',
        {
          method: 'PATCH',
          path: '/admin/untagged-orders/settings',
          body: { weekly_threshold: 2, alert_enabled: true },
        },
      ],
      [
        '42-admin-untagged-settings-readback',
        get('/admin/untagged-orders/settings'),
      ],
      ['30-admin-untagged-weekly-empty', get('/admin/untagged-orders/weekly')],
      ['31-untagged-weekly-quiet', job('untagged-weekly')],
    ])('%s', (name, req) => replay(name, req));

    it('seed untagged orders in current Bangkok week', async () => {
      await connection()
        .collection('conversions')
        .insertMany([
          convDoc('6550af000000000000000004', 8004, {
            user_id: null,
            aff_sub1: '',
            conversion_status: 'pending',
            datetime_conversion: new Date('2026-11-13T04:00:00.000Z'),
          }),
          convDoc('6550af000000000000000005', 8005, {
            user_id: null,
            aff_sub1: '',
            conversion_status: 'pending',
            datetime_conversion: new Date('2026-11-14T04:00:00.000Z'),
          }),
        ]);
    });

    it.each<[string, RecordedRequest]>([
      [
        '32-admin-untagged-weekly-populated',
        get('/admin/untagged-orders/weekly'),
      ],
      ['33-untagged-weekly-sent', job('untagged-weekly')],
      ['34-taps-vs-conversions-quiet', job('taps-vs-conversions')],
    ])('%s', (name, req) => replay(name, req));

    it('seed a shop-orders-watch run older than retention', async () => {
      await connection()
        .collection(SHOP_ORDERS_WATCH_RUN_COLLECTION)
        .insertOne({
          _id: '2026-01-01' as unknown as Types.ObjectId,
          ran_at: new Date('2026-01-01T05:00:00.000Z'),
          mode: 'apply',
          status: 'not_enough_history',
          baseline_start: new Date('2025-12-01T17:00:00.000Z'),
          recent_start: new Date('2025-12-15T17:00:00.000Z'),
          recent_end: new Date('2025-12-22T17:00:00.000Z'),
          programmes: 0,
          judged: 0,
          flagged: 0,
          near_misses: 0,
          shops: [],
          shops_left_out: 0,
        });
    });

    it.each<[string, RecordedRequest]>([
      ['35-shop-orders-watch-quiet', job('shop-orders-watch')],
      [
        '36-admin-shop-orders-watch-runs-first',
        get('/admin/shop-orders-watch/runs'),
      ],
    ])('%s', (name, req) => replay(name, req));

    it('seed baseline and recent taps plus baseline orders', async () => {
      const tapDoc = (idx: number, occurredAt: string) => ({
        _id: new Types.ObjectId(
          `6550b1000000000000000${String(idx).padStart(3, '0')}`,
        ),
        result: 'success',
        partner: 'involve',
        offer_id: 101,
        occurred_at: new Date(occurredAt),
      });
      await connection()
        .collection(TRACKING_TAP_COLLECTION)
        .insertMany([
          tapDoc(0, '2026-10-20T05:00:00.000Z'),
          ...Array.from({ length: 100 }, (_, i) =>
            tapDoc(i + 1, '2026-10-25T05:00:00.000Z'),
          ),
          ...Array.from({ length: 40 }, (_, i) =>
            tapDoc(i + 101, '2026-11-07T05:00:00.000Z'),
          ),
        ]);
      await connection()
        .collection('conversions')
        .insertMany(
          Array.from({ length: 25 }, (_, i) =>
            convDoc(
              `6550af0000000000000001${String(i + 1).padStart(2, '0')}`,
              8101 + i,
              {
                user_id: MEMBER_ID,
                aff_sub1: `user_id:${MEMBER_ID.toHexString()}`,
                conversion_status: 'pending',
                datetime_conversion: new Date('2026-10-25T06:00:00.000Z'),
              },
            ),
          ),
        );
    });

    it.each<[string, RecordedRequest]>([
      ['37-taps-vs-conversions-sent', job('taps-vs-conversions')],
      ['38-shop-orders-watch-sent', job('shop-orders-watch')],
      [
        '39-admin-shop-orders-watch-runs-updated',
        get('/admin/shop-orders-watch/runs?day=2026-11-15'),
      ],
    ])('%s', (name, req) => replay(name, req));

    it('advance clock to 2026-11-16 and seed daily report inputs', async () => {
      jest.setSystemTime(new Date('2026-11-16T05:00:00.000Z'));
      await connection()
        .collection(TRACKING_TAP_COLLECTION)
        .insertOne({
          _id: new Types.ObjectId('6550b2000000000000000001'),
          result: 'failure',
          partner: 'involve',
          offer_id: 101,
          countries: ['TH'],
          failure_code: 'OFFER_NOT_AVAILABLE',
          occurred_at: new Date('2026-11-15T06:00:00.000Z'),
        });
      await connection()
        .collection(TRACKING_TAP_DROP_COUNTS_COLLECTION)
        .insertOne({
          _id: '2026-11-15' as unknown as Types.ObjectId,
          count: 2,
        });
      await connection()
        .collection(MISSION_ORDER_COLLECTION)
        .insertOne({
          _id: new Types.ObjectId('6550b3000000000000000001'),
          offer_id: OFFER_DOC_ID,
          status: 'pending',
          purchase_date: new Date('2026-11-10T05:00:00.000Z'),
          partner_record_status: null,
          offer_snapshot: { name: 'Shop Alpha', source: 'involve' },
          createdAt: new Date('2026-11-14T05:00:00.000Z'),
        });
    });

    it('40-ops-daily-report-sending', () =>
      replay('40-ops-daily-report-sending', job('daily-report')));

    it('refresh the heartbeat so the next digest still has one live owner', async () => {
      await connection()
        .collection('scheduler_heartbeats')
        .updateOne(
          { _id: 'recorded-worker' as unknown as Types.ObjectId },
          { $set: { beat_at: new Date('2026-11-16T05:00:00.000Z') } },
        );
    });

    it('46-healthy-digest-failed-flow', () =>
      replay('46-healthy-digest-failed-flow', job('healthy-digest')));

    it('seed a second fresh heartbeat', async () => {
      await connection()
        .collection('scheduler_heartbeats')
        .insertOne({
          _id: 'recorded-other' as unknown as Types.ObjectId,
          owner_token: '00000000-0000-4000-8000-000000000002',
          beat_at: new Date('2026-11-16T05:00:00.000Z'),
          boot_at: new Date('2026-11-16T05:00:00.000Z'),
          createdAt: new Date('2026-11-16T05:00:00.000Z'),
          updatedAt: new Date('2026-11-16T05:00:00.000Z'),
        });
    });

    it('47-heartbeat-watchdog-conflict', () =>
      replay('47-heartbeat-watchdog-conflict', job('heartbeat-watchdog')));

    it('the replay wrote the ledger to PostgreSQL and none to MongoDB', async () => {
      const result = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM "${schema}".ops_alert_deliveries`,
      );
      expect(Number(result.rows[0].count)).toBeGreaterThanOrEqual(1);
      expect(
        await connection().collection('opsalertdeliveries').countDocuments({}),
      ).toBe(0);
    });
  },
);
