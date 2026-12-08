import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AffiliateProviderRegistry } from 'src/affiliate/affiliate-provider.registry';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { InvolveService } from 'src/involve/involve.service';
import { NotificationService } from 'src/notification/notification.service';
import { OfferPendingReviewAlertService } from 'src/ops-alert/offer-pending-review-alert.service';
import { PointService } from 'src/point/point.service';
import { ReferralProgrammePort } from 'src/point/referral-programme.port';
import { PostgresReferralProgrammeAdapter } from 'src/point/referral-programme.postgres.adapter';
import { ReferralProgrammeService } from 'src/point/referral-programme.service';
import { QuestTaskTransactionService } from 'src/quest-task-engine/quest-task-transaction.service';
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
  callLog,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { JobService } from 'src/withdraw/cronjob/job.service';
import { WithdrawService } from 'src/withdraw/withdraw.service';

import { PostgresLegacyPurchaseAdapter } from './legacy-purchase.postgres.adapter';
import {
  legacyPurchasePointKey,
  legacySpecialPointKey,
} from './legacy-reward-identity';
import {
  legacyQuestPayoutConfigChecksum,
  legacyRewardManifestHash,
  legacyRewardManifestKey,
} from './legacy-reward-manifest';
import { TasksController } from './tasks.controller';
import { TasksPort } from './tasks.port';
import { PostgresTasksAdapter } from './tasks.postgres.adapter';
import { TasksService } from './tasks.service';

jest.mock('src/utils/helper', () => {
  const actual =
    jest.requireActual<typeof import('src/utils/helper')>('src/utils/helper');
  return {
    ...actual,
    rateCurrencyUSD: jest.fn().mockResolvedValue({ THB: 35 }),
  };
});

const RECORDED_NOW = new Date('2026-11-15T05:00:00.000Z');
const RECORDING_DIR = path.join(__dirname, '../test-support/recorded/tasks');
const TRANSPORT_HEADERS = new Set(['connection', 'date', 'keep-alive']);

const VALID_SECRET = 'recorded-tasks-secret';
const WRONG_SECRET = 'wrong-tasks-secret';

const FEE_RATE_ID = '656001000000000000000001';
const OFFER_ID = '656002000000000000000001';
const INVITER_ID = '656003000000000000000001';
const OPEN_USER_ID = '656003000000000000000002';
const HELD_USER_ID = '656003000000000000000003';
const CLOSED_USER_ID = '656003000000000000000004';
const SPECIAL_USER_ID = '656003000000000000000005';
const EXCLUDED_USER_ID = '656003000000000000000006';

const CONV_OPEN_ID = '656004000000000000000001';
const CONV_HELD_ID = '656004000000000000000002';
const CONV_CLOSED_ID = '656004000000000000000003';
const CONV_PAID_ID = '656004000000000000000004';
const CONV_CANONICAL_ID = '656004000000000000000005';
const CONV_NO_IDENTITY_ID = '656004000000000000000006';
const CONV_PENDING_1_ID = '656004000000000000000007';
const CONV_PENDING_2_ID = '656004000000000000000008';
const CONV_REJECTED_ID = '656004000000000000000009';
const CONV_ZERO_PAYOUT_ID = '65600400000000000000000a';
const CONV_OLD_HELD_ID = '65600400000000000000000b';
const CONV_REVERSED_ID = '65600400000000000000000c';
const CONV_QUARANTINED_ID = '65600400000000000000000d';
const CONV_SHOPEE_ID = '65600400000000000000000e';

const TRANSITION_PAID_ID = '656005000000000000000001';
const TRANSITION_REVERSED_V1_ID = '656005000000000000000002';
const TRANSITION_REVERSED_V2_ID = '656005000000000000000003';
const TRANSITION_QUARANTINED_ID = '656005000000000000000004';

const QUEST_READY_ID = '656006000000000000000001';
const QUEST_MISMATCH_ID = '656006000000000000000002';
const QUEST_FENCE_ID = '656006000000000000000003';
const QUEST_OPEN_ID = '656006000000000000000004';
const QUEST_LATER_ID = '656006000000000000000005';

const MANIFEST_READY_ID = '656007000000000000000001';
const MANIFEST_FENCE_ID = '656007000000000000000002';
const MANIFEST_OPEN_ID = '656007000000000000000003';
const MANIFEST_LATER_ID = '656007000000000000000004';
const MANIFEST_MISMATCH_ID = '656007000000000000000005';

const get = (p: string): RecordedRequest => ({ method: 'GET', path: p });

function readyPurchaseRow(
  id: string,
  userId: string,
  conversionId: number,
  extra: Record<string, unknown> = {},
) {
  const base = {
    id,
    conversion_id: conversionId,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: `prov-${conversionId}`,
    offer_id: 101,
    merchant_id: 501,
    offer_name: 'Shop Alpha',
    user_id: userId,
    aff_sub1: `user_id:${userId}`,
    conversion_status: 'approved',
    currency: 'USD',
    sale_amount: 10,
    payout: 20,
    datetime_conversion: new Date('2026-11-10T05:00:00.000Z'),
    legacy_point_reconciliation_status: 'ready',
    legacy_point_reconciliation_version: 1,
    ...extra,
  };
  return {
    ...base,
    legacy_point_payout_key: legacyPurchasePointKey(base),
  };
}

function closedQuestDoc(questId: string) {
  return {
    _id: new Types.ObjectId(questId),
    campaign_revision: 1,
    config_revision: 1,
    reward_model: 'legacy_v1' as const,
    timezone: 'Asia/Bangkok' as const,
    audience: { kind: 'all' as const, tier_ids: [] },
    reward_caps: {
      max_awards_per_user: null,
      max_referrals_per_user: null,
    },
    tasks: [],
    start_date: new Date('2026-10-01T00:00:00.000Z'),
    end_date: new Date('2026-10-31T23:59:59.000Z'),
    status: 'close',
    reward_status: false,
    reward_distribution_mode: 'campaign_end' as 'campaign_end' | 'after_days',
    reward_distribution_delay_days: 0,
    reward_distribution_scheduled_at: null,
    rewards: [],
    facebook_page: '',
    facebook_post: '',
    line: '',
    legacy_payout_reconciliation_status: 'ready' as const,
    legacy_payout_reconciliation_version: 1,
  };
}

function specialManifestData(
  manifestId: string,
  questId: string,
  checksum: string,
  extraRecipients: Array<{
    userId: string;
    amount: number;
    excluded?: boolean;
    exclusion_reason?: string;
  }> = [],
) {
  const recipients = [
    {
      user_id: SPECIAL_USER_ID,
      payout_key: legacySpecialPointKey(questId, SPECIAL_USER_ID),
      amount: 150,
    },
    ...extraRecipients.map((extra) => ({
      user_id: extra.userId,
      payout_key: legacySpecialPointKey(questId, extra.userId),
      amount: extra.amount,
      ...(extra.excluded ? { excluded: true } : {}),
      ...(extra.exclusion_reason
        ? { exclusion_reason: extra.exclusion_reason }
        : {}),
    })),
  ];
  return {
    id: manifestId,
    manifest_key: legacyRewardManifestKey(questId, 'special-next-round'),
    quest_id: questId,
    reward_type: 'special-next-round' as const,
    reconciliation_version: 1,
    status: 'ready' as const,
    recipients,
    quest_config_checksum: checksum,
    manifest_hash: legacyRewardManifestHash(
      questId,
      'special-next-round',
      1,
      recipients,
      undefined,
      checksum,
    ),
  };
}

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}

(skipReason ? describe.skip : describe)(
  'tasks routes and effects, recorded parity (Postgres)',
  () => {
    jest.setTimeout(120_000);
    let pg: TestPostgres;
    let pool: Pool;
    let schema = '';
    let app: INestApplication;
    const seenFiles = new Set<string>();
    const savedEnv: Record<string, string | undefined> = {};

    const pointCalls = callLog();
    const ingestCalls = callLog();
    const involveCalls = callLog();
    const delegateCalls = callLog();
    let onPointCredit: (() => Promise<void>) | undefined;
    let journalRequired = true;

    async function replay(name: string, req: RecordedRequest) {
      seenFiles.add(`${name}.json`);
      pointCalls.source.begin();
      ingestCalls.source.begin();
      involveCalls.source.begin();
      delegateCalls.source.begin();

      const res = await request(app.getHttpServer()).get(req.path);

      const pointOut = await pointCalls.source.end();
      const ingestOut = await ingestCalls.source.end();
      const involveOut = await involveCalls.source.end();
      const delegateOut = await delegateCalls.source.end();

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
          'PointService.addPointsToUser': unknown[];
          ConversionIngestService: unknown[];
          'InvolveService.getConversionAll': unknown[];
          ControllerDelegates: unknown[];
        };
      };

      const body = res.text === '' ? '' : res.body;
      expect(req).toEqual(recorded.request);
      expect(res.status).toBe(recorded.response.status);
      expect(headers).toEqual(recorded.response.headers);
      expect(body).toEqual(recorded.response.body);
      expect(JSON.parse(JSON.stringify(pointOut))).toEqual(
        recorded.effects['PointService.addPointsToUser'],
      );
      expect(JSON.parse(JSON.stringify(ingestOut))).toEqual(
        recorded.effects.ConversionIngestService,
      );
      expect(involveOut).toEqual(
        recorded.effects['InvolveService.getConversionAll'],
      );
      expect(delegateOut).toEqual(recorded.effects.ControllerDelegates);
    }

    async function insertConversion(row: Record<string, unknown>) {
      const absentKeys: string[] = [];
      if (row.conversion_id === undefined) absentKeys.push('conversion_id');
      if (row.currency === undefined) absentKeys.push('currency');
      if (row.datetime_conversion === undefined) {
        absentKeys.push('datetime_conversion');
      }
      await pool.query(
        `INSERT INTO "${schema}"."conversions" (
           id, conversion_id, source, provider_account, provider_conversion_id,
           offer_id, merchant_id, offer_name, user_id, aff_sub1,
           conversion_status, currency, sale_amount, payout, datetime_conversion,
           legacy_point_reconciliation_status, legacy_point_reconciliation_version,
           legacy_point_payout_key, legacy_point_amount, purchase_points_held_at,
           stored_absent_keys
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9, $10,
           $11, $12, $13, $14, $15,
           $16, $17, $18, $19, $20,
           $21
         )`,
        [
          row.id,
          row.conversion_id ?? 9299,
          row.source ?? null,
          row.provider_account ?? null,
          row.provider_conversion_id ?? null,
          row.offer_id,
          row.merchant_id,
          row.offer_name,
          row.user_id ?? null,
          row.aff_sub1 ?? null,
          row.conversion_status,
          row.currency ?? 'THB',
          row.sale_amount ?? 0,
          row.payout ?? 0,
          row.datetime_conversion ?? RECORDED_NOW,
          row.legacy_point_reconciliation_status ?? null,
          row.legacy_point_reconciliation_version ?? null,
          row.legacy_point_payout_key ?? null,
          row.legacy_point_amount ?? null,
          row.purchase_points_held_at ?? null,
          absentKeys.length > 0 ? absentKeys : null,
        ],
      );
    }

    async function insertQuest(
      quest: ReturnType<typeof closedQuestDoc>,
      checksum: string,
    ) {
      await pool.query(
        `INSERT INTO "${schema}"."quests" (
           id, campaign_revision, config_revision, reward_model, timezone,
           audience_kind, audience_tier_ids,
           reward_caps_max_awards_per_user, reward_caps_max_referrals_per_user,
           tasks, start_date, end_date, status,
           reward_status, reward_distribution_mode, reward_distribution_delay_days,
           reward_distribution_scheduled_at, rewards, facebook_page, facebook_post,
           line, legacy_payout_reconciliation_status, legacy_payout_reconciliation_version,
           legacy_payout_config_checksum
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9,
           $10, $11, $12, $13,
           $14, $15, $16, $17, $18, $19, $20,
           $21, $22, $23, $24
         )`,
        [
          quest._id.toHexString(),
          quest.campaign_revision,
          quest.config_revision,
          quest.reward_model,
          quest.timezone,
          quest.audience.kind,
          quest.audience.tier_ids,
          quest.reward_caps.max_awards_per_user,
          quest.reward_caps.max_referrals_per_user,
          JSON.stringify(quest.tasks),
          quest.start_date,
          quest.end_date,
          quest.status,
          quest.reward_status,
          quest.reward_distribution_mode,
          quest.reward_distribution_delay_days,
          quest.reward_distribution_scheduled_at,
          JSON.stringify(quest.rewards),
          quest.facebook_page,
          quest.facebook_post,
          quest.line,
          quest.legacy_payout_reconciliation_status,
          quest.legacy_payout_reconciliation_version,
          checksum,
        ],
      );
    }

    async function insertManifest(m: ReturnType<typeof specialManifestData>) {
      await pool.query(
        `INSERT INTO "${schema}"."legacy_reward_manifests" (
           id, manifest_key, quest_id, reward_type, reconciliation_version,
           status, recipients, quest_config_checksum, manifest_hash
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          m.id,
          m.manifest_key,
          m.quest_id,
          m.reward_type,
          m.reconciliation_version,
          m.status,
          JSON.stringify(m.recipients),
          m.quest_config_checksum,
          m.manifest_hash,
        ],
      );
    }

    beforeAll(async () => {
      const envOverrides: Record<string, string | undefined> = {
        FIREBASE_API_KEY: VALID_SECRET,
        INVOLVE_RECONCILIATION_ENABLED: undefined,
        PAYOUT_RECORD_DUAL_WRITE_ENABLED: undefined,
        MAX_CAP_ENFORCE_FROM: undefined,
        REFERRAL_V2_ENABLED: undefined,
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
      schema = await pg.createSchema('tasksrec');
      pool = pg.newPool(4);
      await applyAllMigrations(pool, schema);

      onPointCredit = undefined;
      await pool.query(
        `INSERT INTO "${schema}"."fee_rates" (id, system, system_stored, max_cap, max_cap_stored, referral_bonus_percent, referral_bonus_percent_stored)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [FEE_RATE_ID, 30, true, 500, true, 15, true],
      );
      await pool.query(
        `INSERT INTO "${schema}"."referralprogrammes" (id, inviter_reward_percent, inviter_max_cap)
         VALUES ($1, $2, $3)`,
        ['656000000000000000000001', 12, 1],
      );
      await pool.query(
        `INSERT INTO "${schema}"."offers" (id, offer_id, merchant_id, offer_name, source, status, max_cap)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [OFFER_ID, 101, 501, 'Shop Alpha', 'involve', 'approved', 500],
      );
      await pool.query(
        `INSERT INTO "${schema}"."users" (id, id_firebase, username, email, country, market)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          INVITER_ID,
          'fb-inviter',
          'inviter',
          'inviter@gogocash.test',
          'TH',
          'TH',
        ],
      );

      const modRef = await Test.createTestingModule({
        controllers: [TasksController],
        providers: [
          ReferralProgrammeService,
          {
            provide: ReferralProgrammePort,
            useValue: new PostgresReferralProgrammeAdapter(pool, schema),
          },
          TasksService,
          {
            provide: TasksPort,
            useValue: new PostgresTasksAdapter(pool, schema),
          },
          {
            provide: PostgresLegacyPurchaseAdapter,
            useValue: new PostgresLegacyPurchaseAdapter(pool, schema),
          },
          {
            provide: PointService,
            useValue: {
              hasOtherPurchaseCredit: async () => false,
              addPointsToUser: async (...args: unknown[]) => {
                pointCalls.record(...args);
                if (onPointCredit) await onPointCredit();
                return {};
              },
            },
          },
          {
            provide: ConversionIngestService,
            useValue: {
              upsertConversion: async (payload: unknown, options: unknown) => {
                ingestCalls.record('upsertConversion', payload, options);
                return { status: 'saved' };
              },
              upsertFromAuthoritativePull: async (
                conversion: unknown,
                source: unknown,
              ) => {
                ingestCalls.record(
                  'upsertFromAuthoritativePull',
                  conversion,
                  source,
                );
                return { status: 'saved' };
              },
            },
          },
          {
            provide: InvolveService,
            useValue: {
              getConversionAll: async (
                paging: { page: number; limit: number },
                filter: Record<string, unknown>,
              ) => {
                involveCalls.record(paging, filter);
                if (paging.page === 1) {
                  return {
                    data: {
                      data: [
                        { conversion_id: 9301, conversion_status: 'approved' },
                      ],
                      nextPage: true,
                    },
                  };
                }
                return {
                  data: {
                    data: [
                      { conversion_id: 9302, conversion_status: 'rejected' },
                    ],
                    nextPage: false,
                  },
                };
              },
            },
          },
          {
            provide: QuestTaskTransactionService,
            useValue: {
              durableJournalRequired: async () => journalRequired,
            },
          },
          {
            provide: NotificationService,
            useValue: {
              dispatch: async (...args: unknown[]) => {
                delegateCalls.record('NotificationService.dispatch', ...args);
                return { status: 'sent' };
              },
            },
          },
          {
            provide: AnalyticsService,
            useValue: {
              capture: async (...args: unknown[]) => {
                delegateCalls.record('AnalyticsService.capture', ...args);
              },
            },
          },
          {
            provide: JobService,
            useValue: {
              syncConversion: async () => {
                delegateCalls.record('JobService.syncConversion');
              },
              reconcileInvolveHistoricalCohorts: async (monthsBack: number) => {
                delegateCalls.record(
                  'JobService.reconcileInvolveHistoricalCohorts',
                  monthsBack,
                );
                return {
                  cohorts: [
                    {
                      cohort: '2026-09',
                      start: '2026-09-01',
                      end: '2026-09-30',
                      ingested: 2,
                      skippedFinal: 0,
                      skippedBackwards: 0,
                      skippedNeverStoredBeforeFloor: 0,
                      failedRows: 0,
                    },
                  ],
                  totalIngested: 2,
                  savedConversionIds: ['9301', '9302'],
                };
              },
            },
          },
          {
            provide: WithdrawService,
            useValue: {
              adminAddRewardConversionForQuest: async () => {
                delegateCalls.record(
                  'WithdrawService.adminAddRewardConversionForQuest',
                );
              },
            },
          },
          {
            provide: AffiliateProviderRegistry,
            useValue: {
              registeredProviders: () => [
                {
                  source: 'involve',
                  isEnabled: () => true,
                  syncOffers: async () => {
                    delegateCalls.record(
                      'AffiliateProvider.syncOffers',
                      'involve',
                    );
                    return { upserted: 3 };
                  },
                },
              ],
            },
          },
          {
            provide: OfferPendingReviewAlertService,
            useValue: {
              sweepAndAlert: async () => {
                delegateCalls.record(
                  'OfferPendingReviewAlertService.sweepAndAlert',
                );
                return { alerted: 0, status: 'noop' };
              },
            },
          },
        ],
      })
        .overrideGuard(AuthAdminGuard)
        .useValue({ canActivate: () => true })
        .overrideGuard(RolesGuard)
        .useValue({ canActivate: () => true })
        .overrideGuard(RateLimitGuard)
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
      [
        '01-wrong-secret-update-offers',
        get(`/tasks/update-offers/${WRONG_SECRET}`),
      ],
      [
        '02-wrong-secret-update-points',
        get(`/tasks/update-points/${WRONG_SECRET}`),
      ],
      [
        '03-wrong-secret-update-conversions',
        get(`/tasks/update-conversions/${WRONG_SECRET}`),
      ],
      [
        '04-wrong-secret-update-conversions-reward',
        get(`/tasks/update-conversions-reward/${WRONG_SECRET}`),
      ],
      [
        '05-wrong-secret-update-conversions-paid-to-approved',
        get(`/tasks/update-conversions-paid-to-approved/${WRONG_SECRET}`),
      ],
      [
        '06-wrong-secret-update-status-conversions-is-pending',
        get(`/tasks/update-status-conversions-is-pending/${WRONG_SECRET}`),
      ],
      [
        '07-wrong-secret-get-spacial-point-next-round',
        get(`/tasks/get-spacial-point-next-round/${WRONG_SECRET}`),
      ],
      [
        '08-wrong-secret-reconcile-conversions',
        get(`/tasks/reconcile-conversions/${WRONG_SECRET}`),
      ],
      ['09-update-offers', get(`/tasks/update-offers/${VALID_SECRET}`)],
      [
        '10-update-conversions',
        get(`/tasks/update-conversions/${VALID_SECRET}`),
      ],
      [
        '11-update-conversions-reward',
        get(`/tasks/update-conversions-reward/${VALID_SECRET}`),
      ],
      [
        '12-reconcile-conversions',
        get(`/tasks/reconcile-conversions/${VALID_SECRET}?months=3`),
      ],
    ])('%s', (name, req) => replay(name, req));

    it('seed open member and ready purchase', async () => {
      await pool.query(
        `INSERT INTO "${schema}"."users"
         (id, id_firebase, username, email, country, market, wallet_frozen, disabled, disabled_kind, referred_by, referral_bonus_eligible)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          OPEN_USER_ID,
          'fb-open',
          'openmember',
          'open@gogocash.test',
          'TH',
          'TH',
          false,
          false,
          'boolean',
          INVITER_ID,
          true,
        ],
      );
      await insertConversion(
        readyPurchaseRow(CONV_OPEN_ID, OPEN_USER_ID, 9001),
      );
      await insertConversion(
        readyPurchaseRow(CONV_REJECTED_ID, OPEN_USER_ID, 9004, {
          conversion_status: 'rejected',
        }),
      );
      await insertConversion(
        readyPurchaseRow(CONV_ZERO_PAYOUT_ID, OPEN_USER_ID, 9005, {
          payout: 0,
        }),
      );
      await insertConversion(
        readyPurchaseRow(CONV_OLD_HELD_ID, OPEN_USER_ID, 9006, {
          datetime_conversion: new Date('2026-09-01T05:00:00.000Z'),
          purchase_points_held_at: new Date('2026-09-15T05:00:00.000Z'),
        }),
      );
    });

    it('13-points-open-member', () =>
      replay(
        '13-points-open-member',
        get(`/tasks/update-points/${VALID_SECRET}`),
      ));

    it('seed held member and ready purchase', async () => {
      await pool.query(
        `INSERT INTO "${schema}"."users"
         (id, id_firebase, username, email, country, market, wallet_frozen, disabled, disabled_kind)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          HELD_USER_ID,
          'fb-held',
          'heldmember',
          'held@gogocash.test',
          'TH',
          'TH',
          true,
          false,
          'boolean',
        ],
      );
      await insertConversion(
        readyPurchaseRow(CONV_HELD_ID, HELD_USER_ID, 9002, {
          legacy_point_amount: 120,
        }),
      );
    });

    it('14-points-held-member', () =>
      replay(
        '14-points-held-member',
        get(`/tasks/update-points/${VALID_SECRET}`),
      ));

    it('seed closed member and ready purchase', async () => {
      await pool.query(
        `INSERT INTO "${schema}"."users"
         (id, id_firebase, username, email, country, market, disabled, disabled_kind, anonymized_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          CLOSED_USER_ID,
          'fb-closed',
          'closedmember',
          'closed@gogocash.test',
          'TH',
          'TH',
          true,
          'boolean',
          new Date('2026-10-01T00:00:00.000Z'),
        ],
      );
      await insertConversion(
        readyPurchaseRow(CONV_CLOSED_ID, CLOSED_USER_ID, 9003, {
          legacy_point_amount: 90,
        }),
      );
    });

    it('15-points-closed-member', () =>
      replay(
        '15-points-closed-member',
        get(`/tasks/update-points/${VALID_SECRET}`),
      ));

    it('seed paid-to-approved candidates and transition', async () => {
      const candidates = [
        {
          id: CONV_PAID_ID,
          conversion_id: 9201,
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: 'inv-9201',
          offer_id: 101,
          merchant_id: 501,
          offer_name: 'Shop Alpha',
          conversion_status: 'Paid',
          sale_amount: 200,
          payout: 10,
        },
        {
          id: CONV_CANONICAL_ID,
          conversion_id: 9202,
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: 'inv-9202',
          offer_id: 101,
          merchant_id: 501,
          offer_name: 'Shop Alpha',
          conversion_status: 'approved',
          sale_amount: 200,
          payout: 10,
        },
        {
          id: CONV_NO_IDENTITY_ID,
          source: 'involve',
          offer_id: 101,
          merchant_id: 501,
          offer_name: 'Shop Alpha',
          conversion_status: '  paid  ',
          sale_amount: 100,
          payout: 5,
        },
        {
          id: CONV_REVERSED_ID,
          conversion_id: 9203,
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: 'inv-9203',
          offer_id: 101,
          merchant_id: 501,
          offer_name: 'Shop Alpha',
          conversion_status: 'Paid',
          sale_amount: 200,
          payout: 10,
        },
        {
          id: CONV_QUARANTINED_ID,
          conversion_id: 9204,
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: 'inv-9204',
          offer_id: 101,
          merchant_id: 501,
          offer_name: 'Shop Alpha',
          conversion_status: 'Paid',
          sale_amount: 200,
          payout: 10,
        },
      ];
      for (const c of candidates) await insertConversion(c);

      const transitions = [
        {
          id: TRANSITION_PAID_ID,
          transition_id: 'tr-9201',
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: 'inv-9201',
          transition_version: 1,
          to_status: 'approved',
          event_type: 'approved',
          occurred_at: new Date('2026-11-15T05:00:00.000Z'),
          ordering_key: 'ord-9201',
          payload_hash: 'hash-9201',
          current: {},
          quarantined: false,
        },
        {
          id: TRANSITION_REVERSED_V1_ID,
          transition_id: 'tr-9203-v1',
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: 'inv-9203',
          transition_version: 1,
          to_status: 'approved',
          event_type: 'approved',
          occurred_at: new Date('2026-11-14T05:00:00.000Z'),
          ordering_key: 'ord-9203-v1',
          payload_hash: 'hash-9203-v1',
          current: {},
          quarantined: false,
        },
        {
          id: TRANSITION_REVERSED_V2_ID,
          transition_id: 'tr-9203-v2',
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: 'inv-9203',
          transition_version: 2,
          to_status: 'rejected',
          event_type: 'reversed',
          occurred_at: new Date('2026-11-15T04:00:00.000Z'),
          ordering_key: 'ord-9203-v2',
          payload_hash: 'hash-9203-v2',
          current: {},
          quarantined: false,
        },
        {
          id: TRANSITION_QUARANTINED_ID,
          transition_id: 'tr-9204',
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: 'inv-9204',
          transition_version: 1,
          to_status: 'approved',
          event_type: 'approved',
          occurred_at: new Date('2026-11-15T05:00:00.000Z'),
          ordering_key: 'ord-9204',
          payload_hash: 'hash-9204',
          current: {},
          quarantined: true,
        },
      ];
      for (const t of transitions) {
        await pool.query(
          `INSERT INTO "${schema}"."quest_conversion_transitions" (
             id, transition_id, source, provider_account, provider_conversion_id,
             transition_version, to_status, event_type, occurred_at,
             ordering_key, payload_hash, "current", quarantined
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [
            t.id,
            t.transition_id,
            t.source,
            t.provider_account,
            t.provider_conversion_id,
            t.transition_version,
            t.to_status,
            t.event_type,
            t.occurred_at,
            t.ordering_key,
            t.payload_hash,
            JSON.stringify(t.current),
            t.quarantined,
          ],
        );
      }
    });

    it('16-paid-to-approved', () =>
      replay(
        '16-paid-to-approved',
        get(`/tasks/update-conversions-paid-to-approved/${VALID_SECRET}`),
      ));

    it('21-paid-to-approved-journal-off', async () => {
      journalRequired = false;
      try {
        await replay(
          '21-paid-to-approved-journal-off',
          get(`/tasks/update-conversions-paid-to-approved/${VALID_SECRET}`),
        );
      } finally {
        journalRequired = true;
      }
    });

    it('seed pending conversions for pull', async () => {
      await insertConversion({
        id: CONV_PENDING_1_ID,
        conversion_id: 9301,
        source: 'involve',
        offer_id: 101,
        merchant_id: 501,
        offer_name: 'Shop Alpha',
        conversion_status: 'pending',
      });
      await insertConversion({
        id: CONV_PENDING_2_ID,
        conversion_id: 9302,
        source: null,
        offer_id: 101,
        merchant_id: 501,
        offer_name: 'Shop Alpha',
        conversion_status: 'pending',
      });
      await insertConversion({
        id: CONV_SHOPEE_ID,
        conversion_id: 9303,
        source: 'shopee',
        offer_id: 101,
        merchant_id: 501,
        offer_name: 'Shop Alpha',
        conversion_status: 'pending',
      });
    });

    it('17-pending-pull', () =>
      replay(
        '17-pending-pull',
        get(`/tasks/update-status-conversions-is-pending/${VALID_SECRET}`),
      ));

    it('22-pending-pull-switched-off', async () => {
      process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';
      try {
        await replay(
          '22-pending-pull-switched-off',
          get(`/tasks/update-status-conversions-is-pending/${VALID_SECRET}`),
        );
      } finally {
        delete process.env.INVOLVE_RECONCILIATION_ENABLED;
      }
    });

    it('seed ready quest and manifest for special points', async () => {
      const open = { ...closedQuestDoc(QUEST_OPEN_ID), status: 'open' };
      const openChecksum = legacyQuestPayoutConfigChecksum(open);
      const later = {
        ...closedQuestDoc(QUEST_LATER_ID),
        reward_distribution_mode: 'after_days' as const,
        reward_distribution_scheduled_at: new Date('2026-12-15T00:00:00.000Z'),
      };
      const laterChecksum = legacyQuestPayoutConfigChecksum(later);
      const ready = closedQuestDoc(QUEST_READY_ID);
      const readyChecksum = legacyQuestPayoutConfigChecksum(ready);

      await insertQuest(open, openChecksum);
      await insertQuest(later, laterChecksum);
      await insertQuest(ready, readyChecksum);

      await insertManifest(
        specialManifestData(MANIFEST_OPEN_ID, QUEST_OPEN_ID, openChecksum),
      );
      await insertManifest(
        specialManifestData(MANIFEST_LATER_ID, QUEST_LATER_ID, laterChecksum),
      );
      await insertManifest(
        specialManifestData(MANIFEST_READY_ID, QUEST_READY_ID, readyChecksum, [
          {
            userId: EXCLUDED_USER_ID,
            amount: 80,
            excluded: true,
            exclusion_reason: 'reviewed out',
          },
        ]),
      );
    });

    it('18-special-points-ready', () =>
      replay(
        '18-special-points-ready',
        get(`/tasks/get-spacial-point-next-round/${VALID_SECRET}`),
      ));

    it('seed checksum-mismatch quest for special points', async () => {
      const config = closedQuestDoc(QUEST_MISMATCH_ID);
      const checksum = legacyQuestPayoutConfigChecksum(config);
      await insertQuest(config, '0'.repeat(64));
      await insertManifest(
        specialManifestData(MANIFEST_MISMATCH_ID, QUEST_MISMATCH_ID, checksum),
      );
    });

    it('19-special-points-checksum-mismatch', () =>
      replay(
        '19-special-points-checksum-mismatch',
        get(`/tasks/get-spacial-point-next-round/${VALID_SECRET}`),
      ));

    it('retire mismatch quest and seed lost-fence quest and manifest', async () => {
      await pool.query(
        `UPDATE "${schema}"."quests" SET legacy_payout_reconciliation_status = $1 WHERE id = $2`,
        ['quarantined', QUEST_MISMATCH_ID],
      );
      const config = closedQuestDoc(QUEST_FENCE_ID);
      const checksum = legacyQuestPayoutConfigChecksum(config);
      await insertQuest(config, checksum);
      await insertManifest(
        specialManifestData(MANIFEST_FENCE_ID, QUEST_FENCE_ID, checksum),
      );
      onPointCredit = async () => {
        onPointCredit = undefined;
        await pool.query(
          `UPDATE "${schema}"."legacy_reward_manifests" SET status = $1 WHERE id = $2`,
          ['quarantined', MANIFEST_FENCE_ID],
        );
      };
    });

    it('20-special-points-lost-fence', async () => {
      try {
        await replay(
          '20-special-points-lost-fence',
          get(`/tasks/get-spacial-point-next-round/${VALID_SECRET}`),
        );
      } finally {
        onPointCredit = undefined;
      }
    });
  },
);
