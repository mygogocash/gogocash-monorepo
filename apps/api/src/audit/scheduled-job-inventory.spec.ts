import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * Drift guard (#6358, epic #2137): every scheduled job the API runs has a row
 * here, so a new job fails this spec until someone says whether it can change
 * money. These jobs run in the API process, and only the choice of which stack
 * sets CRON_ENABLED keeps two copies from running at once
 * (common/legacy-cron-gate.ts); the scheduler lock (#6357) needs these answers.
 *
 * A job can change money when a write creates, changes, removes or moves a row
 * that a balance, payout or withdrawal reads (points, conversions, wallet
 * adjustments, withdraws, referral payouts, scheduled rewards), or flips the
 * state that holds or releases such money. Catalogue, alert, media, analytics
 * and retention jobs do not.
 *
 * A money row answers: what it can move; the gate (env or kill switch, by
 * name); whether its money writes run in a transaction; and what stops a
 * double write today (a unique key, a conditional update, a lease, or nothing,
 * naming the key, filter or token). A unique key stops only a second insert, so
 * a job that rewrites stored rows says "unique key on insert; nothing on
 * update" and counts among the rows that say nothing. "not traced: reason" is
 * an answer; an empty column is not. Traced from the code at main cccc65d6ed.
 * Unique indexes are named as the schemas declare them; whether production
 * built each was not checked.
 *
 * The scan reads @Cron, @Interval and @Timeout anywhere on a line of non-spec
 * .ts and .tsx source, except on a comment line, so a commented-out decorator
 * is not a job. A form it cannot read (an alias, a namespace import,
 * applyDecorators, CronJob, the scheduler registry) fails the last test, so a
 * person classifies that job by hand. Timers started by hand are not read: the
 * two setIntervals today renew leases.
 */

const API_SRC = path.resolve(__dirname, '..');

interface MoneyJob {
  /** What it can move. */
  what: string;
  /** The switches it checks, by name. */
  gate: string;
  /** yes, no or partly, then which writes. */
  tx: string;
  /** What stops a double write: the kind, then the key, filter or token. */
  stop: string;
}

/** Jobs that can change money, keyed `file#method`. */
const MONEY: Readonly<Record<string, MoneyJob>> = {
  'admin/rewards/scheduled-reward-payout.cron.ts#run': {
    what: 'Credits each due scheduled reward to the member wallet.',
    gate: 'CRON_ENABLED; REWARD_SCHEDULE_ENABLED=1 (needs REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED=1); REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY=true',
    tx: 'yes: the credit, the scheduled-to-paid flip and each close-out run in one transaction; claiming the lease is a plain update',
    stop: 'lease + unique key: scheduledrewards {_id, status, lease_token} in markPaid and closeOut; walletadjustments uniq_wallet_adjustment_user_command {user_id, idempotency_key}',
  },
  'admin/payout-details-expiry/payout-details-expiry.cron.ts#run': {
    what: 'Rejects bank-transfer withdrawals still waiting on payout details, which releases their reserved balance.',
    gate: 'CRON_ENABLED; PAYOUT_DETAILS_EXPIRY_ENABLED (1 writes, dry-run only counts, else off); WITHDRAWALS_ENABLED=false pauses it; SCHEDULER_LOCK_ENABLED=1 also needs the scheduler lock held, and fences each ending on it',
    tx: 'partly: each ending (the write fence check with SCHEDULER_LOCK_ENABLED=1, reject, companions, release, activity row) is one transaction; the stamp, notice and reminder passes are single-document updates',
    stop: 'conditional update + lease: withdraws {_id, status awaiting_payout_details, method, payout_correction_requested_at, payout_correction_expires_at} moved to rejected; a rerun matches nothing. The lease only with SCHEDULER_LOCK_ENABLED=1: the write fence, a compare-and-set on scheduler_locks {_id, owner_token, counter, incarnation} as held when the run started, is the first write of each ending, so a run that lost the lock commits nothing and ends the sweep (no blocked count, no alert); the stamp, notice and reminder updates are not fenced',
  },
  'point/tasksService.ts#scheduledHandleCron': {
    what: 'Credits purchase points and the inviter cash bonus, then settles and claws back referral bonuses.',
    gate: 'CRON_ENABLED; PURCHASE_PAYOUT_REPAIR (unset is off; apply stamps purchases payable); REFERRAL_BONUS_SETTLE_ENABLED; REFERRAL_BONUS_CLAWBACK_ENABLED; the admin hold referral_bonus_paused; DAILY_POINTS_FENCE_ENABLED=1 adds the daily points lease',
    tx: 'no: the points credit, the completion stamp, the bonus upsert and each settle and clawback step are separate writes',
    stop: 'unique key + conditional update + lease: points uniq_point_idempotency_key; conversions uniq_referral_bonus_payout {referral_bonus_payout_key}; referralpayouts uniq_referral_payout_idempotency_key; completion fence {legacy_point_reconciliation_status: ready}; settle {_id, conversion_status: pending}; clawback walletadjustments key referral-bonus-reversal:{bonus _id}:{n}:take_back or restore (uniq_wallet_adjustment_user_command), marker compare-and-sets {referral_bonus_reversal_open_at, referral_bonus_reversal_count} on the bonus conversion, slot release referralpayouts {idempotency_key, voided_at: null}. The lease only with DAILY_POINTS_FENCE_ENABLED=1 (#6403): quest_provisional_score_leases {lease_key point:daily-points:v1, owner_token}, 60 s on the database clock, renewed every 15 s, taken by this run and by GET /point/save-points and GET /tasks/update-points/:id alike, so one daily points run goes at a time across the API and the worker: a route that meets it answers 409, this cron waits for it (every 15 s, up to 30 minutes, then failed), and a lost renewal stops the run before its next row and before the settle and clawback steps. It fences runs, not single writes: a run stalled past 60 s finishes the row in flight. With the switch unset, two runs at once write over each other, as before',
  },
  'withdraw/tasksService.ts#handleCron': {
    what: 'Writes the amount and status of cashback conversions pulled from Involve (last 30 days). The same ingest can also write the take-back debit and restore credit lines to walletadjustments, and lock the cashback of a Confirmed order (locked_cashback).',
    gate: 'CRON_ENABLED (the pull has no switch of its own); PARTNER_REVERSAL_LINE_ENABLED=1 turns on the take-back and restore lines; CASHBACK_LOCK_ENABLED=1 turns on the cashback lock; SCHEDULER_LOCK_ENABLED=1 also needs the scheduler lock held, and fences each write on it; CONVERSION_UPDATE_GUARD_ENABLED=1 guards the legacy update without it',
    tx: 'partly: with SCHEDULER_LOCK_ENABLED=1, on the task-v2 path the write fence check, the first cashback lock, the take-back or restore line with its marker, and the status write are one transaction, and the last lock is its own short transaction that opens with the write fence check; on the legacy path the code calls production, the status write is plain updates, each after a read of the lock record, and the last lock has its own short transaction; with the switch unset, the lines and both locks run outside the lifecycle transaction (conversion-ingest.service.ts storeConversion), as before; the stamps after the write are separate',
    stop: 'unique key + conditional update + lease: conversions uniq_conversion_provider_identity {source, provider_account, provider_conversion_id} stops a second insert; the update is conditional on the row as read: on task-v2 a compare-and-set on lifecycle_transition_version, on the legacy path the update guard {updatedAt, conversion_status, payout as read}, with CONVERSION_UPDATE_GUARD_ENABLED=1 and for every write under the write fence. The lease only with SCHEDULER_LOCK_ENABLED=1: the write fence, a compare-and-set on scheduler_locks {_id, owner_token, counter, incarnation} as held when the run started, is the first write of each transaction (a read before each write on the legacy path), so a run that lost the lock writes nothing more and ends. With both switches unset the legacy update is last write wins, as before. Lines: walletadjustments key partner-reversal:{conversion _id}:{episode}:take_back or restore (uniq_wallet_adjustment_user_command) plus marker compare-and-sets {partner_reversal_open_at, partner_reversal_count}. Lock: conditional update {_id, locked_cashback absent, payout and status as read}. An admin Refresh from partner carries no fence',
  },
  'withdraw/tasksService.ts#handleHistoricalReconciliation': {
    what: 'Re-reads past months of partner conversions and rewrites their amount and status, through the same ingest as handleCron: the same take-back and restore lines and cashback lock.',
    gate: 'CRON_ENABLED; INVOLVE_RECONCILIATION_ENABLED (only false stops it); PARTNER_REREAD_BY_STATUS_ENABLED=1 and PARTNER_REREAD_OTHER_NETWORKS_ENABLED=1 widen it; PARTNER_REVERSAL_LINE_ENABLED=1 and CASHBACK_LOCK_ENABLED=1 as handleCron; SCHEDULER_LOCK_ENABLED=1 also needs the scheduler lock held, and fences each write on it; CONVERSION_UPDATE_GUARD_ENABLED=1 as handleCron',
    tx: 'partly: as handleCron, the same ingest: with SCHEDULER_LOCK_ENABLED=1 the write fence check, the first lock, the line with its marker and the status write are one transaction on task-v2, the last lock its own short one; with the switch unset the take-back and restore lines and both locks are outside the lifecycle transaction, as before',
    stop: 'unique key + conditional update + lease: as handleCron (a re-read is mostly an update of a stored row): the key on insert, the compare-and-set on task-v2, the legacy update guard with CONVERSION_UPDATE_GUARD_ENABLED=1 or under the write fence. The lease only with SCHEDULER_LOCK_ENABLED=1: the write fence, scheduler_locks {_id, owner_token, counter, incarnation} as held when the run started, checked at each write, so after a takeover the run writes nothing more and ends, every partner included, and no month counts as failed. With both switches unset the legacy update is last write wins, as before; the lines and the lock have the same guards',
  },
  'withdraw/tasksService.ts#addConversionReward': {
    what: 'Pays closed quest rank prizes as approved reward conversions, once per quest, rank and user.',
    gate: 'CRON_ENABLED (no switch of its own; the quest must be closed and its payout reconciled)',
    tx: 'no: each winner upsert, the manifest completion and the quest completion stamp are separate writes',
    stop: 'unique key + conditional update: conversions uniq_conversion_quest_payout_key {quest_payout_key}; quest {legacy_rank_payout_completed_at: {$exists: false}}',
  },
  'user/referral-reconcile.cron.ts#run': {
    what: 'Sets referred_by, which decides who earns the next referral bonus on a friend, and queues join points.',
    gate: 'CRON_ENABLED; REFERRAL_RECONCILE_APPLY=true writes, anything else is a dry run',
    tx: 'no: the referred_by update, the outbox upsert and the claim row are separate writes',
    stop: 'conditional update + unique key: users {_id, no inviter yet}; quest outbox uniq_quest_outbox_source_event {source_type, source_event_id}',
  },
  'admin/member-merge/member-merge-late-sweep.cron.ts#run': {
    what: 'Moves late conversions and wallet adjustment lines from a closed account to the kept account.',
    gate: 'CRON_ENABLED; MEMBER_MERGE_ENABLED does not stop it (founder, 6 Nov 2026)',
    tx: 'no: afterCommit gets no transaction, and each row moves with its own update',
    stop: 'lease + conditional update: the merge record late_sweep_lease_token (5 min); each row {_id, user_id as read}; a duplicate wallet key fails the pass',
  },
  'admin/stuck-reservations/stuck-reservation-autoclear.cron.ts#run': {
    what: 'Adopts a cached tracking link for a stuck mint reservation so the member can earn cashback again; no balance changes.',
    gate: 'CRON_ENABLED; STUCK_RESERVATION_AUTOCLEAR_ENABLED (only false stops it); SCHEDULER_LOCK_ENABLED=1 adds the write fence',
    tx: 'yes: the write fence check (with SCHEDULER_LOCK_ENABLED=1), the read, the update and the activity row run in one transaction',
    stop: "conditional update + lease: affiliate_mint_reservations {_id, status provider_started, lease_expires_at past the grace, tracked_deeplink unset} moved to provider_succeeded; a rerun matches nothing. The lease only with SCHEDULER_LOCK_ENABLED=1: the write fence, a compare-and-set on scheduler_locks {_id, owner_token, counter, incarnation} as held when the run started, is the first write of each adoption transaction, so a run that lost the lock commits nothing more and stops; the admin's manual clear carries no fence",
  },
  'quest-task-engine/quest-outbox-consumer.service.ts#scheduledDrain': {
    what: 'Awards quest task points from outbox events.',
    gate: 'QUEST_TASK_V2_ENABLED=true (this job does not use CRON_ENABLED)',
    tx: 'yes: the award and the completion compare-and-set run in one transaction',
    stop: 'lease + unique key: outbox {_id, status leased, lease_token} (30 s); points uniq_point_idempotency_key; outbox uniq_quest_outbox_source_event',
  },
  'quest-task-engine/quest-reconciliation.service.ts#scheduledReconcile': {
    what: 'Queues missing quest award events and applies verified quarantined conversions.',
    gate: 'QUEST_TASK_V2_ENABLED=true (not CRON_ENABLED); CASHBACK_LOCK_ENABLED=1 for the cashback lock step',
    tx: 'partly: the conversion write is one transaction, or refused: with QUEST_TASK_V2_ENABLED=true the lifecycle never takes the legacy path (quest-task-transaction.service.ts); the cashback lock after it, the outbox inserts and the quarantine updates are single-document writes',
    stop: 'lease + unique key: the cursor lease owner_token; outbox uniq_quest_outbox_source_event; quarantine {_id, status pending}',
  },
  'withdraw/quest-provisional-score-reconciliation.service.ts#scheduledReconciliation':
    {
      what: 'Re-pulls conversions of the current quest window one at a time through the same ingest as handleCron: the same take-back and restore lines and cashback lock.',
      gate: 'QUEST_PROVISIONAL_SCORE_MODE (shadow or live); QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED=true; QUEST_PROVISIONAL_SCORE_QUEST_IDS; INVOLVE_RECONCILIATION_ENABLED (only false stops it); PARTNER_REVERSAL_LINE_ENABLED=1 and CASHBACK_LOCK_ENABLED=1 as handleCron; SCHEDULER_LOCK_ENABLED=1 makes its own lease the write fence; CONVERSION_UPDATE_GUARD_ENABLED=1 as handleCron; not CRON_ENABLED and not the scheduler lock',
      tx: 'partly: as handleCron, with its own lease as the write fence: with SCHEDULER_LOCK_ENABLED=1 the lease check, the first lock, the line with its marker and the status write are one transaction on task-v2, the last lock its own short one, and the legacy writes each follow a read of the lease; with the switch unset the take-back and restore lines and both locks are outside the lifecycle transaction, as before; the other lease updates are single-document writes',
      stop: 'unique key + conditional update + lease: as handleCron for the key and the update guard; the lease {lease_key, owner_token} (5 min) is renewed before each call, and only with SCHEDULER_LOCK_ENABLED=1 is it the write fence: a compare-and-set on quest_provisional_score_leases {lease_key, owner_token} that renews expires_at and raises fenced_writes, the first write of each transaction (a read before each write on the legacy path), so a run whose lease another runner took writes nothing more and stops. With both switches unset the legacy update is last write wins, as before',
    },
  'user/user.service.ts#purgeDueAccountDeletionsCron': {
    what: 'Rejects unsent account-closure withdrawals of cancelled deletions (releases the reserved balance), then anonymizes due accounts.',
    gate: 'CRON_ENABLED (the closure sweep is not gated on the closure payout switch); SCHEDULER_LOCK_ENABLED=1 adds the write fence to the closure rejects',
    tx: 'partly: each closure reject is one transaction, whose first write is the write fence check (with SCHEDULER_LOCK_ENABLED=1); the erasure steps are separate deletes and updates',
    stop: "conditional update + lease: withdraws {_id, status as read} moved to rejected under the member lock (withdraw_lock_seq); a rejected payout leaves the set; with SCHEDULER_LOCK_ENABLED=1 the first write of each closure reject, before the member lock, is the write fence, scheduler_locks {_id, owner_token, counter, incarnation} as held when the run started, so after a takeover the sweep writes nothing more and ends; the member's own cancel carries no fence",
  },
  'ads/rewarded-ads-settlement.cron.ts#run': {
    what: 'Writes the points of a rewarded ad whose permit the SSV callback consumed but never marked paid (C1), then marks the permit settled. For a quest double whose quest task reward was reversed before the double was paid, it also writes the remove row that takes the double back (#4012).',
    gate: "CRON_ENABLED; SCHEDULER_LOCK_ENABLED=1 also needs the scheduler lock held when a run starts (its writes are not fenced on it: each reuses the permit's ledger key); REWARDED_ADS_ENABLED=1 with valid REWARDED_ADS_POINTS and REWARDED_ADS_DAILY_CAP, else it reads nothing; doubles only with REWARDED_ADS_DOUBLE_ENABLED=1; all read where it runs, the worker",
    tx: 'partly: each new points row is one transaction with the member lock (withdraw_lock_seq with NOT_MERGED, #9046), and a merged, closed or missing member gets no row; the remove row that takes back a quest double whose award was reversed first (ad_double:v1:{identity}:compensation, #4012) is its own write after the double commits, outside any transaction and without the member lock; the settle mark after them is a separate write, and a mark that fails leaves the permit for the next run',
    stop: 'unique key + conditional update: points uniq_point_idempotency_key (each write reuses the ledger key and the amount stored on the permit, so a second write adds no row and another amount is refused; a spent key replays before the member lock is taken); the remove row is an upsert that inserts only while its key ad_double:v1:{identity}:compensation is absent (uniq_point_idempotency_key), then is read back and checked against the double it takes back, so a rerun adds no second remove row; rewarded_ad_permits {permit_id, status consumed, points_settled_at null} for the mark, which keeps the first settle time',
  },
};

/** Every other job, with why: one `file#method | why` per line. */
const NOT_MONEY: Readonly<Record<string, string>> = Object.fromEntries(
  `
admin/brand-pages/main-link-auto-pick.cron.ts#run | Saves the main link of a brand page; catalogue config.
admin/brand-pages/program-takeover.ts#sweep | Snapshots which programme a brand uses; brand page config.
admin/missing-orders/missing-order-partner-record.cron.ts#run | Writes only the claim status; the conversion pays the cashback.
affiliate/catalogue-daily-run.cron.ts#run | Syncs offers, rates and pauses from the networks; catalogue only.
affiliate/multi-link-rate-refresh.cron.ts#run | Refreshes shown rates of multi-link brands; catalogue only.
analytics/analytics-outbox-consumer.service.ts#scheduledDrain | Sends queued analytics events; writes the outbox only.
analytics/erased-member-registry.ts#refreshOnInterval | Reads the erased-member ids into this process's memory; writes nothing.
analytics/person-profile-sync.service.ts#nightlyPersonProfileSync | Reads conversions and sends person properties to PostHog.
analytics/posthog-person-deletion.service.ts#scheduledProcessDue | Deletes erased members from PostHog; touches its own queue only.
customer-billing/revenuecat-entitlement-refresh.service.ts#refreshOnSchedule | Syncs membership entitlements from RevenueCat; no wallet row.
data-access/postgres/expiry-sweep/postgres-expiry-sweep.cron.ts#run | Sweeps expired ephemeral Postgres rows replacing MongoDB TTL indexes (#6421); no money table.
involve-xtra/commissions-xtra.scheduler.ts#nightlyShopeeXtra | Upserts Xtra shop catalogue rows; reads offers, writes none.
involve-xtra/commissions-xtra.scheduler.ts#dailyCampaigns | Upserts Xtra campaign catalogue rows; reads offers, writes none.
involve/involve-token-prewarm.cron.ts#run | Signs in to refresh the cached Involve API token.
involve/involve-tracking-liveness.cron.ts#drainTrackingLivenessRuns | Probes tracking links; hides or relinks offers, no ledger row.
involve/mint-ledger-retention.cron.ts#run | Only raises expires_at ($max) on committed mint rows; no status or amount.
notification-campaign/campaign-outbox-consumer.service.ts#scheduledDrain | Delivers campaign notifications; outbox and delivery rows only.
notification/expo-receipt-reconciler.service.ts#scheduledReconcile | Reads Expo push receipts; updates receipts, removes dead devices.
notification/push-outbox-consumer.service.ts#scheduledDrain | Sends queued push notifications; writes the outbox only.
offer/tasksService.ts#handleCron | Monthly affiliate catalogue sync; offers and merchants only.
ops-alert/database-status.cron.ts#run | Alert only: reads the lock row and database size, feeds two alerts.
ops-alert/involve-notice-silence.cron.ts#run | Alert only: checks partner notice silence, sends one email.
ops-alert/on-hold-conversion-digest.cron.ts#run | Alert only: reads held conversions, sends a digest.
ops-alert/ops-daily-report.cron.ts#run | Report only: reads, then emails the daily ops note.
ops-alert/overdue-confirmation.cron.ts#run | Alert only: reads overdue orders, sends an email.
ops-alert/referral-bonus-pending-digest.cron.ts#run | Alert only: reads pending bonuses, sends a digest.
ops-alert/scheduler-healthy-digest.cron.ts#run | Alert only: reads heartbeats, sends a health digest.
ops-alert/scheduler-heartbeat-watchdog.cron.ts#run | Alert only: reads heartbeats, emails when one is stale.
ops-alert/scheduler-heartbeat.writer.ts#scheduledBeat | Upserts this service heartbeat document; no money record.
ops-alert/shop-orders-watch.cron.ts#run | Alert only: saves its own run record, then emails.
ops-alert/stuck-mint-reservation.cron.ts#run | Alert only: stamps ops_alerted_at on stuck mint rows, no status.
ops-alert/taps-vs-conversions-weekly.cron.ts#run | Report only: reads taps and conversions, emails weekly.
ops-alert/untagged-orders-weekly.cron.ts#run | Alert only: reads untagged orders, sends a digest.
ops-alert/withdraw-sla-reminder.cron.ts#run | Alert only: reads open withdrawals, sends a reminder.
pdpa/pdpa-export-retention.cron.ts#run | Sweeps expired personal data exports; no money collection.
point/admin-point-grant-schedule.cron.ts#run | Writes nothing in #4970 S2 and has no dependencies; the slice that credits scheduled points must move it to MONEY.
point/quest-auto-close.cron.ts#run | Stores quest status close (revision fenced); pays nothing.
point/quest-media-cleanup.service.ts#retryPending | Retries quest media file cleanup; media records only.
point/quest-media-write.service.ts#recoverCommittedReplacementCleanup | Cleans up replaced quest media; media records only.
point/quest-media-write.service.ts#recoverExpiredCommands | Recovers expired quest media write commands; media only.
policy/policy-aggregate.service.ts#retryPendingCleanupOnSchedule | Retries policy cleanup; policy content only.
policy/policy-media-cleanup.service.ts#retryPendingLegacyReplacementsOnSchedule | Retries policy media cleanup; media records only.
policy/policy-media-write.service.ts#recoverExpiredCommandsOnSchedule | Recovers expired policy media write commands; media only.
quest-provisional-score/quest-provisional-score.coordinator.ts#scheduledGapScan | Queues score jobs; writes score jobs and leases only.
quest-provisional-score/quest-provisional-score.point-refresh.ts#scheduledPointGapScan | Refreshes the point-derived score view under a lease; reads points.
quest-provisional-score/quest-provisional-score.worker.ts#scheduledDrain | Applies score jobs; writes score events and state only.
support-inbox/support-retention.cron.ts#run | Deletes aged support threads, messages and inbox rows by retention.
withdraw/cronjob/partner-archive-upload.service.ts#handleMonthlyArchive | Copies last month orders to archive storage; reads the database only.
`
    .trim()
    .split('\n')
    .map((line) => line.split(' | ')),
);

/** The jobs the Plan (#6358) confirmed at their schedule line. */
const PLAN_CONFIRMED = [
  'admin/rewards/scheduled-reward-payout.cron.ts#run',
  'admin/payout-details-expiry/payout-details-expiry.cron.ts#run',
  'point/tasksService.ts#scheduledHandleCron',
  'withdraw/tasksService.ts#handleCron',
  'withdraw/tasksService.ts#addConversionReward',
  'user/referral-reconcile.cron.ts#run',
  'admin/member-merge/member-merge-late-sweep.cron.ts#run',
  'admin/stuck-reservations/stuck-reservation-autoclear.cron.ts#run',
];

/** The jobs that run the partner conversion ingest: handleCron and the re-reads. */
const PARTNER_PULLS = [
  'withdraw/tasksService.ts#handleCron',
  'withdraw/tasksService.ts#handleHistoricalReconciliation',
  'withdraw/quest-provisional-score-reconciliation.service.ts#scheduledReconciliation',
];

/**
 * Row 12 (#6358 Part 2 A4): the partner pull that does not run under the
 * scheduler lock. Its write fence is its own lease.
 */
const QUEST_RE_PULL =
  'withdraw/quest-provisional-score-reconciliation.service.ts#scheduledReconciliation';

/** Row 2 (#6358 Part 2 B): the job that runs under the scheduler write fence. */
const PAYOUT_DETAILS_EXPIRY =
  'admin/payout-details-expiry/payout-details-expiry.cron.ts#run';

/**
 * The jobs whose transactions open with the scheduler write fence (#6358 Part
 * 2): the cron method captures it once with
 * `runWithWriteFence(captureSchedulerFence(), ...)`, and each transaction's
 * first write is the fence check. Any cron method that makes that call must be
 * listed here.
 */
const FENCED = [
  PAYOUT_DETAILS_EXPIRY,
  'admin/stuck-reservations/stuck-reservation-autoclear.cron.ts#run',
  'user/user.service.ts#purgeDueAccountDeletionsCron',
  'withdraw/tasksService.ts#handleCron',
  'withdraw/tasksService.ts#handleHistoricalReconciliation',
];

/** What a decorator is called when the scan finds it but cannot read its method. */
const UNREADABLE = '<decorator the scan cannot read>';

// A decorator's arguments may nest two levels. One nested deeper is named
// UNREADABLE, never skipped.
const CALL = String.raw`\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)`;
// What may sit between a decorator and its method's name.
const BETWEEN = String.raw`(?:\s|//[^\n]*|/\*[\s\S]*?\*/|@\w+\b(?:${CALL})?|(?:public|private|protected|static|async|readonly)\b)*`;
const OPENING = /@(?:Cron|Interval|Timeout)\s*\(/g;
const READ = new RegExp(
  String.raw`^@(?:Cron|Interval|Timeout)\s*${CALL}${BETWEEN}([A-Za-z_$][\w$]*)`,
);
// Comment lines: a decorator named there is prose, not a job.
const COMMENT_LINES = /^[ \t]*(?:\/\/|\*).*$/gm;

const GATE = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/;
const TX = /^(?:yes|no|partly|not traced): \S.{8,}$/;
const KIND = 'unique key|conditional update|lease';
const KINDS = `(?:${KIND})(?: \\+ (?:${KIND}))*`;
// A key stops only a second insert: an answer that names one for the insert
// must say what guards the update, which may be nothing.
const STOP = new RegExp(
  `^(?:${KINDS}(?: on insert; nothing on update)?|nothing|not traced): \\S.{8,}$`,
);
/** Does the answer say nothing stops a double write, on any path? */
const saysNothing = (stop: string) => /^[^:]*\bnothing\b/.test(stop);

// Ways to schedule a job that the scan cannot read, so a person must classify
// the job: an alias or namespace import of Cron, Interval or Timeout;
// applyDecorators around one; CronJob.from or new CronJob; a registry add call.
const UNREADABLE_FORMS = [
  /\{[^}]*\b(?:Cron|Interval|Timeout)\s+as\s+\w+[^}]*\}\s*from\s*['"]@nestjs\/schedule['"]/,
  /\*\s*(?:as\s+\w+\s*)?from\s*['"]@nestjs\/schedule['"]|(?:require|import)\(\s*['"]@nestjs\/schedule['"]/,
  /^(?=[\s\S]*\bapplyDecorators\s*\()(?=[\s\S]*\b(?:Cron|Interval|Timeout)\s*\()/,
  /\bCronJob\s*\.\s*from\s*\(|\bnew\s+CronJob\s*\(/,
  /\.\s*(?:addCronJob|addInterval|addTimeout)\s*\(/,
];
const unreadable = (source: string) =>
  UNREADABLE_FORMS.some((form) => form.test(source));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    // Specs and test support are not wired into the running API.
    if (!/\.tsx?$/.test(full) || /\.spec\.tsx?$/.test(full)) return [];
    if (full.includes(`${path.sep}test-support${path.sep}`)) return [];
    if (full.includes(`${path.sep}testing${path.sep}`)) return [];
    return [full];
  });
}

const relative = (file: string) =>
  path.relative(API_SRC, file).split(path.sep).join('/');

/**
 * The scheduled methods in one source text, in order: every decorator that
 * opens outside a comment line, anywhere on its line.
 */
function scheduledMethods(source: string): string[] {
  const code = source.replace(COMMENT_LINES, '');
  return [...code.matchAll(OPENING)].map(
    ({ index }) => READ.exec(code.slice(index))?.[1] ?? UNREADABLE,
  );
}

/**
 * The source as code only: every comment, and the text of every string and
 * template literal, blanked to spaces with newlines kept, so offsets hold and
 * a pattern or a brace count never reads prose. Code inside a template's `${}`
 * stays code. Regular expression literals are not recognised: one holding a
 * quote, a backtick or `//` can blank code after it.
 */
function codeOnly(source: string): string {
  const out = source.split('');
  let i = 0;
  let depth = 0;
  // The brace depth outside each open template `${`, innermost last.
  const holes: number[] = [];
  const blankTo = (end: number) => {
    for (; i < Math.min(end, source.length); i += 1) {
      if (out[i] !== '\n') out[i] = ' ';
    }
  };
  // Inside a template literal: blanks its text up to the closing backtick, or
  // up to a `${`, whose contents are read as code.
  const templateText = () => {
    while (i < source.length) {
      if (source[i] === '`') {
        i += 1;
        return;
      }
      if (source.startsWith('${', i)) {
        holes.push(depth);
        depth += 1;
        i += 2;
        return;
      }
      blankTo(source[i] === '\\' ? i + 2 : i + 1);
    }
  };
  while (i < source.length) {
    const c = source[i];
    if (source.startsWith('//', i)) {
      const end = source.indexOf('\n', i);
      blankTo(end === -1 ? source.length : end);
    } else if (source.startsWith('/*', i)) {
      const end = source.indexOf('*/', i + 2);
      blankTo(end === -1 ? source.length : end + 2);
    } else if (c === "'" || c === '"') {
      i += 1;
      while (i < source.length && source[i] !== c && source[i] !== '\n') {
        blankTo(source[i] === '\\' ? i + 2 : i + 1);
      }
      i += 1;
    } else if (c === '`') {
      i += 1;
      templateText();
    } else if (c === '}' && holes[holes.length - 1] === depth - 1) {
      holes.pop();
      depth -= 1;
      i += 1;
      templateText();
    } else {
      if (c === '{') depth += 1;
      if (c === '}') depth -= 1;
      i += 1;
    }
  }
  return out.join('');
}

/** The index of the bracket that closes the `(` or `{` at `open`, or -1. */
function closingBracket(code: string, open: number): number {
  const [opener, closer] = code[open] === '(' ? ['(', ')'] : ['{', '}'];
  for (let at = open, depth = 0; at < code.length; at += 1) {
    if (code[at] === opener) depth += 1;
    else if (code[at] === closer && --depth === 0) return at;
  }
  return -1;
}

/**
 * The body of the scheduled method `method`, braces included, as code only;
 * null when the scan finds no scheduled method of that name.
 */
function scheduledMethodBody(source: string, method: string): string | null {
  const code = codeOnly(source);
  for (const { index } of code.matchAll(OPENING)) {
    const read = READ.exec(code.slice(index));
    if (read?.[1] !== method) continue;
    // Past the parameter list, the first brace opens the body.
    const params = code.indexOf('(', index + read[0].length);
    const paramsEnd = params === -1 ? -1 : closingBracket(code, params);
    const open = paramsEnd === -1 ? -1 : code.indexOf('{', paramsEnd);
    const close = open === -1 ? -1 : closingBracket(code, open);
    return close === -1 ? null : code.slice(open, close + 1);
  }
  return null;
}

/** The call a fenced cron method makes once, at the start of its run. */
const FENCE_CAPTURE =
  /\brunWithWriteFence\s*\(\s*captureSchedulerFence\s*\(\s*\)/;

/**
 * Does the scheduled method itself run its work under a fence it captures?
 * Read from its body's code only: a comment, a string or another method that
 * names the call does not count.
 */
const capturesFence = (source: string, method: string) =>
  FENCE_CAPTURE.test(scheduledMethodBody(source, method) ?? '');

/** Every scheduled job in the API, as `file#method`, sorted. */
const scheduledJobs = () =>
  sourceFiles(API_SRC)
    .flatMap((file) =>
      scheduledMethods(readFileSync(file, 'utf8')).map(
        (method) => `${relative(file)}#${method}`,
      ),
    )
    .sort();

/** Jobs with no row, and rows with no job. */
const diff = (found: readonly string[], rows: readonly string[]) => ({
  missing: found.filter((key) => !rows.includes(key)),
  stale: rows.filter((key) => !found.includes(key)),
});

const said = (text?: string) => (text ?? '').trim().length >= 10;

/** The columns of a money row that are empty or do not name what they must. */
function moneyRowProblems(key: string, row: MoneyJob): string[] {
  const bad: string[] = [];
  if (!said(row.what)) bad.push('what');
  if (!GATE.test(row.gate)) bad.push('gate');
  if (!TX.test(row.tx)) bad.push('tx');
  if (!STOP.test(row.stop)) bad.push('stop');
  return bad.map((column) => `${key}: ${column}`);
}

describe('scheduled job inventory (#6358)', () => {
  const found = scheduledJobs();
  const rows = [...Object.keys(MONEY), ...Object.keys(NOT_MONEY)];

  it('finds the jobs, so a broken scan cannot pass vacuously', () => {
    expect(found).toContain(
      'admin/rewards/scheduled-reward-payout.cron.ts#run',
    );
    expect(found).toContain(
      'quest-task-engine/quest-outbox-consumer.service.ts#scheduledDrain',
    );
    expect(found.length).toBeGreaterThan(50);
    // The email templates are .tsx: the scan reads those files too.
    expect(sourceFiles(API_SRC).some((f) => f.endsWith('.tsx'))).toBe(true);
    // These files carry commented-out decorators beside the live one.
    const live = (file: string) =>
      found.filter((k) => k.startsWith(`${file}#`));
    expect(live('point/tasksService.ts')).toHaveLength(1);
    expect(live('offer/tasksService.ts')).toHaveLength(1);
  });

  it('tells jobs apart: no file schedules one method name twice', () => {
    expect(found.filter((key, i) => found.indexOf(key) !== i)).toEqual([]);
  });

  it('has a row for every scheduled job', () => {
    expect({
      missing: diff(found, rows).missing,
      fix: `Add the job to MONEY (all four columns) or to NOT_MONEY (with why) in scheduled-job-inventory.spec.ts. A key ending in ${UNREADABLE} is a decorator whose method the scan could not read: teach the scan.`,
    }).toEqual({ missing: [], fix: expect.any(String) });
  });

  it('has no row for a job that is gone', () => {
    expect(diff(found, rows).stale).toEqual([]);
  });

  it('lists no job as both money and not money', () => {
    expect(Object.keys(MONEY).filter((key) => key in NOT_MONEY)).toEqual([]);
  });

  it('answers every column of every money row', () => {
    expect(
      Object.entries(MONEY).flatMap(([key, row]) => moneyRowProblems(key, row)),
    ).toEqual([]);
  });

  it('gives every other job a reason', () => {
    const unexplained = Object.keys(NOT_MONEY).filter(
      (key) => !said(NOT_MONEY[key]),
    );
    expect(unexplained).toEqual([]);
  });

  it('keeps the jobs the Plan confirmed as money rows', () => {
    expect(PLAN_CONFIRMED.filter((key) => !(key in MONEY))).toEqual([]);
  });

  it('has no row that says nothing: every partner pull guards the update and checks the lock owner, each behind its switch (#6358 Part 2 A4)', () => {
    expect(
      Object.keys(MONEY).filter((key) => saysNothing(MONEY[key].stop)),
    ).toEqual([]);
    for (const key of PARTNER_PULLS) {
      const { gate, stop } = MONEY[key];
      expect([
        key,
        stop.startsWith('unique key + conditional update + lease: '),
        /SCHEDULER_LOCK_ENABLED=1\b/.test(gate),
        /CONVERSION_UPDATE_GUARD_ENABLED=1\b/.test(gate),
        /only with SCHEDULER_LOCK_ENABLED=1\b/.test(stop),
        // Honest about the switches: with both unset the legacy update is
        // still last write wins.
        /With both switches unset the legacy update is last write wins/.test(
          stop,
        ),
      ]).toEqual([key, true, true, true, true, true]);
    }
    expect(MONEY[PARTNER_PULLS[0]].stop).toMatch(
      /on task-v2 a compare-and-set on lifecycle_transition_version, on the legacy path the update guard \{updatedAt, conversion_status, payout as read\}, with CONVERSION_UPDATE_GUARD_ENABLED=1 and for every write under the write fence/,
    );
  });

  it('names the take-back lines and the cashback lock on every partner pull: in one transaction with the write fence, outside the lifecycle transaction with the switch unset', () => {
    for (const key of PARTNER_PULLS) {
      const { gate, tx } = MONEY[key];
      expect([
        key,
        /PARTNER_REVERSAL_LINE_ENABLED=1.*CASHBACK_LOCK_ENABLED=1/.test(gate),
        /with SCHEDULER_LOCK_ENABLED=1,? .*one transaction/.test(tx),
        /with the switch unset,? the (?:take-back and restore )?lines and both locks (?:run|are) outside the lifecycle transaction/.test(
          tx,
        ),
      ]).toEqual([key, true, true, true]);
    }
  });

  it('row 12: the quest score re-pull fences each call on its own lease, only with SCHEDULER_LOCK_ENABLED=1, and the code says the same (#6358 Part 2 A4)', () => {
    const { gate, tx, stop } = MONEY[QUEST_RE_PULL];
    expect([
      // Not the scheduler lock's fence: it never captures that one.
      FENCED.includes(QUEST_RE_PULL),
      /SCHEDULER_LOCK_ENABLED=1 makes its own lease the write fence/.test(gate),
      /not CRON_ENABLED and not the scheduler lock/.test(gate),
      /own lease as the write fence/.test(tx),
      /only with SCHEDULER_LOCK_ENABLED=1 is it the write fence: a compare-and-set on quest_provisional_score_leases \{lease_key, owner_token\} that renews expires_at and raises fenced_writes, the first write of each transaction/.test(
        stop,
      ),
      saysNothing(stop),
    ]).toEqual([false, true, true, true, true, false]);
    const service = codeOnly(
      readFileSync(
        path.join(
          API_SRC,
          'withdraw/quest-provisional-score-reconciliation.service.ts',
        ),
        'utf8',
      ),
    );
    const mongoAdapter = codeOnly(
      readFileSync(
        path.join(
          API_SRC,
          'withdraw/quest-provisional-score-reconciliation.mongo.adapter.ts',
        ),
        'utf8',
      ),
    );
    expect([
      // Built once per run, from the lease it took, behind the switch.
      /const fence = isSchedulerLockEnabled\(\)\s*\?\s*this\.leaseFence\(ownerToken, clock\)\s*:\s*null;/.test(
        service,
      ),
      // Each call to the ingest runs under it.
      /runWithWriteFence\(fence, \(\) =>\s*this\.jobService\.syncConversionByConversionId\(/.test(
        service,
      ),
      // The service delegates the session check to the port and aborts if lost.
      /const ok = await this\.leaseStore\.assertLeaseFenceInRun\(\s*ownerToken,\s*new Date\(clock\(\)\.getTime\(\) \+ RECONCILIATION_LEASE_MS\),\s*session,\s*LEASE_FENCE_CALL_MS,?\s*\);\s*if \(!ok\) throw new WriteFenceLostError\(\);/.test(
        service,
      ),
      // The check in the Mongo adapter: the lease filter, the renewal and the counter, in the session.
      /\{ lease_key: RECONCILIATION_LEASE_KEY, owner_token: ownerToken \},/.test(
        mongoAdapter,
      ),
      /\$set: \{ expires_at: expiresAt \},\s*\$inc: \{ fenced_writes: 1 \},\s*\},\s*\{ session \},/.test(
        mongoAdapter,
      ),
      /return fenced\.matchedCount === 1;/.test(mongoAdapter),
    ]).toEqual([true, true, true, true, true, true]);
  });

  it('names the write fence on every fenced job, and its cron method runs under one fence', () => {
    for (const key of FENCED) {
      const [file, method] = key.split('#');
      const { gate, tx, stop } = MONEY[key];
      expect([
        key,
        /SCHEDULER_LOCK_ENABLED=1/.test(gate),
        /write fence/.test(tx) && /write fence/.test(stop),
        // The filter the fence matches, and that it holds only with the switch on.
        /with SCHEDULER_LOCK_ENABLED=1\b/.test(stop),
        /scheduler_locks \{_id, owner_token, counter, incarnation\}/.test(stop),
        capturesFence(readFileSync(path.join(API_SRC, file), 'utf8'), method),
      ]).toEqual([key, true, true, true, true, true]);
    }
  });

  it('lists every cron method that runs under the write fence as fenced', () => {
    const fenced = found.filter((key) => {
      const [file, method] = key.split('#');
      return capturesFence(
        readFileSync(path.join(API_SRC, file), 'utf8'),
        method,
      );
    });
    expect({
      unlisted: fenced.filter((key) => !FENCED.includes(key)),
      fix: 'A cron method that calls runWithWriteFence(captureSchedulerFence(), ...) is fenced: add it to FENCED and name the write fence in its MONEY row.',
    }).toEqual({ unlisted: [], fix: expect.any(String) });
    // Not vacuous: the scan finds every job FENCED lists.
    expect(fenced).toEqual([...FENCED].sort());
  });

  it('row 2: the payout details expiry fences each ending on the scheduler lock, only with SCHEDULER_LOCK_ENABLED=1 (#6358 Part 2 B)', () => {
    const { gate, tx, stop } = MONEY[PAYOUT_DETAILS_EXPIRY];
    expect([
      /SCHEDULER_LOCK_ENABLED=1\b/.test(gate),
      /write fence check with SCHEDULER_LOCK_ENABLED=1/.test(tx),
      stop.startsWith('conditional update + lease: '),
      /only with SCHEDULER_LOCK_ENABLED=1: the write fence/.test(stop),
      /scheduler_locks \{_id, owner_token, counter, incarnation\}/.test(stop),
      /first write of each ending/.test(stop),
      saysNothing(stop),
    ]).toEqual([true, true, true, true, true, true, false]);
    // The code says the same: the run captures its fence once, and the fence
    // check opens each ending's transaction.
    const dir = path.join(API_SRC, 'admin/payout-details-expiry');
    const cron = readFileSync(
      path.join(dir, 'payout-details-expiry.cron.ts'),
      'utf8',
    );
    const adapter = readFileSync(
      path.join(dir, 'payout-details-expiry.mongo.adapter.ts'),
      'utf8',
    );
    const service = readFileSync(
      path.join(dir, 'payout-details-expiry.service.ts'),
      'utf8',
    );
    expect([
      /runWithWriteFence\(captureSchedulerFence\(\), \(\) =>\s+this\.expiry\.sweep\(/.test(
        cron,
      ),
      // Nothing is awaited in the transaction before the fence check.
      /session\.withTransaction\(async \(\): Promise<ExpiryWrite> => \{(?:(?!\bawait\b)[\s\S])*?await currentWriteFence\(\)\?\.assertInSession\(session!\);/.test(
        adapter,
      ),
      /if \(error instanceof WriteFenceLostError\) throw error;/.test(service),
    ]).toEqual([true, true, true]);
  });

  it('the daily points run names its lease, only with DAILY_POINTS_FENCE_ENABLED=1, and the code says the same (#6403)', () => {
    const { gate, stop } = MONEY['point/tasksService.ts#scheduledHandleCron'];
    expect([
      /DAILY_POINTS_FENCE_ENABLED=1 adds the daily points lease/.test(gate),
      stop.startsWith('unique key + conditional update + lease: '),
      /The lease only with DAILY_POINTS_FENCE_ENABLED=1 \(#6403\): quest_provisional_score_leases \{lease_key point:daily-points:v1, owner_token\}/.test(
        stop,
      ),
      saysNothing(stop),
    ]).toEqual([true, true, true, false]);
    // The cron method passes the waiting caller, and the run takes the lease
    // through the fence, whose key is the one the row names.
    const service = readFileSync(
      path.join(API_SRC, 'point/tasksService.ts'),
      'utf8',
    );
    const fence = readFileSync(
      path.join(API_SRC, 'point/daily-points-run-fence.ts'),
      'utf8',
    );
    expect([
      /this\.flowHealth\.record\('daily_points', \(\) => this\.handleCron\('cron'\)\)/.test(
        service,
      ),
      /async handleCron\(caller: DailyPointsCaller = 'manual'\) \{\s*return runDailyPointsFenced\(/.test(
        service,
      ),
      /export const DAILY_POINTS_LEASE_KEY = 'point:daily-points:v1';/.test(
        fence,
      ),
    ]).toEqual([true, true, true]);
  });

  it('is the only way jobs are scheduled: no form the scan cannot read', () => {
    const files = sourceFiles(API_SRC).filter((file) =>
      unreadable(readFileSync(file, 'utf8')),
    );
    expect({
      files: files.map(relative),
      fix: 'The scan reads decorators only. Give the job a row by hand, then teach the scan this form.',
    }).toEqual({ files: [], fix: expect.any(String) });
  });

  describe('the scan and the checks', () => {
    const valid: MoneyJob = {
      what: 'Credits a reward to the wallet.',
      gate: 'CRON_ENABLED; SOME_SWITCH=1',
      tx: 'yes: the credit and the flip run in one transaction',
      stop: 'lease + unique key: scheduledrewards {_id, lease_token}',
    };

    it('reads the method name after the decorator', () => {
      const read = scheduledMethods;
      expect(read("  @Cron('0 0 * * * *')\n  async run() {}")).toEqual(['run']);
      expect(
        read("@Interval(\n  'x',\n  5 * 60_000,\n)\nprivate async go() {}"),
      ).toEqual(['go']);
      expect(read('@Cron(A.B) @Span() async asyncRun() {}')).toEqual([
        'asyncRun',
      ]);
      expect(read('@Timeout(1000)\n// why\nstart() {}')).toEqual(['start']);
      // Anywhere on a line, and with arguments nested two levels.
      expect([
        read('@Traced() @Cron(A.B) async both() {}'),
        read("@Cron(cronFor(env('X'))) async deep() {}"),
      ]).toEqual([['both'], ['deep']]);
    });

    it('names a decorator it cannot read, so it is never skipped', () => {
      const tooDeep = '@Cron(a(b(c())))\nasync run() {}';
      expect([
        scheduledMethods(tooDeep),
        scheduledMethods('@Interval('),
      ]).toEqual([[UNREADABLE], [UNREADABLE]]);
    });

    it('flags each way of scheduling that the scan cannot read', () => {
      const missed = [
        "import { Cron, Timeout as Later } from '@nestjs/schedule';",
        "import * as schedule from '@nestjs/schedule';",
        "applyDecorators(Cron('0 0 * * * *'), Traced())",
        "CronJob.from({ cronTime: '0 0 * * * *' })",
        "new CronJob('0 0 * * * *', tick)",
        "registry.addInterval('x', handle)",
      ].filter((source) => !unreadable(source));
      expect(missed).toEqual([]);
    });

    it('counts an answer as saying nothing when any path has no guard', () => {
      expect([
        saysNothing('nothing: no key or filter on the write'),
        saysNothing(
          'unique key on insert; nothing on update: conversions {id}',
        ),
        saysNothing('lease + unique key: points {key}; nothing else is read'),
        saysNothing('conditional update: withdraws {_id, status as read}'),
      ]).toEqual([true, true, false, false]);
      expect(
        moneyRowProblems('k', { ...valid, stop: 'nothing: no key or filter' }),
      ).toEqual([]);
    });

    it('skips a commented-out decorator and prose that names one', () => {
      const lines = "  // @Cron('45 * * * * *')\n  // @Cron(A.B)\nrun() {}";
      expect(scheduledMethods(lines)).toEqual([]);
      expect(
        scheduledMethods("/**\n * (`@Cron('0 1 0 7 * *')`, tasks).\n */\n"),
      ).toEqual([]);
    });

    it('finds the fence capture in the cron method code only: never in a comment, a string or another method', () => {
      const real =
        '    await runWithWriteFence(captureSchedulerFence(), () => this.sweep());';
      const job = (body: string, after = '') =>
        [
          'class Job {',
          '  /**',
          '   * await runWithWriteFence(captureSchedulerFence(), () => this.sweep());',
          '   */',
          "  @Cron('0 */10 * * * *')",
          '  async run(): Promise<void> {',
          body,
          '  }',
          after,
          '}',
        ].join('\n');
      expect([
        capturesFence(job(real), 'run'),
        // A brace in a string or in template text does not end the body.
        capturesFence(
          job(
            ["    const close = '}';", '    log(`} ${close}`);', real].join(
              '\n',
            ),
          ),
          'run',
        ),
        capturesFence(job(real), 'other'),
        capturesFence(
          job(
            '    await this.sweep(); // runWithWriteFence(captureSchedulerFence(), ...)',
          ),
          'run',
        ),
        capturesFence(
          job(
            '    /* runWithWriteFence(captureSchedulerFence(), x) */ await this.sweep();',
          ),
          'run',
        ),
        capturesFence(
          job("    log('runWithWriteFence(captureSchedulerFence()');"),
          'run',
        ),
        capturesFence(
          job('    await this.sweep();', `  other() {\n  ${real}\n  }`),
          'run',
        ),
      ]).toEqual([true, true, false, false, false, false, false]);
    });

    it('names a job with no row and a row with no job', () => {
      expect(diff(['a#run', 'b#run'], ['a#run', 'c#run'])).toEqual({
        missing: ['b#run'],
        stale: ['c#run'],
      });
    });

    it('refuses a money row with an empty or unnamed column', () => {
      expect(moneyRowProblems('k', valid)).toEqual([]);
      for (const column of ['what', 'gate', 'tx', 'stop'] as const) {
        const row = { ...valid, [column]: '' };
        expect(moneyRowProblems('k', row)).toEqual([`k: ${column}`]);
      }
      // A switch with no name, a kind that names nothing, a made-up kind, and
      // a transaction answer that is none of the three.
      const bad = (patch: Partial<MoneyJob>) =>
        moneyRowProblems('k', { ...valid, ...patch });
      expect(bad({ gate: 'a switch' })).toEqual(['k: gate']);
      expect(bad({ stop: 'lease' })).toEqual(['k: stop']);
      expect(bad({ stop: 'a lock: held while it runs' })).toEqual(['k: stop']);
      expect(bad({ tx: 'maybe: not sure at all' })).toEqual(['k: tx']);
      // A key that guards the insert must say what guards the update.
      expect(bad({ stop: 'unique key on insert: conversions {id}' })).toEqual([
        'k: stop',
      ]);
      expect(bad({ stop: 'not traced: needs a live partner to run' })).toEqual(
        [],
      );
    });
  });
});
