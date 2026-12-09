import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  Controller,
  Param,
  Post,
  ValidationPipe,
  type ExecutionContext,
  type INestApplication,
  type Type,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import request from 'supertest';

import { AdminActivityPort } from 'src/admin/activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { AdminRoleService } from 'src/admin/roles/admin-role.service';
import { AdminRolesPort } from 'src/admin/roles/admin-roles.port';
import { PostgresAdminRolesAdapter } from 'src/admin/roles/admin-roles.postgres.adapter';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopePort } from 'src/admin/scope/admin-scope.port';
import { PostgresAdminScopeAdapter } from 'src/admin/scope/admin-scope.postgres.adapter';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { ShopOrdersWatchAdminController } from 'src/admin/shop-orders-watch/shop-orders-watch-admin.controller';
import { UntaggedOrdersAdminController } from 'src/admin/untagged-orders/untagged-orders-admin.controller';
import { PosthogPersonDeletionPort } from 'src/analytics/posthog-person-deletion.port';
import { PostgresPosthogPersonDeletionAdapter } from 'src/analytics/posthog-person-deletion.postgres.adapter';
import { SchedulerLockPort } from 'src/common/scheduler-lock/scheduler-lock.port';
import { SchedulerLockService } from 'src/common/scheduler-lock/scheduler-lock.service';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import envConfig from 'src/config/env.config';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { EmailService } from 'src/email/email.service';
import { NotificationSkipCountPort } from 'src/notification/notification-skip-count.port';
import { PostgresNotificationSkipCountAdapter } from 'src/notification/notification-skip-count.postgres.adapter';
import { NotificationSkipCounterService } from 'src/notification/notification-skip-counter.service';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import {
  RECORDED_HQ_ADMIN,
  callLog,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { AlertDigestsPort } from './alert-digests.port';
import { PostgresAlertDigestsAdapter } from './alert-digests.postgres.adapter';
import { AlertLedgerPort } from './alert-ledger.port';
import { PostgresAlertLedgerAdapter } from './alert-ledger.postgres.adapter';
import { AlertSweepsPort } from './alert-sweeps.port';
import { PostgresAlertSweepsAdapter } from './alert-sweeps.postgres.adapter';
import { DailyReportPort } from './daily-report.port';
import { PostgresDailyReportAdapter } from './daily-report.postgres.adapter';
import { ExternalHeartbeatService } from './external-heartbeat.service';
import {
  FAILED_TAPS_READER,
  TrackingTapsFailedTapsReader,
} from './failed-taps.reader';
import { InvolveNoticeSilenceService } from './involve-notice-silence.service';
import { OfferPendingReviewAlertService } from './offer-pending-review-alert.service';
import { OnHoldConversionDigestService } from './on-hold-conversion-digest.service';
import { OpsAlertRecipientsService } from './ops-alert-recipients.service';
import { OpsAlertService } from './ops-alert.service';
import { OpsDailyReportService } from './ops-daily-report.service';
import { OverdueConfirmationService } from './overdue-confirmation.service';
import { PartnerOrderNoticePort } from './partner-order-notice.port';
import { PostgresPartnerOrderNoticeAdapter } from './partner-order-notice.postgres.adapter';
import { PartnerOrderNoticeService } from './partner-order-notice.service';
import { ReferralDebtReportService } from './referral-debt-report.service';
import { ReferralDigestsPort } from './referral-digests.port';
import { PostgresReferralDigestsAdapter } from './referral-digests.postgres.adapter';
import { ScheduledFlowHealthService } from './scheduled-flow-health.service';
import { SchedulerHealthPort } from './scheduler-health.port';
import { PostgresSchedulerHealthAdapter } from './scheduler-health.postgres.adapter';
import { SchedulerHealthyDigestService } from './scheduler-healthy-digest.service';
import { SchedulerHeartbeatWatchdogService } from './scheduler-heartbeat-watchdog.service';
import { SchedulerHeartbeatWriter } from './scheduler-heartbeat.writer';
import { ShopOrdersWatchRunsPort } from './shop-orders-watch-runs.port';
import { PostgresShopOrdersWatchRunsAdapter } from './shop-orders-watch-runs.postgres.adapter';
import { ShopOrdersWatchRunsService } from './shop-orders-watch-runs.service';
import { ShopOrdersWatchService } from './shop-orders-watch.service';
import { StuckMintReservationAlertService } from './stuck-mint-reservation-alert.service';
import { TapReportsPort } from './tap-reports.port';
import { PostgresTapReportsAdapter } from './tap-reports.postgres.adapter';
import { TapsVsConversionsWeeklyService } from './taps-vs-conversions-weekly.service';
import { UntaggedOrderAlertSettingsPort } from './untagged-order-alert-settings.port';
import { PostgresUntaggedOrderAlertSettingsAdapter } from './untagged-order-alert-settings.postgres.adapter';
import { UntaggedOrderAlertSettingsService } from './untagged-order-alert-settings.service';
import { UntaggedOrdersWeeklyService } from './untagged-orders-weekly.service';
import { WithdrawSlaReminderService } from './withdraw-sla-reminder.service';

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

const RECORDED_NOW = new Date('2026-11-15T05:00:00.000Z');
const RECORDING_DIR = path.join(
  __dirname,
  '../test-support/recorded/ops-alert',
);
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

const ADMIN_ID = '6550ad000000000000000001';
const MEMBER_ID = '6550aa000000000000000001';
const OFFER_DOC_ID = '6550ae000000000000000001';
const WITHDRAW_DOC_ID = '6550b0000000000000000001';
const WITHDRAW_OTHER_ID = '6550b0000000000000000002';

const job = (slug: string): RecordedRequest => ({
  method: 'POST',
  path: `/_ops-alert-test/${slug}`,
});
const get = (p: string): RecordedRequest => ({ method: 'GET', path: p });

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

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}

(skipReason ? describe.skip : describe)(
  'ops-alert jobs and admin routes, recorded parity (Postgres)',
  () => {
    jest.setTimeout(120_000);
    let pg: TestPostgres;
    let pool: Pool;
    let schema = '';
    let app: INestApplication;
    const emailCalls = callLog();
    let emailSeq = 0;
    const seenFiles = new Set<string>();
    const savedEnv: Record<string, string | undefined> = {};

    async function replay(name: string, req: RecordedRequest) {
      seenFiles.add(`${name}.json`);
      emailCalls.source.begin();
      const agent = request(app.getHttpServer());
      const res =
        req.method === 'GET'
          ? await agent.get(req.path)
          : req.method === 'PATCH'
            ? await agent.patch(req.path).send(req.body as object)
            : await agent.post(req.path).send(req.body as object);
      const emailOut = await emailCalls.source.end();

      const headers: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(res.headers)) {
        if (!TRANSPORT_HEADERS.has(k)) headers[k] = v;
      }

      const recorded = JSON.parse(
        readFileSync(path.join(RECORDING_DIR, `${name}.json`), 'utf8'),
      ) as {
        request: RecordedRequest;
        response: {
          status: number;
          headers: Record<string, unknown>;
          body: unknown;
        };
        effects: {
          'EmailService.sendEmail': unknown[];
        };
      };

      expect(req).toEqual(recorded.request);
      expect(res.status).toBe(recorded.response.status);
      expect(headers).toEqual(recorded.response.headers);
      expect(res.body).toEqual(recorded.response.body);
      expect(emailOut).toEqual(recorded.effects['EmailService.sendEmail']);
    }

    async function insertConversion(
      idHex: string,
      convId: number,
      extra: {
        user_id?: string | null;
        aff_sub1?: string;
        conversion_status?: string;
        flag_reason?: string | null;
        partner_status?: string | null;
        partner_paid_at?: Date | null;
        partner_approved_at?: Date | null;
        datetime_conversion?: Date;
      },
    ) {
      await pool.query(
        `INSERT INTO "${schema}"."conversions"
         (id, conversion_id, offer_id, merchant_id, offer_name, source, user_id, aff_sub1,
          conversion_status, flag_reason, partner_status, partner_paid_at, partner_approved_at, datetime_conversion,
          currency, sale_amount, payout)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
        [
          idHex,
          convId,
          101,
          501,
          'Shop Alpha',
          'involve',
          extra.user_id ?? null,
          extra.aff_sub1 ?? '',
          extra.conversion_status ?? 'pending',
          extra.flag_reason ?? null,
          extra.partner_status ?? null,
          extra.partner_paid_at ?? null,
          extra.partner_approved_at ?? null,
          extra.datetime_conversion ?? RECORDED_NOW,
          'THB',
          0,
          0,
        ],
      );
    }

    beforeAll(async () => {
      const envOverrides: Record<string, string | undefined> = {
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
      for (const [k, v] of Object.entries(envOverrides)) {
        savedEnv[k] = process.env[k];
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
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

      pg = await startTestPostgres();
      schema = await pg.createSchema('opsalert');
      pool = pg.newPool(4);
      pool.on('connect', (client) => {
        void client.query(`SET search_path TO "${schema}"`);
      });
      await applyAllMigrations(pool, schema);

      await pool.query(
        `INSERT INTO "${schema}"."user_admins" (id, username, password, email, role, session_version)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          ADMIN_ID,
          'opslead',
          'synthetic-password-hash',
          'lead@gogocash.test',
          'superadmin',
          0,
        ],
      );

      emailSeq = 0;

      const modRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            isGlobal: true,
            ignoreEnvFile: true,
            load: [envConfig],
          }),
        ],
        controllers: [
          UntaggedOrdersAdminController,
          ShopOrdersWatchAdminController,
          OpsAlertTestController,
        ],
        providers: [
          BrandedEmailRenderer,
          {
            provide: EmailService,
            useValue: {
              sendEmail: async (payload: unknown) => {
                emailCalls.record(escapeInvisible(payload));
                emailSeq += 1;
                return { providerMessageId: `msg-recorded-${emailSeq}` };
              },
            },
          },
          {
            provide: NotificationSkipCountPort,
            useValue: new PostgresNotificationSkipCountAdapter(pool, schema),
          },
          NotificationSkipCounterService,
          {
            provide: SchedulerLockPort,
            useValue: {
              tryAcquire: async () => true,
              release: async () => undefined,
            },
          },
          SchedulerLockService,
          {
            provide: AdminScopePort,
            useValue: new PostgresAdminScopeAdapter(pool, schema),
          },
          AdminScopeService,
          {
            provide: AdminActivityPort,
            useValue: new PostgresAdminActivityAdapter(pool, schema),
          },
          AdminActivityService,
          {
            provide: AdminRolesPort,
            useValue: new PostgresAdminRolesAdapter(pool, schema),
          },
          AdminRoleService,
          {
            provide: PosthogPersonDeletionPort,
            useValue: new PostgresPosthogPersonDeletionAdapter(pool),
          },
          {
            provide: SchedulerHealthPort,
            useValue: new PostgresSchedulerHealthAdapter(pool, schema),
          },
          {
            provide: AlertLedgerPort,
            useValue: new PostgresAlertLedgerAdapter(pool, schema),
          },
          {
            provide: PartnerOrderNoticePort,
            useValue: new PostgresPartnerOrderNoticeAdapter(pool, schema),
          },
          {
            provide: UntaggedOrderAlertSettingsPort,
            useValue: new PostgresUntaggedOrderAlertSettingsAdapter(
              pool,
              schema,
            ),
          },
          {
            provide: ShopOrdersWatchRunsPort,
            useValue: new PostgresShopOrdersWatchRunsAdapter(pool, schema),
          },
          {
            provide: TapReportsPort,
            useValue: new PostgresTapReportsAdapter(pool, schema),
          },
          {
            provide: AlertSweepsPort,
            useValue: new PostgresAlertSweepsAdapter(pool, schema),
          },
          {
            provide: DailyReportPort,
            useValue: new PostgresDailyReportAdapter(pool, schema),
          },
          {
            provide: AlertDigestsPort,
            useValue: new PostgresAlertDigestsAdapter(pool, schema),
          },
          {
            provide: ReferralDigestsPort,
            useValue: new PostgresReferralDigestsAdapter(pool, schema),
          },
          {
            provide: FAILED_TAPS_READER,
            useClass: TrackingTapsFailedTapsReader,
          },
          OpsAlertService,
          OpsAlertRecipientsService,
          OfferPendingReviewAlertService,
          StuckMintReservationAlertService,
          OnHoldConversionDigestService,
          ReferralDebtReportService,
          OpsDailyReportService,
          WithdrawSlaReminderService,
          SchedulerHeartbeatWriter,
          SchedulerHeartbeatWatchdogService,
          SchedulerHealthyDigestService,
          ExternalHeartbeatService,
          ScheduledFlowHealthService,
          PartnerOrderNoticeService,
          InvolveNoticeSilenceService,
          OverdueConfirmationService,
          UntaggedOrderAlertSettingsService,
          UntaggedOrdersWeeklyService,
          TapsVsConversionsWeeklyService,
          ShopOrdersWatchService,
          ShopOrdersWatchRunsService,
        ],
      })
        .overrideGuard(AuthAdminGuard)
        .useValue({
          canActivate(ctx: ExecutionContext) {
            ctx.switchToHttp().getRequest().user = RECORDED_HQ_ADMIN;
            return true;
          },
        })
        .overrideGuard(RolesGuard)
        .useValue({ canActivate: () => true })
        .compile();

      app = modRef.createNestApplication();
      app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
      app.useGlobalFilters(new SanitisedExceptionFilter());
      await app.init();
    });

    afterAll(async () => {
      await app?.close();
      await pool?.end().catch(() => undefined);
      await pg?.stop().catch(() => undefined);
      jest.useRealTimers();
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      const missing = existsSync(RECORDING_DIR)
        ? readdirSync(RECORDING_DIR)
            .filter((f) => f.endsWith('.json') && !seenFiles.has(f))
            .sort()
        : [];
      checkEveryStepReplayed(missing, RECORDING_DIR, jestRunFilter());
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
        jest.setSystemTime(RECORDED_NOW);
      }
    });

    it('44-flow-health-failed', async () => {
      jest.setSystemTime(new Date('2026-11-15T05:02:00.000Z'));
      try {
        await replay('44-flow-health-failed', job('flow-health-failed'));
      } finally {
        jest.setSystemTime(RECORDED_NOW);
      }
    });

    it('make recorded-worker heartbeat stale', async () => {
      await pool.query(
        `UPDATE "${schema}"."scheduler_heartbeats" SET beat_at = $1 WHERE id = $2`,
        [new Date('2026-11-15T04:00:00.000Z'), 'recorded-worker'],
      );
    });

    it.each<[string, RecordedRequest]>([
      ['10-heartbeat-watchdog-stale', job('heartbeat-watchdog')],
      ['11-involve-silence-quiet', job('involve-silence')],
      ['12-partner-notice-saved', job('partner-notice-saved')],
      ['13-involve-silence-healthy', job('involve-silence')],
    ])('%s', (name, req) => replay(name, req));

    it('age partner order notice past 24 hours', async () => {
      await pool.query(
        `UPDATE "${schema}"."partner_order_notices" SET received_at = $1`,
        [new Date('2026-11-14T04:00:00.000Z')],
      );
    });

    it.each<[string, RecordedRequest]>([
      ['14-involve-silence-alerted', job('involve-silence')],
      ['15-partner-notice-save-failed', job('partner-notice-save-failed')],
      ['16-offer-pending-review-quiet', job('offer-pending-review')],
    ])('%s', (name, req) => replay(name, req));

    it('seed pending-review offer', async () => {
      await pool.query(
        `INSERT INTO "${schema}"."offers"
         (id, offer_id, merchant_id, offer_name, offer_name_display, source, status, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          OFFER_DOC_ID,
          101,
          501,
          'Shop Alpha',
          'Shop Alpha',
          'involve',
          'pending_review',
          new Date('2026-11-14T05:00:00.000Z'),
          new Date('2026-11-14T05:00:00.000Z'),
        ],
      );
    });

    it.each<[string, RecordedRequest]>([
      ['17-offer-pending-review-sent', job('offer-pending-review')],
      ['18-stuck-mint-quiet', job('stuck-mint')],
    ])('%s', (name, req) => replay(name, req));

    it('seed stuck mint reservation', async () => {
      await pool.query(
        `INSERT INTO "${schema}"."affiliate_mint_reservations"
         (id, offer_id, offer_id_kind, user_id, user_id_kind, status, lease_expires_at, lease_expires_at_kind)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          'res-stuck-1',
          101,
          'value',
          MEMBER_ID,
          'value',
          'provider_started',
          new Date('2026-11-15T04:00:00.000Z'),
          'value',
        ],
      );
    });

    it.each<[string, RecordedRequest]>([
      ['19-stuck-mint-sent', job('stuck-mint')],
      ['20-on-hold-digest-quiet', job('on-hold-digest')],
    ])('%s', (name, req) => replay(name, req));

    it('seed quarantined conversion', async () => {
      await insertConversion('6550af000000000000000001', 8001, {
        user_id: MEMBER_ID,
        aff_sub1: `user_id:${MEMBER_ID}`,
        conversion_status: 'quarantined',
        flag_reason: 'unmatched_attribution',
        datetime_conversion: new Date('2026-10-10T10:00:00.000Z'),
      });
    });

    it.each<[string, RecordedRequest]>([
      ['21-on-hold-digest-sent', job('on-hold-digest')],
      ['22-overdue-confirmation-quiet', job('overdue-confirmation')],
      ['23-payment-overdue-quiet', job('payment-overdue')],
    ])('%s', (name, req) => replay(name, req));

    it('seed overdue confirmation and payment-overdue conversions', async () => {
      await insertConversion('6550af000000000000000002', 8002, {
        user_id: MEMBER_ID,
        aff_sub1: `user_id:${MEMBER_ID}`,
        conversion_status: 'pending',
        datetime_conversion: new Date('2026-08-01T10:00:00.000Z'),
      });
      await insertConversion('6550af000000000000000003', 8003, {
        user_id: MEMBER_ID,
        aff_sub1: `user_id:${MEMBER_ID}`,
        conversion_status: 'approved',
        partner_status: 'approved',
        partner_paid_at: null,
        partner_approved_at: new Date('2026-08-15T10:00:00.000Z'),
        datetime_conversion: new Date('2026-08-01T10:00:00.000Z'),
      });
    });

    it.each<[string, RecordedRequest]>([
      ['24-overdue-confirmation-sent', job('overdue-confirmation')],
      ['25-payment-overdue-sent', job('payment-overdue')],
      ['26-withdraw-sla-quiet', job('withdraw-sla')],
    ])('%s', (name, req) => replay(name, req));

    it('seed overdue pending promptpay withdraw', async () => {
      await pool.query(
        `INSERT INTO "${schema}"."withdraws"
         (id, user_id, method, status, currency, amount_total, amount_net, percent_fee, withdraw_fee_final, conversion_id, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          WITHDRAW_OTHER_ID,
          MEMBER_ID,
          'promptpay',
          'pending',
          'THB',
          800,
          792,
          1,
          8,
          [8003],
          new Date('2026-11-10T03:00:00.000Z'),
          new Date('2026-11-10T03:00:00.000Z'),
        ],
      );
    });

    it('45-withdraw-sla-other-method', () =>
      replay('45-withdraw-sla-other-method', job('withdraw-sla')));

    it('seed overdue pending bank withdraw', async () => {
      await pool.query(
        `INSERT INTO "${schema}"."withdraws"
         (id, user_id, method, status, currency, amount_total, amount_net, percent_fee, withdraw_fee_final, conversion_id, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          WITHDRAW_DOC_ID,
          MEMBER_ID,
          'bank_transfer',
          'pending',
          'THB',
          500,
          495,
          1,
          5,
          [8003],
          new Date('2026-11-10T03:00:00.000Z'),
          new Date('2026-11-10T03:00:00.000Z'),
        ],
      );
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
      await insertConversion('6550af000000000000000004', 8004, {
        user_id: null,
        aff_sub1: '',
        conversion_status: 'pending',
        datetime_conversion: new Date('2026-11-13T04:00:00.000Z'),
      });
      await insertConversion('6550af000000000000000005', 8005, {
        user_id: null,
        aff_sub1: '',
        conversion_status: 'pending',
        datetime_conversion: new Date('2026-11-14T04:00:00.000Z'),
      });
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
      await pool.query(
        `INSERT INTO "${schema}"."shop_orders_watch_runs"
         (day, ran_at, mode, status, baseline_start, recent_start, recent_end, programmes, judged, flagged, near_misses, shops, shops_left_out)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          '2026-01-01',
          new Date('2026-01-01T05:00:00.000Z'),
          'apply',
          'not_enough_history',
          new Date('2025-12-01T17:00:00.000Z'),
          new Date('2025-12-15T17:00:00.000Z'),
          new Date('2025-12-22T17:00:00.000Z'),
          0,
          0,
          0,
          0,
          JSON.stringify([]),
          0,
        ],
      );
    });

    it.each<[string, RecordedRequest]>([
      ['35-shop-orders-watch-quiet', job('shop-orders-watch')],
      [
        '36-admin-shop-orders-watch-runs-first',
        get('/admin/shop-orders-watch/runs'),
      ],
    ])('%s', (name, req) => replay(name, req));

    it('seed baseline and recent taps plus baseline orders', async () => {
      const insertTap = async (idx: number, occurredAt: string) => {
        await pool.query(
          `INSERT INTO "${schema}"."tracking_taps" (id, result, partner, offer_id, occurred_at)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            `6550b1000000000000000${String(idx).padStart(3, '0')}`,
            'success',
            'involve',
            101,
            new Date(occurredAt),
          ],
        );
      };
      await insertTap(0, '2026-10-20T05:00:00.000Z');
      for (let i = 0; i < 100; i++) {
        await insertTap(i + 1, '2026-10-25T05:00:00.000Z');
      }
      for (let i = 0; i < 40; i++) {
        await insertTap(i + 101, '2026-11-07T05:00:00.000Z');
      }
      for (let i = 0; i < 25; i++) {
        await insertConversion(
          `6550af0000000000000001${String(i + 1).padStart(2, '0')}`,
          8101 + i,
          {
            user_id: MEMBER_ID,
            aff_sub1: `user_id:${MEMBER_ID}`,
            conversion_status: 'pending',
            datetime_conversion: new Date('2026-10-25T06:00:00.000Z'),
          },
        );
      }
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
      await pool.query(
        `INSERT INTO "${schema}"."tracking_taps" (id, result, partner, offer_id, countries, failure_code, occurred_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          '6550b2000000000000000001',
          'failure',
          'involve',
          101,
          ['TH'],
          'OFFER_NOT_AVAILABLE',
          new Date('2026-11-15T06:00:00.000Z'),
        ],
      );
      await pool.query(
        `INSERT INTO "${schema}"."tracking_tap_drop_counts" (id, count, updated_at) VALUES ($1, $2, $3)`,
        ['2026-11-15', 2, new Date('2026-11-16T05:00:00.000Z')],
      );
      await pool.query(
        `INSERT INTO "${schema}"."mission_orders"
         (id, offer_id, offer_id_kind, status, purchase_date, purchase_date_kind, partner_record_status, offer_snapshot, created_at, created_at_kind)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          '6550b3000000000000000001',
          OFFER_DOC_ID,
          'objectid',
          'pending',
          new Date('2026-11-10T05:00:00.000Z'),
          'date',
          null,
          JSON.stringify({ name: 'Shop Alpha', source: 'involve' }),
          new Date('2026-11-14T05:00:00.000Z'),
          'date',
        ],
      );
    });

    it('40-ops-daily-report-sending', () =>
      replay('40-ops-daily-report-sending', job('daily-report')));

    it('refresh the heartbeat so the next digest still has one live owner', async () => {
      await pool.query(
        `UPDATE "${schema}"."scheduler_heartbeats" SET beat_at = $1 WHERE id = $2`,
        [new Date('2026-11-16T05:00:00.000Z'), 'recorded-worker'],
      );
    });

    it('46-healthy-digest-failed-flow', () =>
      replay('46-healthy-digest-failed-flow', job('healthy-digest')));

    it('seed a second fresh heartbeat', async () => {
      await pool.query(
        `INSERT INTO "${schema}"."scheduler_heartbeats" (id, owner_token, beat_at, boot_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          'recorded-other',
          '00000000-0000-4000-8000-000000000002',
          new Date('2026-11-16T05:00:00.000Z'),
          new Date('2026-11-16T05:00:00.000Z'),
          new Date('2026-11-16T05:00:00.000Z'),
          new Date('2026-11-16T05:00:00.000Z'),
        ],
      );
    });

    it('47-heartbeat-watchdog-conflict', () =>
      replay('47-heartbeat-watchdog-conflict', job('heartbeat-watchdog')));
  },
);
