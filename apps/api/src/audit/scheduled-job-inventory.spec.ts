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
 * naming the key, filter or token). "not traced: reason" is an answer; an empty
 * column is not. Traced from the code at main cccc65d6ed. Unique indexes are
 * named as the schemas declare them; whether production built each was not
 * checked.
 *
 * The scan reads @Cron, @Interval and @Timeout at the start of a line in
 * non-spec source, so a commented-out decorator is not a job. Jobs started by
 * hand are not read: the two setIntervals today renew leases, and the last
 * test refuses the scheduler registry.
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
    gate: 'CRON_ENABLED; PAYOUT_DETAILS_EXPIRY_ENABLED (1 writes, dry-run only counts, else off); WITHDRAWALS_ENABLED=false pauses it',
    tx: 'partly: each ending (reject, companions, release, activity row) is one transaction; the stamp, notice and reminder passes are single-document updates',
    stop: 'conditional update: withdraws {_id, status awaiting_payout_details, method, payout_correction_requested_at, payout_correction_expires_at} moved to rejected; a rerun matches nothing',
  },
  'point/tasksService.ts#scheduledHandleCron': {
    what: 'Credits purchase points and the inviter cash bonus, then settles and claws back referral bonuses.',
    gate: 'CRON_ENABLED; PURCHASE_PAYOUT_REPAIR (unset is off; apply stamps purchases payable); REFERRAL_BONUS_SETTLE_ENABLED; REFERRAL_BONUS_CLAWBACK_ENABLED; the admin hold referral_bonus_paused',
    tx: 'no: the points credit, the completion stamp, the bonus upsert and each settle and clawback step are separate writes',
    stop: 'unique key + conditional update: points uniq_point_idempotency_key; conversions uniq_referral_bonus_payout {referral_bonus_payout_key}; referralpayouts uniq_referral_payout_idempotency_key; completion fence {legacy_point_reconciliation_status: ready}; settle {_id, conversion_status: pending}',
  },
  'withdraw/tasksService.ts#handleCron': {
    what: 'Writes the amount and status of cashback conversions pulled from Involve (last 30 days).',
    gate: 'CRON_ENABLED (the pull has no switch of its own)',
    tx: 'partly: one transaction only once the task-v2 fence exists (conversion-lifecycle.service.ts), else plain updates on the legacy path the code calls production; the stamps after the write are separate',
    stop: 'unique key: conversions {source, provider_account, provider_conversion_id} on a first insert; an update of a stored row is not conditional on the status it read (a backwards move is refused from that earlier read), so two runners can interleave',
  },
  'withdraw/tasksService.ts#handleHistoricalReconciliation': {
    what: 'Re-reads past months of partner conversions and rewrites their amount and status.',
    gate: 'CRON_ENABLED; INVOLVE_RECONCILIATION_ENABLED (only false stops it); PARTNER_REREAD_BY_STATUS_ENABLED=1 and PARTNER_REREAD_OTHER_NETWORKS_ENABLED=1 widen it',
    tx: 'partly: as handleCron, the same ingest',
    stop: 'unique key: as handleCron (first insert only; an update of a stored row is last write wins)',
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
    gate: 'CRON_ENABLED; STUCK_RESERVATION_AUTOCLEAR_ENABLED (only false stops it)',
    tx: 'yes: the read, the update and the activity row run in one transaction',
    stop: 'conditional update: affiliate_mint_reservations {_id, status provider_started, lease expired, tracked_deeplink unset} moved to provider_succeeded',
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
    tx: 'partly: the conversion write is as in handleCron; outbox inserts and quarantine updates are single-document writes',
    stop: 'lease + unique key: the cursor lease owner_token; outbox uniq_quest_outbox_source_event; quarantine {_id, status pending}',
  },
  'withdraw/quest-provisional-score-reconciliation.service.ts#scheduledReconciliation':
    {
      what: 'Re-pulls conversions of the current quest window one at a time through the same ingest as handleCron.',
      gate: 'QUEST_PROVISIONAL_SCORE_MODE (shadow or live); QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED=true; QUEST_PROVISIONAL_SCORE_QUEST_IDS; INVOLVE_RECONCILIATION_ENABLED (only false stops it); not CRON_ENABLED',
      tx: 'partly: as handleCron; the lease updates are single-document writes',
      stop: 'lease + unique key: leases {lease_key, owner_token} (5 min); conversions as handleCron',
    },
  'user/user.service.ts#purgeDueAccountDeletionsCron': {
    what: 'Rejects unsent account-closure withdrawals of cancelled deletions (releases the reserved balance), then anonymizes due accounts.',
    gate: 'CRON_ENABLED (the closure sweep is not gated on the closure payout switch)',
    tx: 'partly: each closure reject is one transaction; the erasure steps are separate deletes and updates',
    stop: 'conditional update: withdraws {_id, status as read} moved to rejected under the member lock (withdraw_lock_seq); a rejected payout leaves the set',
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
analytics/person-profile-sync.service.ts#nightlyPersonProfileSync | Reads conversions and sends person properties to PostHog.
analytics/posthog-person-deletion.service.ts#scheduledProcessDue | Deletes erased members from PostHog; touches its own queue only.
customer-billing/revenuecat-entitlement-refresh.service.ts#refreshOnSchedule | Syncs membership entitlements from RevenueCat; no wallet row.
involve-xtra/commissions-xtra.scheduler.ts#nightlyShopeeXtra | Upserts Xtra shop catalogue rows; reads offers, writes none.
involve-xtra/commissions-xtra.scheduler.ts#dailyCampaigns | Upserts Xtra campaign catalogue rows; reads offers, writes none.
involve/involve-token-prewarm.cron.ts#run | Signs in to refresh the cached Involve API token.
involve/involve-tracking-liveness.cron.ts#drainTrackingLivenessRuns | Probes tracking links; hides or relinks offers, no ledger row.
involve/mint-ledger-retention.cron.ts#run | Only raises expires_at ($max) on committed mint rows; no status or amount.
notification-campaign/campaign-outbox-consumer.service.ts#scheduledDrain | Delivers campaign notifications; outbox and delivery rows only.
notification/expo-receipt-reconciler.service.ts#scheduledReconcile | Reads Expo push receipts; updates receipts, removes dead devices.
notification/push-outbox-consumer.service.ts#scheduledDrain | Sends queued push notifications; writes the outbox only.
offer/tasksService.ts#handleCron | Monthly affiliate catalogue sync; offers and merchants only.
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
spend/spend-import.service.ts#drainTick | Imports bank transactions into spend rows; its wallet is a bank label.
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

// One level of nested parentheses is enough for a decorator's arguments.
const CALL = String.raw`\((?:[^()]|\([^()]*\))*\)`;
// What may sit between a decorator and its method's name.
const BETWEEN = String.raw`(?:\s|//[^\n]*|/\*[\s\S]*?\*/|@\w+(?:${CALL})?|(?:public|private|protected|static|async|readonly)\b)*`;
const JOB = new RegExp(
  String.raw`^[ \t]*@(?:Cron|Interval|Timeout)${CALL}${BETWEEN}([A-Za-z_$][\w$]*)`,
  'gm',
);

const GATE = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/;
const TX = /^(?:yes|no|partly|not traced): \S.{8,}$/;
const KIND = 'unique key|conditional update|lease';
const STOP = new RegExp(
  `^(?:(?:${KIND})(?: \\+ (?:${KIND}))*|nothing|not traced): \\S.{8,}$`,
);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    // Specs and test support are not wired into the running API.
    if (!full.endsWith('.ts') || full.endsWith('.spec.ts')) return [];
    if (full.includes(`${path.sep}test-support${path.sep}`)) return [];
    if (full.includes(`${path.sep}testing${path.sep}`)) return [];
    return [full];
  });
}

const relative = (file: string) =>
  path.relative(API_SRC, file).split(path.sep).join('/');

/** The scheduled methods in one source text, in order. */
const scheduledMethods = (source: string) =>
  [...source.matchAll(JOB)].map((match) => match[1]);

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
      fix: 'Add the job to MONEY (all four columns) or to NOT_MONEY (with why) in scheduled-job-inventory.spec.ts.',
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

  it('is the only way jobs are scheduled: nothing uses the registry', () => {
    const registry = /\.(?:addCronJob|addInterval|addTimeout)\(|new CronJob\(/;
    const dynamic = sourceFiles(API_SRC)
      .filter((file) => registry.test(readFileSync(file, 'utf8')))
      .map(relative);
    expect({
      dynamic,
      fix: 'The scan reads decorators only. Teach it this way of scheduling before using it.',
    }).toEqual({ dynamic: [], fix: expect.any(String) });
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
    });

    it('skips a commented-out decorator and prose that names one', () => {
      const lines = "  // @Cron('45 * * * * *')\n  // @Cron(A.B)\nrun() {}";
      expect(scheduledMethods(lines)).toEqual([]);
      expect(
        scheduledMethods("/**\n * (`@Cron('0 1 0 7 * *')`, tasks).\n */\n"),
      ).toEqual([]);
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
      expect(bad({ stop: 'not traced: needs a live partner to run' })).toEqual(
        [],
      );
    });
  });
});
