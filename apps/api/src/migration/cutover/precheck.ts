import { type HmacIdInput, type HmacKey, hmacId } from '../hmac-id';
import type {
  ReadOnlyCollection,
  ReadOnlyFilter,
  ReadOnlySource,
} from '../read-only-source';

/**
 * The T-15 cutover precheck (#3011, plan §9.4).
 *
 * Fifteen minutes before T-0 the runbook needs proof that nothing is in
 * flight that the stop at T+0 would cut in half: no withdrawal broadcast and
 * unconfirmed, no affiliate mint whose provider outcome is unknown, no outbox
 * holding undelivered side effects, no lease held on a row, and rewarded-ad
 * permit issuance already paused. Each check is a count through the
 * `ReadOnlySource` facade, which has no write method, plus a find projecting
 * `_id` only when the count is not zero.
 *
 * Every row check passes on a database that holds none of these collections,
 * so a run pointed at the wrong database would read as a Go. `store_present`
 * runs first and fails unless the store holds at least one withdrawal.
 *
 * A result is PASS (no offending row), FAIL (at least one) or SKIPPED (a fixed
 * reason code), with the count and up to the id cap of keyed HMAC ids (see
 * `hmac-id.ts`) of the offending rows, and nothing else: no raw id, no amount,
 * no member data.
 *
 * The facade prefers a secondary, so a row written within the replication lag
 * can be missed, and the state can change after the run: run it again if T-0
 * slips. Several filters have no supporting index (a lease expiry, a permit's
 * `createdAt`), so those reads scan the collection under `maxTimeMS`.
 */

export type CutoverPrecheckStatus = 'PASS' | 'FAIL' | 'SKIPPED';

/**
 * Why a check was skipped, or why it failed without offending rows. A closed
 * vocabulary: an adapter's own error message can carry anything, so it never
 * reaches a result.
 */
export type CutoverPrecheckReason =
  | 'STORE_EMPTY'
  | 'HOLD_NOT_BUILT'
  | 'HOLD_CANARY_NOT_200'
  | 'HOLD_CANARY_FAILED';

export const CUTOVER_PRECHECK_ID_CAP = 20;

/** The freeze manifest's key for a side-effect job (file#Class.method). */
type SideEffectJobKey = string;

type OutboxSpec = {
  /** The schema file under apps/api/src that declares the collection. */
  readonly schema: string;
  /** Statuses a row ends in. Any other status, or none, is not drained. */
  readonly settled: readonly string[];
  /** The freeze manifest side-effect jobs that drain it. */
  readonly drainedBy: readonly SideEffectJobKey[];
};

/**
 * The outboxes: collections whose rows are side effects queued for delivery
 * by a side-effect job in the freeze manifest
 * (docs/migration/freeze-manifest.json). Drained means no row outside the
 * settled statuses, so a pending, retryable or leased row, a row waiting out a
 * backoff, and a row with a missing or unknown status all count. A quarantined
 * row is settled: no consumer picks it up again, it waits for an operator, and
 * it moves with the data.
 *
 * Every other side-effect job is listed in `SIDE_EFFECT_JOBS_WITHOUT_OUTBOX`
 * with the reason, and the spec fails when the manifest lists a job that
 * neither names.
 */
export const CUTOVER_OUTBOXES = {
  analytics_outbox: {
    schema: 'analytics/schemas/analytics-outbox.schema.ts',
    settled: ['completed', 'quarantined'],
    drainedBy: [
      'analytics/analytics-outbox-consumer.service.ts#AnalyticsOutboxConsumerService.scheduledDrain',
    ],
  },
  campaign_outbox: {
    schema: 'notification-campaign/schemas/campaign-outbox.schema.ts',
    settled: ['completed', 'quarantined'],
    drainedBy: [
      'notification-campaign/campaign-outbox-consumer.service.ts#CampaignOutboxConsumerService.scheduledDrain',
    ],
  },
  push_outbox: {
    schema: 'notification/schemas/push-outbox.schema.ts',
    settled: ['completed', 'quarantined'],
    drainedBy: [
      'notification/push-outbox-consumer.service.ts#PushOutboxConsumerService.scheduledDrain',
    ],
  },
  quest_outbox: {
    schema: 'quest-task-engine/schemas/quest-outbox.schema.ts',
    settled: ['completed', 'quarantined'],
    drainedBy: [
      'quest-task-engine/quest-outbox-consumer.service.ts#QuestOutboxConsumerService.scheduledDrain',
    ],
  },
} as const satisfies Record<string, OutboxSpec>;

export type CutoverOutbox = keyof typeof CUTOVER_OUTBOXES;

/**
 * One literal `.collection()` call per collection, so the #3044 raw-site
 * scanner records each read in that collection's code contract.
 */
const OUTBOX_SOURCES: Readonly<
  Record<CutoverOutbox, (source: ReadOnlySource) => ReadOnlyCollection>
> = {
  analytics_outbox: (source) => source.collection('analytics_outbox'),
  campaign_outbox: (source) => source.collection('campaign_outbox'),
  push_outbox: (source) => source.collection('push_outbox'),
  quest_outbox: (source) => source.collection('quest_outbox'),
};

const NO_QUEUE =
  'A scheduled or boot-time job that recomputes its work from the data on each run; it keeps no queue of pending side effects.';

/**
 * The freeze manifest's other side-effect jobs, each with the reason it has no
 * outbox to drain. A durable queue that is not an outbox still has its lease
 * or running claim checked under `CUTOVER_LEASES`.
 */
export const SIDE_EFFECT_JOBS_WITHOUT_OUTBOX: Readonly<
  Record<SideEffectJobKey, string>
> = {
  'affiliate/multi-link-rate-refresh.cron.ts#MultiLinkRateRefreshCron.run':
    NO_QUEUE,
  'analytics/person-profile-sync.service.ts#PersonProfileSyncService.nightlyPersonProfileSync':
    NO_QUEUE,
  'analytics/posthog-person-deletion.service.ts#PosthogPersonDeletionService.scheduledProcessDue':
    'Drains posthog_person_deletions, an erasure work-ahead ledger rather than an outbox: by design a row stays pending for hours while PostHog confirms the deletion, and it moves with the data. Its lease is checked.',
  'channel-usage/channel-usage-snapshot.cron.ts#ChannelUsageSnapshotCron.run':
    NO_QUEUE,
  'customer-billing/gogopass-reconciliation.service.ts#GoGoPassReconciliationService.reconcileOnSchedule':
    NO_QUEUE,
  'customer-billing/revenuecat-entitlement-refresh.service.ts#RevenueCatEntitlementRefreshService.refreshOnSchedule':
    NO_QUEUE,
  'involve-xtra/commissions-xtra.scheduler.ts#CommissionsXtraScheduler.dailyCampaigns':
    NO_QUEUE,
  'involve-xtra/commissions-xtra.scheduler.ts#CommissionsXtraScheduler.nightlyShopeeXtra':
    NO_QUEUE,
  'involve/involve-token-prewarm.cron.ts#InvolveTokenPrewarmCron.run': NO_QUEUE,
  'involve/involve-tracking-liveness.cron.ts#InvolveTrackingLivenessCron.drainTrackingLivenessRuns':
    'Drains involve_tracking_liveness_runs, admin-requested catalog probes rather than an outbox: a queued run waits and runs after the cutover. A running run is checked as a held claim.',
  'involve/involve.service.ts#InvolveService.onModuleInit': NO_QUEUE,
  'notification/expo-receipt-reconciler.service.ts#ExpoReceiptReconcilerService.scheduledReconcile':
    'Drains expo_push_receipts, which records pushes already delivered: a row is not due until 15 minutes after its push, so the queue is never empty while pushes go out, and a late row only delays pruning a dead device. Its lease is checked.',
  'notification/gogopass-trial-reminder.service.ts#GoGoPassTrialReminderService.remindOnSchedule':
    NO_QUEUE,
  'offer/tasksService.ts#TasksService.handleCron': NO_QUEUE,
  'ops-alert/involve-notice-silence.cron.ts#InvolveNoticeSilenceCron.run':
    NO_QUEUE,
  'ops-alert/on-hold-conversion-digest.cron.ts#OnHoldConversionDigestCron.run':
    NO_QUEUE,
  'ops-alert/ops-daily-report.cron.ts#OpsDailyReportCron.run': NO_QUEUE,
  'ops-alert/overdue-confirmation.cron.ts#OverdueConfirmationCron.run':
    NO_QUEUE,
  'ops-alert/scheduler-healthy-digest.cron.ts#SchedulerHealthyDigestCron.run':
    NO_QUEUE,
  'ops-alert/scheduler-heartbeat-watchdog.cron.ts#SchedulerHeartbeatWatchdogCron.run':
    NO_QUEUE,
  'ops-alert/stuck-mint-reservation.cron.ts#StuckMintReservationCron.run':
    NO_QUEUE,
  'ops-alert/taps-vs-conversions-weekly.cron.ts#TapsVsConversionsWeeklyCron.run':
    NO_QUEUE,
  'ops-alert/untagged-orders-weekly.cron.ts#UntaggedOrdersWeeklyCron.run':
    NO_QUEUE,
  'ops-alert/withdraw-sla-reminder.cron.ts#WithdrawSlaReminderCron.run':
    NO_QUEUE,
  'point/tasksService.ts#TasksService.scheduledHandleCron': NO_QUEUE,
  'spend/spend-import.service.ts#SpendImportService.drainTick':
    'Drains spend_import_jobs, member-requested statement imports rather than an outbox: a queued job waits and runs after the cutover. A running job is checked as a held claim.',
  'user/user.service.ts#UserService.purgeDueAccountDeletionsCron': NO_QUEUE,
  'withdraw/solana/solana-rail-status.service.ts#SolanaRailStatusService.onApplicationBootstrap':
    NO_QUEUE,
  'withdraw/solana/solana-rail-status.service.ts#SolanaRailStatusService.onApplicationBootstrap@setInterval':
    NO_QUEUE,
  'withdraw/tasksService.ts#TasksService.handleCron': NO_QUEUE,
  'withdraw/tasksService.ts#TasksService.handleHistoricalReconciliation':
    NO_QUEUE,
};

type LeaseSpec = {
  /** The schema file under apps/api/src that declares the field. */
  readonly schema: string;
  readonly field: string;
  /**
   * `expiry`: held while the field is a time after now. An expired lease is
   * free, because the next claimant takes it over, with one exception: a
   * withdrawal's chain-record lease is never taken over once the row is
   * `processing`, so that state is counted by
   * `withdrawals_broadcast:chain_record` whatever its lease.
   *
   * `running`: held while the field reads `running`. The claim has no expiry
   * field, but its drain tick reclaims a row whose `started_at` is older than
   * the job's stale window (60 seconds for a spend import, 20 minutes for a
   * tracking-liveness run). A crashed run therefore reads as held until the
   * first tick after that window, which errs on the safe side.
   */
  readonly held: 'expiry' | 'running';
};

/**
 * Every lease taken on a row, keyed `<collection>.<field>` (`.running` for a
 * claim). Free means none is held. The spec sweeps every schema and fails on
 * a Date field named like a lease, a schema with a lease-holder field
 * (`…lease_id`, `…lease_token`, `…lease_owner`, `owner_token`) or a schema
 * with a `running` status, when it is neither here nor in `UNCHECKED_LEASES`.
 * A lease with none of those names would still go unnoticed.
 */
export const CUTOVER_LEASES = {
  'admin_invite_states.leaseExpiresAt': {
    schema: 'admin/schemas/admin-invite-state.schema.ts',
    field: 'leaseExpiresAt',
    held: 'expiry',
  },
  'analytics_outbox.lease_expires_at': {
    schema: 'analytics/schemas/analytics-outbox.schema.ts',
    field: 'lease_expires_at',
    held: 'expiry',
  },
  'campaign_outbox.lease_expires_at': {
    schema: 'notification-campaign/schemas/campaign-outbox.schema.ts',
    field: 'lease_expires_at',
    held: 'expiry',
  },
  'expo_push_receipts.lease_expires_at': {
    schema: 'notification/schemas/expo-push-receipt.schema.ts',
    field: 'lease_expires_at',
    held: 'expiry',
  },
  'involve_tracking_liveness_runs.running': {
    schema: 'involve/schemas/involve-tracking-liveness-run.schema.ts',
    field: 'status',
    held: 'running',
  },
  'notification_campaigns.schedule_lease_expires_at': {
    schema: 'notification-campaign/schemas/notification-campaign.schema.ts',
    field: 'schedule_lease_expires_at',
    held: 'expiry',
  },
  'policy_integrity_states.migration_lease_expires_at': {
    schema: 'policy/schemas/policy-integrity-state.schema.ts',
    field: 'migration_lease_expires_at',
    held: 'expiry',
  },
  'policy_lifecycle_commands.lease_expires_at': {
    schema: 'policy/schemas/policy-lifecycle-command.schema.ts',
    field: 'lease_expires_at',
    held: 'expiry',
  },
  'policy_media_asset_registry.delete_lease_expires_at': {
    schema: 'policy/schemas/policy-media-asset-registry.schema.ts',
    field: 'delete_lease_expires_at',
    held: 'expiry',
  },
  'policy_media_cleanup.lease_expires_at': {
    schema: 'policy/schemas/policy-media-cleanup.schema.ts',
    field: 'lease_expires_at',
    held: 'expiry',
  },
  'policy_media_write_commands.lease_expires_at': {
    schema: 'policy/schemas/policy-media-write-command.schema.ts',
    field: 'lease_expires_at',
    held: 'expiry',
  },
  'posthog_person_deletions.lease_expires_at': {
    schema: 'analytics/schemas/posthog-person-deletion.schema.ts',
    field: 'lease_expires_at',
    held: 'expiry',
  },
  'push_outbox.lease_expires_at': {
    schema: 'notification/schemas/push-outbox.schema.ts',
    field: 'lease_expires_at',
    held: 'expiry',
  },
  'quest_media_cleanup.lease_expires_at': {
    schema: 'point/schemas/quest-media-cleanup.schema.ts',
    field: 'lease_expires_at',
    held: 'expiry',
  },
  'quest_media_write_commands.lease_expires_at': {
    schema: 'point/schemas/quest-media-write-command.schema.ts',
    field: 'lease_expires_at',
    held: 'expiry',
  },
  'quest_outbox.lease_expires_at': {
    schema: 'quest-task-engine/schemas/quest-outbox.schema.ts',
    field: 'lease_expires_at',
    held: 'expiry',
  },
  'quest_provisional_score_jobs.lease_expires_at': {
    schema:
      'quest-provisional-score/schemas/quest-provisional-score-job.schema.ts',
    field: 'lease_expires_at',
    held: 'expiry',
  },
  // The gap-scan and reconciliation leases: each row is a lease, released by
  // setting `expires_at` to the release time.
  'quest_provisional_score_leases.expires_at': {
    schema:
      'quest-provisional-score/schemas/quest-provisional-score-lease.schema.ts',
    field: 'expires_at',
    held: 'expiry',
  },
  'spend_import_jobs.running': {
    schema: 'spend/schemas/spend-import-job.schema.ts',
    field: 'status',
    held: 'running',
  },
  'withdraws.chain_record_lease_until': {
    schema: 'withdraw/schemas/withdraw.schema.ts',
    field: 'chain_record_lease_until',
    held: 'expiry',
  },
  'withdraws.solana_lease_until': {
    schema: 'withdraw/schemas/withdraw.schema.ts',
    field: 'solana_lease_until',
    held: 'expiry',
  },
} as const satisfies Record<string, LeaseSpec>;

export type CutoverLease = keyof typeof CUTOVER_LEASES;

/** One literal `.collection()` call per collection, as for the outboxes. */
const LEASE_SOURCES: Readonly<
  Record<CutoverLease, (source: ReadOnlySource) => ReadOnlyCollection>
> = {
  'admin_invite_states.leaseExpiresAt': (source) =>
    source.collection('admin_invite_states'),
  'analytics_outbox.lease_expires_at': (source) =>
    source.collection('analytics_outbox'),
  'campaign_outbox.lease_expires_at': (source) =>
    source.collection('campaign_outbox'),
  'expo_push_receipts.lease_expires_at': (source) =>
    source.collection('expo_push_receipts'),
  'involve_tracking_liveness_runs.running': (source) =>
    source.collection('involve_tracking_liveness_runs'),
  'notification_campaigns.schedule_lease_expires_at': (source) =>
    source.collection('notification_campaigns'),
  'policy_integrity_states.migration_lease_expires_at': (source) =>
    source.collection('policy_integrity_states'),
  'policy_lifecycle_commands.lease_expires_at': (source) =>
    source.collection('policy_lifecycle_commands'),
  'policy_media_asset_registry.delete_lease_expires_at': (source) =>
    source.collection('policy_media_asset_registry'),
  'policy_media_cleanup.lease_expires_at': (source) =>
    source.collection('policy_media_cleanup'),
  'policy_media_write_commands.lease_expires_at': (source) =>
    source.collection('policy_media_write_commands'),
  'posthog_person_deletions.lease_expires_at': (source) =>
    source.collection('posthog_person_deletions'),
  'push_outbox.lease_expires_at': (source) => source.collection('push_outbox'),
  'quest_media_cleanup.lease_expires_at': (source) =>
    source.collection('quest_media_cleanup'),
  'quest_media_write_commands.lease_expires_at': (source) =>
    source.collection('quest_media_write_commands'),
  'quest_outbox.lease_expires_at': (source) =>
    source.collection('quest_outbox'),
  'quest_provisional_score_jobs.lease_expires_at': (source) =>
    source.collection('quest_provisional_score_jobs'),
  'quest_provisional_score_leases.expires_at': (source) =>
    source.collection('quest_provisional_score_leases'),
  'spend_import_jobs.running': (source) =>
    source.collection('spend_import_jobs'),
  'withdraws.chain_record_lease_until': (source) =>
    source.collection('withdraws'),
  'withdraws.solana_lease_until': (source) => source.collection('withdraws'),
};

/**
 * Lease-shaped fields the precheck deliberately does not check, keyed
 * `<schema file>#<field>` (`#status` for a running claim), each with the
 * reason.
 */
export const UNCHECKED_LEASES: Readonly<Record<string, string>> = {
  'involve/schemas/affiliate-mint-reservation.schema.ts#lease_expires_at':
    "A member's Shop Now tap holds it for the length of one mint request, so it is live in normal traffic until maintenance stops requests at T+0; the uncertain state it can leave behind is the reservations_provider_started check.",
  'customer-billing/schemas/revenuecat-webhook-inbox.schema.ts#processing_expires_at':
    'One RevenueCat webhook delivery holds it (with processing_lease_id) for the length of that request, so it is live in normal traffic until maintenance stops requests at T+0. A delivery the stop cuts off gets no success answer, so the event is delivered again and takes the expired lease over.',
  'admin/money-operations/schemas/admin-money-operation.schema.ts#status':
    'A running admin money operation is a claim held by one admin request, since the work runs inside the request, so it is live in admin traffic until maintenance stops requests at T+0. A run that a crash cuts off is only marked abandoned by the next apply on the same target, once it is 30 minutes old, so a check would fail on any crashed run left behind, however old.',
  'ops-alert/schemas/scheduler-heartbeat.schema.ts#owner_token':
    "Not a lease: the cron owner's per-process boot UUID, kept for alert bodies. Nothing claims work with it, and the watchdog reads only beat recency.",
};

/**
 * Withdrawal states that may be on chain and unconfirmed. `chain_record_state`
 * `broadcast` is the plan §9.4 row as written. `processing` counts too,
 * whatever its lease: the process may have sent the transaction before it
 * marked the row `broadcast`, and withdraw.service.ts never takes a stale
 * `processing` lease over (it flags the row `chain_record_broadcast_unknown`,
 * because lease expiry is never permission to send a second transaction).
 * That is the service's own in-flight predicate. A live `processing` lease
 * also fails `lease_free:withdraws.chain_record_lease_until`. The Solana
 * rail's `sending` (signed and being sent) and `submitted` (sent, not yet
 * final) are the same risk on its own state machine, so they count too.
 */
export const IN_FLIGHT_WITHDRAWALS = {
  chain_record: { chain_record_state: { $in: ['processing', 'broadcast'] } },
  solana: { solana_claim_state: { $in: ['sending', 'submitted'] } },
} as const;

export type InFlightWithdrawal = keyof typeof IN_FLIGHT_WITHDRAWALS;

export type CutoverPrecheckName =
  | 'store_present'
  | `withdrawals_broadcast:${InFlightWithdrawal}`
  | 'reservations_provider_started'
  | `outbox_drained:${CutoverOutbox}`
  | `lease_free:${CutoverLease}`
  | 'ssv_issuance_paused'
  | 'hold_canary';

export type CutoverPrecheckResult = {
  readonly check: CutoverPrecheckName;
  readonly status: CutoverPrecheckStatus;
  /** Offending rows; 0 for PASS and SKIPPED. */
  readonly count: number;
  /** Keyed HMAC ids of offending rows, at most the id cap. */
  readonly ids: readonly string[];
  /** Present only for SKIPPED, or a FAIL that is not a row count. */
  readonly reason?: CutoverPrecheckReason;
};

/**
 * Port for the hold canary (plan §9.4 "Hold canary 200"). The cutover-precheck
 * CLI wires X5 when `INBOUND_HOLD_ENABLED=1`; while the hold is off it passes
 * none and `hold_canary` reports SKIPPED with HOLD_NOT_BUILT. The adapter
 * probes one canary request through the hold and returns its HTTP status.
 */
export interface HoldCanary {
  probe(): Promise<{ readonly status: number }>;
}

export type CutoverPrecheckInput = {
  readonly source: ReadOnlySource;
  readonly hmacKey: HmacKey;
  readonly now: Date;
  /**
   * When the API deployment carrying REWARDED_ADS_PERMIT_ISSUANCE_PAUSED=1
   * began serving (its `rewarded-ads permit-issuance=paused` boot line). A
   * permit created at or after it means issuance was not paused.
   */
  readonly ssvPausedSince: Date;
  readonly holdCanary?: HoldCanary;
  /** Ids kept per check; defaults to CUTOVER_PRECHECK_ID_CAP. */
  readonly idCap?: number;
};

export type CutoverPrecheckErrorCode = 'INVALID_PRECHECK_INPUT';

export class CutoverPrecheckError extends Error {
  override name = 'CutoverPrecheckError';

  constructor(
    readonly code: CutoverPrecheckErrorCode,
    detail: string,
  ) {
    super(`${code}: ${detail}`);
  }
}

type RowCheck = {
  readonly check: CutoverPrecheckName;
  readonly open: (source: ReadOnlySource) => ReadOnlyCollection;
  readonly filter: ReadOnlyFilter;
};

/** Every row check, in report order. */
function rowChecks(now: Date, ssvPausedSince: Date): RowCheck[] {
  const withdraws = (source: ReadOnlySource) => source.collection('withdraws');
  return [
    ...(Object.keys(IN_FLIGHT_WITHDRAWALS) as InFlightWithdrawal[]).map(
      (rail): RowCheck => ({
        check: `withdrawals_broadcast:${rail}`,
        open: withdraws,
        filter: IN_FLIGHT_WITHDRAWALS[rail],
      }),
    ),
    {
      // No TTL ever removes these: each waits for the manual evidence
      // workflow in docs/affiliate-mint-reconciliation.md, whatever its lease.
      check: 'reservations_provider_started',
      open: (source) => source.collection('affiliate_mint_reservations'),
      filter: { status: 'provider_started' },
    },
    ...(Object.keys(CUTOVER_OUTBOXES) as CutoverOutbox[]).map(
      (outbox): RowCheck => ({
        check: `outbox_drained:${outbox}`,
        open: OUTBOX_SOURCES[outbox],
        filter: { status: { $nin: [...CUTOVER_OUTBOXES[outbox].settled] } },
      }),
    ),
    ...(Object.keys(CUTOVER_LEASES) as CutoverLease[]).map(
      (lease): RowCheck => {
        const { field, held } = CUTOVER_LEASES[lease] as LeaseSpec;
        return {
          check: `lease_free:${lease}`,
          open: LEASE_SOURCES[lease],
          filter:
            held === 'running'
              ? { [field]: 'running' }
              : { [field]: { $gt: now } },
        };
      },
    ),
    {
      // Issuance creates a row; the pause refuses before any read or write.
      check: 'ssv_issuance_paused',
      open: (source) => source.collection('rewarded_ad_permits'),
      filter: { createdAt: { $gte: ssvPausedSince } },
    },
  ];
}

/**
 * Runs every check and returns the results in report order. The reads run one
 * at a time: several scan a production collection, and a T-15 run has no need
 * to load the secondary with all of them at once.
 */
export async function runCutoverPrecheck(
  input: CutoverPrecheckInput,
): Promise<CutoverPrecheckResult[]> {
  const { source, hmacKey, now, ssvPausedSince } = input;
  const idCap = checkInput(input);
  const results: CutoverPrecheckResult[] = [await storePresentResult(source)];
  for (const { check, open, filter } of rowChecks(now, ssvPausedSince)) {
    const { count, ids } = await countAndSample(
      open(source),
      filter,
      hmacKey,
      idCap,
    );
    results.push({ check, status: count === 0 ? 'PASS' : 'FAIL', count, ids });
  }
  results.push(await holdCanaryResult(input.holdCanary));
  return results;
}

export type CutoverPrecheckSummary = {
  readonly pass: number;
  readonly fail: number;
  readonly skipped: number;
  /** No check failed. A SKIPPED check does not fail the run. */
  readonly ok: boolean;
};

export function summarizeCutoverPrecheck(
  results: readonly CutoverPrecheckResult[],
): CutoverPrecheckSummary {
  const count = (status: CutoverPrecheckStatus) =>
    results.filter((result) => result.status === status).length;
  const fail = count('FAIL');
  return {
    pass: count('PASS'),
    fail,
    skipped: count('SKIPPED'),
    ok: fail === 0,
  };
}

/**
 * PASS when the store holds at least one withdrawal. A live store always
 * does; an empty or mistyped database, or the driver's default one, holds
 * none, and there every row check would pass. The read is one `_id`.
 */
async function storePresentResult(
  source: ReadOnlySource,
): Promise<CutoverPrecheckResult> {
  const rows = await source
    .collection('withdraws')
    .find({}, { projection: { _id: 1 }, limit: 1 });
  return rows.length > 0
    ? { check: 'store_present', status: 'PASS', count: 0, ids: [] }
    : {
        check: 'store_present',
        status: 'FAIL',
        count: 0,
        ids: [],
        reason: 'STORE_EMPTY',
      };
}

async function holdCanaryResult(
  canary: HoldCanary | undefined,
): Promise<CutoverPrecheckResult> {
  const result = (
    status: CutoverPrecheckStatus,
    reason?: CutoverPrecheckReason,
  ): CutoverPrecheckResult => ({
    check: 'hold_canary',
    status,
    count: 0,
    ids: [],
    ...(reason ? { reason } : {}),
  });
  if (!canary) return result('SKIPPED', 'HOLD_NOT_BUILT');
  let status: unknown;
  try {
    status = (await canary.probe())?.status;
  } catch {
    // Only a fixed code leaves: the adapter's message may carry a URL.
    return result('FAIL', 'HOLD_CANARY_FAILED');
  }
  return status === 200
    ? result('PASS')
    : result('FAIL', 'HOLD_CANARY_NOT_200');
}

/**
 * The count of rows matching the filter and the HMAC ids of the first idCap
 * by `_id`. A row can arrive or leave between the two reads, so the count is
 * never reported below the ids listed.
 */
async function countAndSample(
  collection: ReadOnlyCollection,
  filter: ReadOnlyFilter,
  hmacKey: HmacKey,
  idCap: number,
): Promise<{ count: number; ids: string[] }> {
  const count = await collection.countDocuments(filter);
  if (count === 0) return { count, ids: [] };
  const rows = await collection.find(filter, {
    projection: { _id: 1 },
    sort: { _id: 1 },
    limit: idCap,
  });
  const ids = rows
    .map((row) => row._id)
    .filter((id) => id !== null && id !== undefined && id !== '')
    .map((id) => hmacId(hmacKey, hashableId(id)));
  return { count: Math.max(count, ids.length), ids };
}

function hashableId(id: unknown): HmacIdInput {
  if (typeof id === 'string') return id;
  if (
    typeof id === 'object' &&
    typeof (id as { toHexString?: unknown }).toHexString === 'function'
  ) {
    return id as HmacIdInput;
  }
  return String(id);
}

/** Validates the input before any read and returns the id cap. */
function checkInput(input: CutoverPrecheckInput): number {
  if (typeof input?.source?.collection !== 'function') {
    throw new CutoverPrecheckError(
      'INVALID_PRECHECK_INPUT',
      'source must be a read-only source.',
    );
  }
  // A key that cannot hash must fail the run even when every check passes and
  // so no id is ever hashed. HmacIdError carries a code, never the key.
  hmacId(input.hmacKey, 'cutover-precheck');
  if (!isDate(input.now)) {
    throw new CutoverPrecheckError(
      'INVALID_PRECHECK_INPUT',
      'now must be a valid Date.',
    );
  }
  if (
    !isDate(input.ssvPausedSince) ||
    input.ssvPausedSince.getTime() > input.now.getTime()
  ) {
    throw new CutoverPrecheckError(
      'INVALID_PRECHECK_INPUT',
      'ssvPausedSince must be a valid Date no later than now.',
    );
  }
  const idCap = input.idCap ?? CUTOVER_PRECHECK_ID_CAP;
  if (!Number.isSafeInteger(idCap) || idCap <= 0) {
    throw new CutoverPrecheckError(
      'INVALID_PRECHECK_INPUT',
      'idCap must be a positive integer.',
    );
  }
  return idCap;
}

function isDate(value: unknown): value is Date {
  return value instanceof Date && !Number.isNaN(value.getTime());
}
