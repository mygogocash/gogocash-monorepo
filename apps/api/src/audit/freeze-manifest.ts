import type {
  ApiRouteInventory,
  RouteMaintenance,
} from './api-route-inventory';

/**
 * Freeze manifest (#3011, plan §9.3). A migration write freeze is only as
 * good as its list of writers: a scheduler, timer or boot hook that the
 * freeze does not switch off keeps writing to the fenced store, and a job
 * with an external side effect (push, email, an R2 delete) cannot be undone
 * by a rollback. This file derives that list from the API source, adds the
 * classifications the source cannot state, and sweepFreezeManifest fails
 * when the committed manifest and the code disagree.
 *
 * Rows are keyed `file#Class.method`, never by line number, so an unrelated
 * edit does not churn the manifest. The manifest carries no source revision
 * and no values: schedule expressions, env switch names and route paths only.
 */
export const FREEZE_MANIFEST_SCHEMA = 'gogocash.freeze-manifest.v1' as const;

/** One API source file, `rel` relative to apps/api/src with `/` separators. */
export interface FreezeSource {
  readonly rel: string;
  readonly src: string;
}

export type SchedulerKind = 'cron' | 'interval' | 'timeout';

/**
 * How a scheduled site is switched off, derived from its code:
 * - `legacy`: opens with `if (!isLegacyCronJobEnabled('<id>')) return;` (or
 *   the bare `isLegacyCronEnabled()`), so CRON_ENABLED=false stops it;
 * - `quest_v2`: QuestTaskTransactionService.enabled (QUEST_TASK_V2_ENABLED);
 * - `provisional`: provisionalScoreMode() and the consumer switch;
 * - `watchdog`: SCHEDULER_WATCHDOG_ENABLED;
 * - `per_replica_cache`: deliberately ungated, listed in PER_REPLICA_CACHE_SITES;
 * - `other:<ENV>`: an opening return on that env switch;
 * - `ungated`: none of the above, which the sweep refuses.
 */
export type SchedulerGate =
  | 'legacy'
  | 'quest_v2'
  | 'provisional'
  | 'watchdog'
  | 'per_replica_cache'
  | `other:${string}`
  | 'ungated';

/** An effect outside the database, which a rollback cannot undo. */
export type SideEffect =
  | 'push'
  | 'email'
  | 'line'
  | 'onchain'
  | 'partner_api'
  | 'r2_delete'
  | 'analytics'
  | 'none';

/** The order side effects are written in, so the JSON is stable. */
const SIDE_EFFECT_ORDER: readonly SideEffect[] = [
  'push',
  'email',
  'line',
  'onchain',
  'partner_api',
  'r2_delete',
  'analytics',
  'none',
];

/** What a boot hook does to shared state when an instance starts. */
export type LifecycleClass = 'data-write' | 'index-ddl' | 'cache-only' | 'none';

export type LifecycleHook = 'onModuleInit' | 'onApplicationBootstrap';

export interface SchedulerSiteRow {
  readonly key: string;
  readonly kind: SchedulerKind;
  /** The decorator's argument text, whitespace collapsed. */
  readonly schedule: string;
  readonly gate: SchedulerGate;
  /** The scheduler-ownership boot-line key that reports the gate. */
  readonly owner: string;
  readonly side_effects: readonly SideEffect[];
}

export interface TimerRow {
  readonly key: string;
  readonly gate: SchedulerGate;
  readonly owner: string;
  readonly side_effects: readonly SideEffect[];
}

export interface LegacyGateCallRow {
  readonly key: string;
}

export interface LifecycleHookRow {
  readonly key: string;
  readonly hook: LifecycleHook;
  readonly classification: LifecycleClass | 'unclassified';
  readonly side_effects: readonly SideEffect[];
}

export interface GetWriterRow {
  readonly key: string;
  readonly method: string;
  readonly path: string;
  readonly handler: string;
  readonly maintenance: RouteMaintenance;
}

export interface SideEffectJobRow {
  readonly key: string;
  readonly side_effects: readonly SideEffect[];
}

export interface R2ReferenceReview {
  readonly file: string;
  readonly reason: string;
}

export interface TelegramPollerRow {
  readonly file: string;
  readonly gate: string;
  readonly switch: string;
  readonly boot_line_key: string;
}

export interface T0ServiceSetting {
  readonly service: string;
  readonly apply_env: boolean;
  readonly stopped: boolean;
}

export interface T0Settings {
  readonly env: Readonly<Record<string, string>>;
  readonly services: readonly T0ServiceSetting[];
  /** Boot-line keys that must read `off` on every service at T-0. */
  readonly boot_line_all_off: readonly string[];
  /** Money switches the freeze leaves as they are; the API is down or refusing writes. */
  readonly money_switches_outside_all_off: readonly string[];
}

/**
 * Settings that must be live by T-15 (plan §9.4, whose T-15 row checks them),
 * ahead of the T-0 settings, and held through the window: the T-0 settings add
 * to them, never replace them.
 */
export interface TMinus15Settings {
  readonly env: Readonly<Record<string, string>>;
  readonly services: readonly T0ServiceSetting[];
}

export interface FreezeManifest {
  readonly schema: typeof FREEZE_MANIFEST_SCHEMA;
  readonly scheduler_sites: readonly SchedulerSiteRow[];
  readonly timers: readonly TimerRow[];
  readonly legacy_gate_calls: readonly LegacyGateCallRow[];
  readonly lifecycle_hooks: readonly LifecycleHookRow[];
  readonly get_writers: readonly GetWriterRow[];
  readonly r2_delete_jobs: readonly string[];
  readonly side_effect_jobs: readonly SideEffectJobRow[];
  readonly r2_reference_reviews: readonly R2ReferenceReview[];
  readonly telegram_poller: TelegramPollerRow | null;
  readonly t_minus_15_settings: TMinus15Settings;
  readonly t0_settings: T0Settings;
}

/** The sections derived from source alone; the route section needs a booted inventory. */
export type FreezeSourceSections = Omit<FreezeManifest, 'get_writers'>;

/**
 * Classifications the source cannot state. Each map is keyed like the rows;
 * a code row missing here is emitted unclassified, which the sweep refuses.
 */
export interface FreezeCuration {
  readonly perReplicaCacheSites: ReadonlySet<string>;
  readonly sideEffects: Readonly<Record<string, readonly SideEffect[]>>;
  readonly lifecycleClasses: Readonly<Record<string, LifecycleClass>>;
  readonly r2ReferenceReviews: Readonly<Record<string, string>>;
}

/**
 * Schedules that maintain this process's own cache and so run on every
 * replica (the legacy-cron gate sweep exempts the same file).
 */
const PER_REPLICA_CACHE_SITES: ReadonlySet<string> = new Set([
  'involve/involve-token-prewarm.cron.ts#InvolveTokenPrewarmCron.run',
]);

const NONE: readonly SideEffect[] = ['none'];

/**
 * External effects per scheduler site, timer and boot hook. Database writes
 * are not listed: the fence stops those. `none` means the row was reviewed
 * and reaches nothing outside the database. A provider read counts too: it
 * reaches outside the database, and its result is usually written back.
 */
const SIDE_EFFECTS: Readonly<Record<string, readonly SideEffect[]>> = {
  // Scheduler sites.
  'admin/stuck-reservations/stuck-reservation-autoclear.cron.ts#StuckReservationAutoClearCron.run':
    NONE,
  'affiliate/multi-link-rate-refresh.cron.ts#MultiLinkRateRefreshCron.run': [
    'partner_api',
  ],
  'analytics/analytics-outbox-consumer.service.ts#AnalyticsOutboxConsumerService.scheduledDrain':
    ['analytics'],
  'analytics/person-profile-sync.service.ts#PersonProfileSyncService.nightlyPersonProfileSync':
    ['analytics'],
  'analytics/posthog-person-deletion.service.ts#PosthogPersonDeletionService.scheduledProcessDue':
    ['analytics'],
  'channel-usage/channel-usage-snapshot.cron.ts#ChannelUsageSnapshotCron.run': [
    'line',
  ],
  'customer-billing/gogopass-reconciliation.service.ts#GoGoPassReconciliationService.reconcileOnSchedule':
    ['email', 'partner_api'],
  'customer-billing/revenuecat-entitlement-refresh.service.ts#RevenueCatEntitlementRefreshService.refreshOnSchedule':
    ['partner_api'],
  'involve-xtra/commissions-xtra.scheduler.ts#CommissionsXtraScheduler.dailyCampaigns':
    ['partner_api', 'analytics'],
  'involve-xtra/commissions-xtra.scheduler.ts#CommissionsXtraScheduler.nightlyShopeeXtra':
    ['partner_api', 'analytics'],
  'involve/involve-token-prewarm.cron.ts#InvolveTokenPrewarmCron.run': [
    'partner_api',
  ],
  'involve/involve-tracking-liveness.cron.ts#InvolveTrackingLivenessCron.drainTrackingLivenessRuns':
    ['email', 'partner_api'],
  'notification-campaign/campaign-outbox-consumer.service.ts#CampaignOutboxConsumerService.scheduledDrain':
    ['push', 'email'],
  'notification/expo-receipt-reconciler.service.ts#ExpoReceiptReconcilerService.scheduledReconcile':
    ['push'],
  'notification/gogopass-trial-reminder.service.ts#GoGoPassTrialReminderService.remindOnSchedule':
    ['push'],
  'notification/push-outbox-consumer.service.ts#PushOutboxConsumerService.scheduledDrain':
    ['push'],
  'offer/tasksService.ts#TasksService.handleCron': ['email', 'partner_api'],
  'ops-alert/involve-notice-silence.cron.ts#InvolveNoticeSilenceCron.run': [
    'email',
  ],
  'ops-alert/on-hold-conversion-digest.cron.ts#OnHoldConversionDigestCron.run':
    ['email'],
  'ops-alert/ops-daily-report.cron.ts#OpsDailyReportCron.run': ['email'],
  'ops-alert/overdue-confirmation.cron.ts#OverdueConfirmationCron.run': [
    'email',
  ],
  'ops-alert/scheduler-healthy-digest.cron.ts#SchedulerHealthyDigestCron.run': [
    'email',
    'partner_api',
  ],
  'ops-alert/scheduler-heartbeat-watchdog.cron.ts#SchedulerHeartbeatWatchdogCron.run':
    ['email'],
  'ops-alert/scheduler-heartbeat.writer.ts#SchedulerHeartbeatWriter.scheduledBeat':
    NONE,
  'ops-alert/stuck-mint-reservation.cron.ts#StuckMintReservationCron.run': [
    'email',
  ],
  'ops-alert/taps-vs-conversions-weekly.cron.ts#TapsVsConversionsWeeklyCron.run':
    ['email'],
  'ops-alert/untagged-orders-weekly.cron.ts#UntaggedOrdersWeeklyCron.run': [
    'email',
  ],
  'ops-alert/withdraw-sla-reminder.cron.ts#WithdrawSlaReminderCron.run': [
    'email',
  ],
  'pdpa/pdpa-export-retention.cron.ts#PdpaExportRetentionCron.run': [
    'r2_delete',
  ],
  'point/quest-auto-close.cron.ts#QuestAutoCloseCron.run': NONE,
  'point/quest-media-cleanup.service.ts#QuestMediaCleanupService.retryPending':
    ['r2_delete'],
  'point/quest-media-write.service.ts#QuestMediaWriteService.recoverCommittedReplacementCleanup':
    ['r2_delete'],
  'point/quest-media-write.service.ts#QuestMediaWriteService.recoverExpiredCommands':
    ['r2_delete'],
  'point/tasksService.ts#TasksService.scheduledHandleCron': [
    'push',
    'email',
    'analytics',
  ],
  'policy/policy-aggregate.service.ts#PolicyAggregateService.retryPendingCleanupOnSchedule':
    ['r2_delete'],
  'policy/policy-media-cleanup.service.ts#PolicyMediaCleanupService.retryPendingLegacyReplacementsOnSchedule':
    ['r2_delete'],
  'policy/policy-media-write.service.ts#PolicyMediaWriteService.recoverExpiredCommandsOnSchedule':
    ['r2_delete'],
  'quest-provisional-score/quest-provisional-score.coordinator.ts#QuestProvisionalScoreCoordinator.scheduledGapScan':
    NONE,
  'quest-provisional-score/quest-provisional-score.point-refresh.ts#QuestProvisionalScorePointRefresh.scheduledPointGapScan':
    NONE,
  'quest-provisional-score/quest-provisional-score.worker.ts#QuestProvisionalScoreWorker.scheduledDrain':
    NONE,
  'quest-task-engine/quest-outbox-consumer.service.ts#QuestOutboxConsumerService.scheduledDrain':
    ['push', 'email', 'analytics'],
  'quest-task-engine/quest-reconciliation.service.ts#QuestReconciliationService.scheduledReconcile':
    NONE,
  'spend/spend-import.service.ts#SpendImportService.drainTick': [
    'partner_api',
    'analytics',
  ],
  'support-inbox/support-retention.cron.ts#SupportRetentionCron.run': NONE,
  'user/referral-reconcile.cron.ts#ReferralReconcileCron.run': NONE,
  'user/user.service.ts#UserService.purgeDueAccountDeletionsCron': [
    'email',
    'partner_api',
    'r2_delete',
  ],
  'withdraw/quest-provisional-score-reconciliation.service.ts#QuestProvisionalScoreReconciliationService.scheduledReconciliation':
    NONE,
  'withdraw/tasksService.ts#TasksService.addConversionReward': NONE,
  'withdraw/tasksService.ts#TasksService.handleCron': [
    'email',
    'partner_api',
    'analytics',
  ],
  'withdraw/tasksService.ts#TasksService.handleHistoricalReconciliation': [
    'email',
    'partner_api',
    'analytics',
  ],
  // Timers.
  'quest-provisional-score/quest-provisional-score.coordinator.ts#QuestProvisionalScoreCoordinator.scheduledGapScan@setInterval':
    NONE,
  'quest-provisional-score/quest-provisional-score.point-refresh.ts#QuestProvisionalScorePointRefresh.scheduledPointGapScan@setInterval':
    NONE,
  'withdraw/solana/solana-rail-status.service.ts#SolanaRailStatusService.onApplicationBootstrap@setInterval':
    ['onchain'],
  // Boot hooks.
  'admin/notifications/admin-notification.service.ts#AdminNotificationService.onModuleInit':
    NONE,
  'admin/roles/admin-role.service.ts#AdminRoleService.onModuleInit': NONE,
  'admin/scope/admin-scope.service.ts#AdminScopeService.onModuleInit': NONE,
  'app-chrome/app-chrome.service.ts#AppChromeService.onApplicationBootstrap':
    NONE,
  'auth-provider-availability/auth-provider-availability.service.ts#AuthProviderAvailabilityService.onApplicationBootstrap':
    NONE,
  'auth/rate-limit-shared.module.ts#RateLimitSharedModule.onModuleInit': NONE,
  'countries/countries.service.ts#CountriesService.onApplicationBootstrap':
    NONE,
  'daily-checkin/daily-checkin.service.ts#DailyCheckinService.onModuleInit':
    NONE,
  // #3097 — wires helper callbacks only; Mongo last-good writes are request-path.
  'fx/fx-rate-store.service.ts#FxRateStoreService.onModuleInit': NONE,
  'involve/involve-tracking-liveness.service.ts#InvolveTrackingLivenessService.onModuleInit':
    NONE,
  'involve/involve.service.ts#InvolveService.onApplicationBootstrap': NONE,
  'involve/involve.service.ts#InvolveService.onModuleInit': ['partner_api'],
  'offer/landing-rail-market-index.reporter.ts#LandingRailMarketIndexReporter.onApplicationBootstrap':
    NONE,
  'offer/offer.service.ts#OfferService.onApplicationBootstrap': NONE,
  'offer/specific-page-banner-market-index.reporter.ts#SpecificPageBannerMarketIndexReporter.onApplicationBootstrap':
    NONE,
  'ops-alert/scheduler-heartbeat.writer.ts#SchedulerHeartbeatWriter.onApplicationBootstrap':
    NONE,
  'point/quest-media-cleanup.service.ts#QuestMediaCleanupService.onModuleInit':
    NONE,
  'point/quest-media-write.service.ts#QuestMediaWriteService.onModuleInit':
    NONE,
  'point/referral-programme.service.ts#ReferralProgrammeService.onModuleInit':
    NONE,
  'product-access/product-access.service.ts#ProductAccessService.onApplicationBootstrap':
    NONE,
  'quest-provisional-score/quest-provisional-score.startup.ts#QuestProvisionalScoreStartupGuard.onModuleInit':
    NONE,
  'spend/spend-import.service.ts#SpendImportService.onModuleInit': NONE,
  // #3109 — drops the legacy fixed-TTL tap index once the partial TTL exists.
  'tracking-tap/tracking-tap.service.ts#TrackingTapService.onModuleInit': NONE,
  'withdraw/payout-shadow-histogram.module.ts#PayoutShadowHistogramModule.onModuleInit':
    NONE,
  'withdraw/solana/solana-rail-status.service.ts#SolanaRailStatusService.onApplicationBootstrap':
    ['onchain'],
  'withdraw/stablecoin-withdraw-fee.seed.ts#StablecoinWithdrawFeeSeed.onApplicationBootstrap':
    NONE,
};

/** What each boot hook does to shared state when an instance starts; the strongest wins. */
const LIFECYCLE_CLASSES: Readonly<Record<string, LifecycleClass>> = {
  'admin/notifications/admin-notification.service.ts#AdminNotificationService.onModuleInit':
    'index-ddl',
  'admin/roles/admin-role.service.ts#AdminRoleService.onModuleInit':
    'data-write',
  'admin/scope/admin-scope.service.ts#AdminScopeService.onModuleInit':
    'data-write',
  'app-chrome/app-chrome.service.ts#AppChromeService.onApplicationBootstrap':
    'data-write',
  'auth-provider-availability/auth-provider-availability.service.ts#AuthProviderAvailabilityService.onApplicationBootstrap':
    'none',
  'auth/rate-limit-shared.module.ts#RateLimitSharedModule.onModuleInit':
    'index-ddl',
  'countries/countries.service.ts#CountriesService.onApplicationBootstrap':
    'data-write',
  'daily-checkin/daily-checkin.service.ts#DailyCheckinService.onModuleInit':
    'index-ddl',
  // #3097 — boot wires helper callbacks that persist last-good FX to Mongo.
  'fx/fx-rate-store.service.ts#FxRateStoreService.onModuleInit': 'data-write',
  'involve/involve-tracking-liveness.service.ts#InvolveTrackingLivenessService.onModuleInit':
    'index-ddl',
  'involve/involve.service.ts#InvolveService.onApplicationBootstrap':
    'index-ddl',
  'involve/involve.service.ts#InvolveService.onModuleInit': 'cache-only',
  // Backfills `market` on legacy rows before it rebuilds the index.
  'offer/landing-rail-market-index.reporter.ts#LandingRailMarketIndexReporter.onApplicationBootstrap':
    'data-write',
  'offer/offer.service.ts#OfferService.onApplicationBootstrap': 'index-ddl',
  'offer/specific-page-banner-market-index.reporter.ts#SpecificPageBannerMarketIndexReporter.onApplicationBootstrap':
    'index-ddl',
  'ops-alert/scheduler-heartbeat.writer.ts#SchedulerHeartbeatWriter.onApplicationBootstrap':
    'data-write',
  'point/quest-media-cleanup.service.ts#QuestMediaCleanupService.onModuleInit':
    'index-ddl',
  'point/quest-media-write.service.ts#QuestMediaWriteService.onModuleInit':
    'index-ddl',
  'point/referral-programme.service.ts#ReferralProgrammeService.onModuleInit':
    'data-write',
  'product-access/product-access.service.ts#ProductAccessService.onApplicationBootstrap':
    'data-write',
  'quest-provisional-score/quest-provisional-score.startup.ts#QuestProvisionalScoreStartupGuard.onModuleInit':
    'none',
  'spend/spend-import.service.ts#SpendImportService.onModuleInit': 'index-ddl',
  // #3109 — drops legacy tap TTL index name once the status-based TTL is live.
  'tracking-tap/tracking-tap.service.ts#TrackingTapService.onModuleInit':
    'index-ddl',
  'withdraw/payout-shadow-histogram.module.ts#PayoutShadowHistogramModule.onModuleInit':
    'index-ddl',
  'withdraw/solana/solana-rail-status.service.ts#SolanaRailStatusService.onApplicationBootstrap':
    'data-write',
  'withdraw/stablecoin-withdraw-fee.seed.ts#StablecoinWithdrawFeeSeed.onApplicationBootstrap':
    'data-write',
};

/**
 * Scheduler or boot-hook files that name an R2 delete path but whose
 * scheduled and boot rows were reviewed and delete nothing.
 */
const R2_REFERENCE_REVIEWS: Readonly<Record<string, string>> = {
  'offer/offer.service.ts':
    'the boot hook drops a legacy index; the media deletes are route-driven',
};

export const DEFAULT_FREEZE_CURATION: FreezeCuration = {
  perReplicaCacheSites: PER_REPLICA_CACHE_SITES,
  sideEffects: SIDE_EFFECTS,
  lifecycleClasses: LIFECYCLE_CLASSES,
  r2ReferenceReviews: R2_REFERENCE_REVIEWS,
};

/**
 * The plan §9.3 T-0 settings, applied on both services, plus:
 * - TELEGRAM_POLLER_ENABLED, so the poller stops wherever a token is set;
 * - the three switches the boot line reports independently of CRON_ENABLED
 *   (the provisional consumer, person-profile sync and the hop probes), so
 *   the line reads all-off whatever production holds today. The probes are
 *   on when unset;
 * - SOLANA_WITHDRAW_ENABLED, because the Solana rail status timer is
 *   deliberately outside the cron gate and records halt causes on the latch
 *   (a database write) on every service. Its own `solana-withdraw rail=`
 *   boot line reports it.
 * The sweep spec fails when a scheduler site or timer in the manifest still
 * runs under these settings and is not a reviewed exemption.
 */
const T0_SETTINGS: T0Settings = {
  env: {
    CRON_ENABLED: 'false',
    QUEST_TASK_V2_ENABLED: 'false',
    QUEST_PROVISIONAL_SCORE_MODE: 'off',
    SCHEDULER_WATCHDOG_ENABLED: 'false',
    WITHDRAWALS_ENABLED: 'false',
    TELEGRAM_POLLER_ENABLED: 'false',
    QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED: 'false',
    PERSON_PROFILE_SYNC_ENABLED: 'false',
    TRACKING_LIVENESS_PROBES_ENABLED: 'false',
    SOLANA_WITHDRAW_ENABLED: 'false',
  },
  services: [
    { service: 'gogocash-api', apply_env: true, stopped: false },
    { service: 'gogocash-worker', apply_env: true, stopped: true },
  ],
  boot_line_all_off: [
    'legacy_crons',
    'quest_v2',
    'quest_provisional',
    'quest_provisional_consumer',
    'telegram',
    'withdrawals',
    'withdrawal_requests',
    'withdrawal_settlements',
    'person_profile_sync',
    'revenuecat_refresh',
    'tracking_liveness_probes',
    'referral_reconcile',
    'purchase_payout_repair',
    'solana_sender',
    'watchdog',
  ],
  money_switches_outside_all_off: ['referral_bonus', 'referral_view_tracking'],
};

/**
 * The plan §9.4 T-15 settings: REWARDED_ADS_PERMIT_ISSUANCE_PAUSED, the
 * issue-vs-redeem gate that the inbound manifest's `stop-issuance` rows for
 * GET and POST /ads/rewarded/ssv require. New permits are refused with
 * MAINTENANCE while the SSV callback keeps redeeming the ones already issued,
 * whose 15-minute TTL ends by T-0; turning rewarded ads off instead would drop
 * those mints. Only the API serves the permit route, so only it gets the
 * setting. The ads specs pin it to the runtime gate.
 *
 * The switch must be live by T-15, not set then. A Railway variable change
 * redeploys the service, and the switch takes effect only once the new
 * deployment serves; a permit issued before that stays redeemable for its TTL,
 * past T-0. The §9.4 runbook owns the exact time. The API's boot line
 * `rewarded-ads permit-issuance=paused` confirms the deployment, and once it
 * shows, an authenticated POST /ads/rewarded/permit answers 503 MAINTENANCE
 * while rewarded ads are enabled.
 */
const T_MINUS_15_SETTINGS: TMinus15Settings = {
  env: {
    REWARDED_ADS_PERMIT_ISSUANCE_PAUSED: '1',
  },
  services: [{ service: 'gogocash-api', apply_env: true, stopped: false }],
};

const TELEGRAM_POLLER: TelegramPollerRow = {
  file: 'app.module.ts',
  gate: 'isTelegramPollerEnabled',
  switch: 'TELEGRAM_POLLER_ENABLED',
  boot_line_key: 'telegram',
};

const R2_DELETE_REFERENCE =
  /\b(?:deleteObjectStrict|deletePublicUrl|StoredMediaService|R2ObjectStorageService)\b/;

// ---------------------------------------------------------------------------
// Source scanning. A small line-and-bracket parser, not a TypeScript AST:
// comments and string contents are masked first, so a commented-out
// decorator, a brace in a string or a regex literal cannot shift the scopes.

interface MaskedSource {
  /** Comments blanked; strings kept. Same length as the source. */
  readonly text: string;
  /** Comments, string, template and regex contents blanked. */
  readonly code: string;
}

const IDENT_CHAR = /[A-Za-z0-9_$]/;
const REGEX_AFTER_CHAR = new Set('(,=:[!&|?{};+-*%<>~^'.split(''));
const REGEX_AFTER_WORD = new Set([
  'return',
  'typeof',
  'case',
  'do',
  'else',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'instanceof',
  'yield',
  'await',
]);

function maskSource(src: string): MaskedSource {
  const text = src.split('');
  const code = src.split('');
  const blank = (target: string[], at: number) => {
    if (at < target.length && target[at] !== '\n') target[at] = ' ';
  };
  const blankBoth = (at: number) => {
    blank(text, at);
    blank(code, at);
  };
  // Brace depth at which each open `${` hands control back to its template.
  const templates: number[] = [];
  let depth = 0;
  let last = '';
  let word = '';
  let i = 0;

  const scanTemplate = () => {
    while (i < src.length) {
      const c = src[i];
      if (c === '\\') {
        blank(code, i);
        blank(code, i + 1);
        i += 2;
      } else if (c === '`') {
        i += 1;
        last = '`';
        word = '';
        return;
      } else if (c === '$' && src[i + 1] === '{') {
        blank(code, i);
        blank(code, i + 1);
        templates.push(depth);
        depth += 1;
        i += 2;
        last = '{';
        word = '';
        return;
      } else {
        blank(code, i);
        i += 1;
      }
    }
  };

  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];
    if (c === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') blankBoth(i++);
      continue;
    }
    if (c === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end === -1 ? src.length : end + 2;
      while (i < stop) blankBoth(i++);
      continue;
    }
    if (c === "'" || c === '"') {
      i += 1;
      while (i < src.length && src[i] !== c && src[i] !== '\n') {
        if (src[i] === '\\') blank(code, i++);
        blank(code, i++);
      }
      i += 1;
      last = c;
      word = '';
      continue;
    }
    if (c === '`') {
      i += 1;
      scanTemplate();
      continue;
    }
    if (c === '/') {
      const regexStart = IDENT_CHAR.test(last)
        ? REGEX_AFTER_WORD.has(word)
        : last === '' || REGEX_AFTER_CHAR.has(last);
      if (regexStart) {
        let inClass = false;
        blank(code, i++);
        while (i < src.length && src[i] !== '\n') {
          const r = src[i];
          if (r === '\\') {
            blank(code, i++);
          } else if (r === '[') {
            inClass = true;
          } else if (r === ']') {
            inClass = false;
          } else if (r === '/' && !inClass) {
            blank(code, i++);
            break;
          }
          blank(code, i++);
        }
        while (i < src.length && /[a-z]/.test(src[i])) i += 1;
        last = 'x';
        word = '';
        continue;
      }
    }
    if (c === '{') {
      depth += 1;
    } else if (c === '}') {
      if (
        templates.length > 0 &&
        templates[templates.length - 1] === depth - 1
      ) {
        templates.pop();
        depth -= 1;
        blank(code, i);
        i += 1;
        scanTemplate();
        continue;
      }
      depth -= 1;
    }
    if (IDENT_CHAR.test(c)) {
      word = IDENT_CHAR.test(src[i - 1] ?? '') ? word + c : c;
      last = c;
    } else if (!/\s/.test(c)) {
      last = c;
      word = '';
    }
    i += 1;
  }
  return { text: text.join(''), code: code.join('') };
}

type ScopeKind = 'class' | 'method' | 'function' | 'block' | 'type';

type BraceContext = 'member' | 'statement' | 'expression';

interface Scope {
  readonly kind: ScopeKind;
  readonly name: string;
  /** Where the `{` sits: a class body, a statement list or inside brackets. */
  readonly context: BraceContext;
  readonly open: number;
  close: number;
  readonly parent: number;
}

const MEMBER_MODIFIERS =
  '(?:(?:public|private|protected|static|async|override|readonly|abstract|declare|accessor)\\s+)*';
const MEMBER_METHOD = new RegExp(
  `^\\s*${MEMBER_MODIFIERS}(?:(?:get|set)\\s+)?\\*?\\s*([A-Za-z_$][\\w$]*)\\s*\\??\\s*(?:<[\\s\\S]*>)?\\s*\\(`,
);
const MEMBER_ARROW = new RegExp(
  `^\\s*${MEMBER_MODIFIERS}([A-Za-z_$][\\w$]*)\\s*(?::[^=]*)?=[\\s\\S]*=>\\s*$`,
);
const CLASS_HEADER = /\bclass\s+([A-Za-z_$][\w$]*)/g;
const FUNCTION_HEADER = /\bfunction\b\s*\*?\s*([A-Za-z_$][\w$]*)/g;
const CONST_ARROW_HEADER =
  /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)[\s\S]*=>\s*$/;

/** Drops `@Name`, `@a.b` and `@Name(...)` decorators from a member header. */
function stripDecorators(header: string): string {
  let out = '';
  let i = 0;
  while (i < header.length) {
    if (header[i] !== '@') {
      out += header[i++];
      continue;
    }
    i += 1;
    while (i < header.length && /[\w$.]/.test(header[i])) i += 1;
    let j = i;
    while (j < header.length && /\s/.test(header[j])) j += 1;
    if (header[j] === '(') {
      let parens = 0;
      for (; j < header.length; j += 1) {
        if (header[j] === '(') parens += 1;
        else if (header[j] === ')' && --parens === 0) break;
      }
      i = j + 1;
    }
  }
  return out;
}

/**
 * A `{` in a class body that opens an object type, such as the one in
 * `run(): Promise<{ a: number }> {`, rather than the member's body.
 */
function opensMemberTypeLiteral(header: string): boolean {
  const trimmed = header.trimEnd();
  if (/[:|&<,]$/.test(trimmed)) return true;
  const opens = (trimmed.match(/</g) ?? []).length;
  const closes = (trimmed.replace(/=>/g, '').match(/>/g) ?? []).length;
  return opens > closes;
}

/**
 * The same outside a class, where `<` is usually a comparison, so only a
 * return type (`): {`) or a `<`, `|` or `&` right before the brace counts.
 */
function opensStatementTypeLiteral(header: string): boolean {
  return /(?:\)\s*:|[<|&])$/.test(header.trimEnd());
}

/** The last match, so text left in a header by an earlier type literal loses. */
function lastName(pattern: RegExp, header: string): string | undefined {
  let name: string | undefined;
  for (const match of header.matchAll(pattern)) name = match[1];
  return name;
}

function classifyBrace(
  header: string,
  context: BraceContext,
): { kind: ScopeKind; name: string } {
  if (context === 'member') {
    const member = stripDecorators(header);
    if (opensMemberTypeLiteral(member)) return { kind: 'type', name: '' };
    const name =
      MEMBER_METHOD.exec(member)?.[1] ?? MEMBER_ARROW.exec(member)?.[1];
    return name ? { kind: 'method', name } : { kind: 'block', name: '' };
  }
  if (context === 'statement' && opensStatementTypeLiteral(header)) {
    return { kind: 'type', name: '' };
  }
  const klass = lastName(CLASS_HEADER, header);
  if (klass) return { kind: 'class', name: klass };
  const fn =
    lastName(FUNCTION_HEADER, header) ?? CONST_ARROW_HEADER.exec(header)?.[1];
  return fn ? { kind: 'function', name: fn } : { kind: 'block', name: '' };
}

interface Frame {
  readonly ch: '{' | '(' | '[' | 'root';
  readonly scope: number;
  headerStart: number;
}

/** Brace scopes of a masked file, in source order. */
function buildScopes(code: string): Scope[] {
  const scopes: Scope[] = [];
  const stack: Frame[] = [{ ch: 'root', scope: -1, headerStart: 0 }];
  for (let i = 0; i < code.length; i += 1) {
    const c = code[i];
    const top = stack[stack.length - 1];
    if (c === '(' || c === '[') {
      stack.push({ ch: c, scope: top.scope, headerStart: i + 1 });
    } else if (c === ')' || c === ']') {
      if (top.ch === '(' || top.ch === '[') stack.pop();
    } else if (c === '{') {
      const context: BraceContext =
        top.ch === '{' && scopes[top.scope].kind === 'class'
          ? 'member'
          : top.ch === '{' || top.ch === 'root'
            ? 'statement'
            : 'expression';
      const { kind, name } = classifyBrace(
        code.slice(top.headerStart, i),
        context,
      );
      scopes.push({
        kind,
        name,
        context,
        open: i,
        close: code.length,
        parent: top.scope,
      });
      stack.push({ ch: '{', scope: scopes.length - 1, headerStart: i + 1 });
    } else if (c === '}') {
      while (stack.length > 1 && stack[stack.length - 1].ch !== '{') {
        stack.pop();
      }
      if (stack.length === 1) continue;
      const closed = stack.pop()!;
      scopes[closed.scope].close = i;
      if (scopes[closed.scope].kind !== 'type') {
        stack[stack.length - 1].headerStart = i + 1;
      }
    } else if (c === ';' && (top.ch === '{' || top.ch === 'root')) {
      top.headerStart = i + 1;
    }
  }
  return scopes;
}

interface ParsedFile {
  readonly rel: string;
  readonly masked: MaskedSource;
  readonly scopes: readonly Scope[];
}

function parseFile(source: FreezeSource): ParsedFile {
  const masked = maskSource(source.src);
  return { rel: source.rel, masked, scopes: buildScopes(masked.code) };
}

/** `Class.method` (or the outermost named function) holding an offset. */
function scopeNameAt(file: ParsedFile, offset: number): string {
  const chain: Scope[] = [];
  for (const scope of file.scopes) {
    if (scope.open < offset && offset < scope.close) chain.push(scope);
  }
  const klass = chain.find((scope) => scope.kind === 'class');
  if (klass) {
    const method = chain.find(
      (scope) => scope.kind === 'method' && file.scopes[scope.parent] === klass,
    );
    return `${klass.name}.${method?.name ?? '<class>'}`;
  }
  const fn = chain.find((scope) => scope.kind === 'function');
  return fn?.name ?? '<module>';
}

/**
 * The class method a decorator ending at `end` belongs to: the next member
 * body in the same class, provided no other member body comes first. Braces
 * inside decorator arguments and return-type literals are skipped.
 */
function decoratedMethod(file: ParsedFile, end: number): Scope | undefined {
  const holder = file.scopes
    .filter(
      (scope) =>
        scope.kind === 'class' && scope.open < end && end < scope.close,
    )
    .pop();
  if (holder === undefined) return undefined;
  const next = file.scopes.find(
    (scope) =>
      scope.open > end &&
      scope.context === 'member' &&
      scope.kind !== 'type' &&
      file.scopes[scope.parent] === holder,
  );
  return next?.kind === 'method' ? next : undefined;
}

/** Index after the `)` that closes the `(` at `open`, in masked code. */
function closeParen(code: string, open: number): number {
  let parens = 0;
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === '(') parens += 1;
    else if (code[i] === ')' && --parens === 0) return i + 1;
  }
  return code.length;
}

/**
 * The opening legacy gate: the per-job `isLegacyCronJobEnabled('<id>')` every
 * handler uses since migration P1 step 4, or the bare `isLegacyCronEnabled()`
 * it replaced. Both stop on CRON_ENABLED=false, so both are `legacy` rows.
 * Matched against masked code, where the id's characters are blanked; the
 * legacy-cron-gate sweep pins the ids themselves.
 */
const LEGACY_OPENING_GATE =
  /^\s*if\s*\(\s*!\s*(?:isLegacyCronEnabled\s*\(\s*\)|isLegacyCronJobEnabled\s*\(\s*'[^'\n]*'\s*\))\s*\)\s*return\s*;/;
const OPENING_ENV_GATE = /^\s*if\s*\(([^;{]*)\)\s*\{?\s*return\b/;
const SAME_CLASS_CALL = /\bthis\.([A-Za-z_$][\w$]*)\s*\(/g;
/** How far the gate search follows same-class calls from the scheduled method. */
const GATE_CALL_DEPTH = 2;

function methodBody(file: ParsedFile, method: Scope): string {
  return file.masked.code.slice(method.open + 1, method.close);
}

/** The method's code plus the same-class methods it calls, to a fixed depth. */
function reachableCode(file: ParsedFile, method: Scope): string {
  const seen = new Set<Scope>([method]);
  let frontier = [method];
  for (let depth = 0; depth < GATE_CALL_DEPTH; depth += 1) {
    const nextFrontier: Scope[] = [];
    for (const scope of frontier) {
      for (const match of methodBody(file, scope).matchAll(SAME_CLASS_CALL)) {
        for (const callee of file.scopes) {
          if (
            callee.kind === 'method' &&
            callee.parent === method.parent &&
            callee.name === match[1] &&
            !seen.has(callee)
          ) {
            seen.add(callee);
            nextFrontier.push(callee);
          }
        }
      }
    }
    frontier = nextFrontier;
  }
  return [...seen].map((scope) => methodBody(file, scope)).join('\n');
}

function deriveGate(
  file: ParsedFile,
  method: Scope,
  key: string,
  curation: FreezeCuration,
): SchedulerGate {
  const body = methodBody(file, method);
  if (LEGACY_OPENING_GATE.test(body)) return 'legacy';
  const reach = reachableCode(file, method);
  if (/\bSCHEDULER_WATCHDOG_ENABLED\b/.test(reach)) return 'watchdog';
  if (/\bprovisionalScoreMode\s*\(/.test(reach)) return 'provisional';
  if (
    /\.transactions\.enabled\b/.test(reach) &&
    /\bQuestTaskTransactionService\b/.test(file.masked.code)
  ) {
    return 'quest_v2';
  }
  if (/\bbrakes\.enabled\b|\bisSolanaWithdrawEnabled\s*\(/.test(reach)) {
    return 'other:SOLANA_WITHDRAW_ENABLED';
  }
  const env = /process\.env\.([A-Z][A-Z0-9_]*)/.exec(
    OPENING_ENV_GATE.exec(body)?.[1] ?? '',
  )?.[1];
  if (env) return `other:${env}`;
  return curation.perReplicaCacheSites.has(key)
    ? 'per_replica_cache'
    : 'ungated';
}

const GATE_OWNERS: Readonly<Record<string, string>> = {
  legacy: 'legacy_crons',
  quest_v2: 'quest_v2',
  provisional: 'quest_provisional',
  watchdog: 'watchdog',
  per_replica_cache: 'every_replica',
  ungated: 'none',
};

function ownerOf(gate: SchedulerGate): string {
  return gate.startsWith('other:')
    ? `env:${gate.slice('other:'.length)}`
    : GATE_OWNERS[gate];
}

/** Gives a key a `#2`, `#3` suffix when a scope holds more than one site. */
function uniqueKey(seen: Map<string, number>, key: string): string {
  const count = (seen.get(key) ?? 0) + 1;
  seen.set(key, count);
  return count === 1 ? key : `${key}#${count}`;
}

interface SiteFact {
  readonly key: string;
  readonly file: string;
  readonly kind: SchedulerKind;
  readonly schedule: string;
  readonly gate: SchedulerGate;
}

interface TimerFact {
  readonly key: string;
  readonly file: string;
  readonly gate: SchedulerGate;
}

interface HookFact {
  readonly key: string;
  readonly file: string;
  readonly hook: LifecycleHook;
  /** The hook or a same-class method it calls makes a data-write call. */
  readonly writes: boolean;
}

/** Everything the manifest derives from code alone. */
interface SourceFacts {
  readonly sites: readonly SiteFact[];
  readonly timers: readonly TimerFact[];
  readonly gateCalls: readonly string[];
  readonly hooks: readonly HookFact[];
  readonly r2Files: ReadonlySet<string>;
  readonly telegramGate: boolean;
}

const SCHEDULE_DECORATOR = /^[ \t]*@(Cron|Interval|Timeout)\s*\(/gm;
const SET_INTERVAL = /\bsetInterval\s*\(/g;
const LEGACY_GATE_CALL = /\bisLegacyCronEnabled\s*\(/g;
const LIFECYCLE_HOOKS: ReadonlySet<string> = new Set([
  'onModuleInit',
  'onApplicationBootstrap',
]);
/**
 * Driver and Mongoose calls that write documents. Index and collection DDL
 * (`createIndex`, `dropIndex`) is not here: that is `index-ddl`. A heuristic
 * over the hook and the same-class methods it calls, so a write delegated to
 * another service still needs a reviewer.
 */
const DATA_WRITE_CALL =
  /\.(?:insertOne|insertMany|updateOne|updateMany|replaceOne|deleteOne|deleteMany|bulkWrite|findOneAndUpdate|findOneAndReplace|findOneAndDelete|findByIdAndUpdate|findByIdAndDelete|create|save)\s*\(/;

function scanSources(
  sources: readonly FreezeSource[],
  curation: FreezeCuration,
): SourceFacts {
  const sites: SiteFact[] = [];
  const timers: TimerFact[] = [];
  const gateCalls: string[] = [];
  const hooks: HookFact[] = [];
  const r2Files = new Set<string>();
  let telegramGate = false;
  const siteKeys = new Map<string, number>();
  const timerKeys = new Map<string, number>();
  const gateKeys = new Map<string, number>();

  for (const source of [...sources].sort((a, b) =>
    a.rel.localeCompare(b.rel),
  )) {
    const file = parseFile(source);
    const { code, text } = file.masked;
    if (R2_DELETE_REFERENCE.test(code)) r2Files.add(file.rel);
    if (file.rel === TELEGRAM_POLLER.file) {
      telegramGate = /\bisTelegramPollerEnabled\s*\(/.test(code);
    }

    const siteGates = new Map<Scope, SchedulerGate>();
    const openingGates: Array<readonly [number, number]> = [];
    for (const match of code.matchAll(SCHEDULE_DECORATOR)) {
      const paren = match.index + match[0].length - 1;
      const end = closeParen(code, paren);
      const method = decoratedMethod(file, end);
      if (method === undefined) {
        // Listed under a key no row can hold, so the sweep fails loudly.
        sites.push({
          key: uniqueKey(siteKeys, `${file.rel}#<unresolved>`),
          file: file.rel,
          kind: match[1].toLowerCase() as SchedulerKind,
          schedule: '',
          gate: 'ungated',
        });
        continue;
      }
      const klass = file.scopes[method.parent];
      const key = uniqueKey(
        siteKeys,
        `${file.rel}#${klass.name}.${method.name}`,
      );
      const gate = deriveGate(file, method, key, curation);
      siteGates.set(method, gate);
      const opening = LEGACY_OPENING_GATE.exec(methodBody(file, method));
      if (opening) {
        openingGates.push([
          method.open + 1,
          method.open + 1 + opening[0].length,
        ]);
      }
      sites.push({
        key,
        file: file.rel,
        kind: match[1].toLowerCase() as SchedulerKind,
        schedule: text
          .slice(paren + 1, end - 1)
          .replace(/\s+/g, ' ')
          .trim()
          .replace(/,$/, ''),
        gate,
      });
    }

    for (const match of code.matchAll(SET_INTERVAL)) {
      const name = scopeNameAt(file, match.index);
      const key = uniqueKey(timerKeys, `${file.rel}#${name}@setInterval`);
      const holder = file.scopes.find(
        (scope) =>
          scope.kind === 'method' &&
          scope.open < match.index &&
          match.index < scope.close &&
          file.scopes[scope.parent]?.kind === 'class',
      );
      const gate = holder
        ? (siteGates.get(holder) ?? deriveGate(file, holder, key, curation))
        : 'ungated';
      timers.push({ key, file: file.rel, gate });
    }

    for (const match of code.matchAll(LEGACY_GATE_CALL)) {
      const before = code.slice(Math.max(0, match.index - 40), match.index);
      if (/\bfunction\s+$/.test(before)) continue;
      if (
        openingGates.some(
          ([start, end]) => start <= match.index && match.index < end,
        )
      ) {
        continue;
      }
      gateCalls.push(
        uniqueKey(gateKeys, `${file.rel}#${scopeNameAt(file, match.index)}`),
      );
    }

    for (const scope of file.scopes) {
      if (
        scope.kind === 'method' &&
        LIFECYCLE_HOOKS.has(scope.name) &&
        file.scopes[scope.parent]?.kind === 'class'
      ) {
        hooks.push({
          key: `${file.rel}#${file.scopes[scope.parent].name}.${scope.name}`,
          file: file.rel,
          hook: scope.name as LifecycleHook,
          writes: DATA_WRITE_CALL.test(reachableCode(file, scope)),
        });
      }
    }
  }
  return { sites, timers, gateCalls, hooks, r2Files, telegramGate };
}

const byKey = <T extends { readonly key: string }>(a: T, b: T) =>
  a.key.localeCompare(b.key);

/** The manifest's source-derived sections, built from in-memory sources. */
export function buildFreezeSourceSections(
  sources: readonly FreezeSource[],
  curation: FreezeCuration = DEFAULT_FREEZE_CURATION,
): FreezeSourceSections {
  const facts = scanSources(sources, curation);
  const effects = (key: string) =>
    [...(curation.sideEffects[key] ?? [])].sort(
      (a, b) => SIDE_EFFECT_ORDER.indexOf(a) - SIDE_EFFECT_ORDER.indexOf(b),
    );
  const scheduler_sites = facts.sites
    .map((site): SchedulerSiteRow => ({
      key: site.key,
      kind: site.kind,
      schedule: site.schedule,
      gate: site.gate,
      owner: ownerOf(site.gate),
      side_effects: effects(site.key),
    }))
    .sort(byKey);
  const timers = facts.timers
    .map((timer): TimerRow => ({
      key: timer.key,
      gate: timer.gate,
      owner: ownerOf(timer.gate),
      side_effects: effects(timer.key),
    }))
    .sort(byKey);
  const lifecycle_hooks = facts.hooks
    .map((hook): LifecycleHookRow => ({
      key: hook.key,
      hook: hook.hook,
      classification: curation.lifecycleClasses[hook.key] ?? 'unclassified',
      side_effects: effects(hook.key),
    }))
    .sort(byKey);
  const rows = [...scheduler_sites, ...timers, ...lifecycle_hooks].sort(byKey);
  return {
    schema: FREEZE_MANIFEST_SCHEMA,
    scheduler_sites,
    timers,
    legacy_gate_calls: [...facts.gateCalls].sort().map((key) => ({ key })),
    lifecycle_hooks,
    r2_delete_jobs: rows
      .filter((row) => row.side_effects.includes('r2_delete'))
      .map((row) => row.key),
    side_effect_jobs: rows
      .filter((row) =>
        row.side_effects.some(
          (effect) => effect !== 'none' && effect !== 'r2_delete',
        ),
      )
      .map((row) => ({ key: row.key, side_effects: row.side_effects })),
    r2_reference_reviews: Object.keys(curation.r2ReferenceReviews)
      .sort()
      .map((file) => ({ file, reason: curation.r2ReferenceReviews[file] })),
    telegram_poller: facts.telegramGate ? TELEGRAM_POLLER : null,
    t_minus_15_settings: T_MINUS_15_SETTINGS,
    t0_settings: T0_SETTINGS,
  };
}

/** GET routes the maintenance guard does not simply allow. */
export function buildGetWriters(inventory: ApiRouteInventory): GetWriterRow[] {
  return inventory.routes
    .filter((route) => route.method === 'GET' && route.maintenance !== 'allow')
    .map((route) => ({
      key: `${route.method} ${route.path}`,
      method: route.method,
      path: route.path,
      handler: `${route.controller}#${route.handler}`,
      maintenance: route.maintenance,
    }))
    .sort(byKey);
}

export function buildFreezeManifest(input: {
  readonly sources: readonly FreezeSource[];
  readonly inventory: ApiRouteInventory;
  readonly curation?: FreezeCuration;
}): FreezeManifest {
  const sections = buildFreezeSourceSections(input.sources, input.curation);
  const { schema, scheduler_sites, timers, legacy_gate_calls } = sections;
  return {
    schema,
    scheduler_sites,
    timers,
    legacy_gate_calls,
    lifecycle_hooks: sections.lifecycle_hooks,
    get_writers: buildGetWriters(input.inventory),
    r2_delete_jobs: sections.r2_delete_jobs,
    side_effect_jobs: sections.side_effect_jobs,
    r2_reference_reviews: sections.r2_reference_reviews,
    telegram_poller: sections.telegram_poller,
    t_minus_15_settings: sections.t_minus_15_settings,
    t0_settings: sections.t0_settings,
  };
}

const SIDE_EFFECTS_KNOWN: ReadonlySet<string> = new Set(SIDE_EFFECT_ORDER);
const LIFECYCLE_CLASSES_KNOWN: ReadonlySet<string> = new Set<LifecycleClass>([
  'data-write',
  'index-ddl',
  'cache-only',
  'none',
]);

function isClassified(effects: readonly string[] | undefined): boolean {
  if (!effects || effects.length === 0) return false;
  if (effects.includes('none') && effects.length > 1) return false;
  return effects.every((effect) => SIDE_EFFECTS_KNOWN.has(effect));
}

/**
 * Findings as `CODE key`, sorted; empty when the committed manifest matches
 * the code. Pass `inventory: null` to check the source half only.
 */
export function sweepFreezeManifest(
  sources: readonly FreezeSource[],
  inventory: ApiRouteInventory | null,
  committed: FreezeManifest,
  curation: FreezeCuration = DEFAULT_FREEZE_CURATION,
): string[] {
  const findings = new Set<string>();
  const facts = scanSources(sources, curation);
  const listed = <T extends { readonly key: string }>(rows: readonly T[]) =>
    new Map((rows ?? []).map((row) => [row.key, row]));

  const siteRows = listed(committed.scheduler_sites);
  for (const site of facts.sites) {
    const row = siteRows.get(site.key);
    if (site.gate === 'ungated') {
      findings.add(`UNGATED_SCHEDULER_SITE ${site.key}`);
    }
    if (row === undefined) {
      findings.add(`UNLISTED_SCHEDULER_SITE ${site.key}`);
    } else {
      if (row.gate !== site.gate) findings.add(`GATE_DRIFT ${site.key}`);
      if (row.kind !== site.kind || row.schedule !== site.schedule) {
        findings.add(`SCHEDULE_DRIFT ${site.key}`);
      }
    }
  }
  const siteKeys = new Set(facts.sites.map((site) => site.key));
  for (const key of siteRows.keys()) {
    if (!siteKeys.has(key)) findings.add(`STALE_SCHEDULER_SITE ${key}`);
  }

  const timerRows = listed(committed.timers);
  for (const timer of facts.timers) {
    const row = timerRows.get(timer.key);
    if (row === undefined) findings.add(`UNLISTED_TIMER ${timer.key}`);
    else if (row.gate !== timer.gate) findings.add(`GATE_DRIFT ${timer.key}`);
  }
  const timerKeys = new Set(facts.timers.map((timer) => timer.key));
  for (const key of timerRows.keys()) {
    if (!timerKeys.has(key)) findings.add(`STALE_TIMER ${key}`);
  }

  const gateRows = listed(committed.legacy_gate_calls);
  for (const key of facts.gateCalls) {
    if (!gateRows.has(key)) findings.add(`UNLISTED_GATE_CALL ${key}`);
  }
  const gateKeys = new Set(facts.gateCalls);
  for (const key of gateRows.keys()) {
    if (!gateKeys.has(key)) findings.add(`STALE_GATE_CALL ${key}`);
  }

  const hookRows = listed(committed.lifecycle_hooks);
  for (const hook of facts.hooks) {
    const row = hookRows.get(hook.key);
    if (row === undefined) {
      findings.add(`UNLISTED_LIFECYCLE_HOOK ${hook.key}`);
    } else if (!LIFECYCLE_CLASSES_KNOWN.has(row.classification)) {
      findings.add(`UNCLASSIFIED_LIFECYCLE_HOOK ${hook.key}`);
    } else if (hook.writes && row.classification !== 'data-write') {
      // The strongest class wins: a hook that writes documents is a boot
      // writer the freeze must account for, whatever else it does.
      findings.add(`LIFECYCLE_WRITE_UNDERCLASSIFIED ${hook.key}`);
    }
  }
  const hookKeys = new Set(facts.hooks.map((hook) => hook.key));
  for (const key of hookRows.keys()) {
    if (!hookKeys.has(key)) findings.add(`STALE_LIFECYCLE_HOOK ${key}`);
  }

  const rows = [
    ...(committed.scheduler_sites ?? []),
    ...(committed.timers ?? []),
    ...(committed.lifecycle_hooks ?? []),
  ];
  for (const row of rows) {
    if (!isClassified(row.side_effects)) {
      findings.add(`UNCLASSIFIED_SIDE_EFFECTS ${row.key}`);
    }
  }

  // A scheduler or boot-hook file that can reach an R2 delete must say
  // which of its rows deletes, or record why none of them does.
  const fileOf = (key: string) => key.slice(0, key.indexOf('#'));
  const rowFiles = new Set([
    ...facts.sites.map((site) => site.file),
    ...facts.hooks.map((hook) => hook.file),
  ]);
  const deletingFiles = new Set(
    rows
      .filter((row) => row.side_effects?.includes('r2_delete'))
      .map((row) => fileOf(row.key)),
  );
  const reviewed = new Map(
    (committed.r2_reference_reviews ?? []).map((review) => [
      review.file,
      review,
    ]),
  );
  for (const file of rowFiles) {
    if (
      facts.r2Files.has(file) &&
      !deletingFiles.has(file) &&
      !reviewed.has(file)
    ) {
      findings.add(`R2_DELETE_UNCLASSIFIED ${file}`);
    }
  }
  for (const file of reviewed.keys()) {
    if (!facts.r2Files.has(file) || !rowFiles.has(file)) {
      findings.add(`STALE_R2_REVIEW ${file}`);
    }
  }

  if (!facts.telegramGate || committed.telegram_poller === null) {
    findings.add(`TELEGRAM_POLLER_GATE_MISSING ${TELEGRAM_POLLER.file}`);
  }

  if (inventory !== null) {
    for (const finding of sweepFreezeRoutes(inventory, committed)) {
      findings.add(finding);
    }
  }
  return [...findings].sort();
}

/** The route half of the sweep: GET writers against a booted inventory. */
export function sweepFreezeRoutes(
  inventory: ApiRouteInventory,
  committed: Pick<FreezeManifest, 'get_writers'>,
): string[] {
  const findings: string[] = [];
  const rows = new Map(
    (committed.get_writers ?? []).map((row) => [row.key, row]),
  );
  const writers = buildGetWriters(inventory);
  for (const writer of writers) {
    const row = rows.get(writer.key);
    if (row === undefined) {
      findings.push(`UNLISTED_GET_WRITER ${writer.key}`);
    } else if (
      row.handler !== writer.handler ||
      row.maintenance !== writer.maintenance
    ) {
      findings.push(`GET_WRITER_DRIFT ${writer.key}`);
    }
  }
  const keys = new Set(writers.map((writer) => writer.key));
  for (const key of rows.keys()) {
    if (!keys.has(key)) findings.push(`STALE_GET_WRITER ${key}`);
  }
  return findings.sort();
}
