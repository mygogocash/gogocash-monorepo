import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, resolve } from 'path';

import { LEGACY_CRON_JOB_IDS, type LegacyCronJobId } from './legacy-cron-gate';

/**
 * Source-pin sweep for the CRON_ENABLED legacy-cron gate.
 *
 * During the Railway beta/cutover, two API instances share one database.
 * In-process scheduled jobs have no distributed lock, so every LEGACY
 * @Cron/@Interval/@Timeout handler must start with the per-job gate
 * `if (!isLegacyCronJobEnabled('<stable id>')) return;` — the stack with
 * CRON_ENABLED=false skips them all, keeping each job single-owned, and
 * LEGACY_CRON_DISABLED_JOBS (migration program P1 step 4) switches single
 * jobs off by id. Quest task-v2 jobs are a deliberate exception: they are
 * governed solely by QUEST_TASK_V2_ENABLED (owned by the v2-enabled stack).
 * The exact provisional-score schedules below are also deliberate exceptions:
 * they are independently gated by provisional mode/consumer controls and use
 * Mongo leases or atomic job claims for cross-replica ownership.
 *
 * Adding a scheduled job without a gate call fails this sweep — decide
 * explicitly which stack owns it, and give it a stable id below and in
 * LEGACY_CRON_JOB_IDS. An id is a contract with operators (it is what they
 * type into LEGACY_CRON_DISABLED_JOBS): renaming a handler moves its row
 * here, never its id.
 */
const SRC = resolve(__dirname, '..');
const V2_EXEMPT_PREFIX = 'quest-task-engine/';
const PROVISIONAL_SCORE_OWNED_SCHEDULE_FILES = new Set([
  'quest-provisional-score/quest-provisional-score.coordinator.ts',
  'quest-provisional-score/quest-provisional-score.point-refresh.ts',
  'quest-provisional-score/quest-provisional-score.worker.ts',
  'withdraw/quest-provisional-score-reconciliation.service.ts',
]);
// Per-replica cache refreshers: schedules that maintain THIS process's
// in-memory state and therefore must run on EVERY instance — single-owner
// gating would leave the ungated instances (e.g. the CRON_ENABLED=false web
// service under the web/worker split) with cold caches on their hot paths.
// Handlers here must be idempotent and side-effect-free beyond their own
// process's cache plus the upstream read that fills it.
const PER_REPLICA_CACHE_SCHEDULE_FILES = new Set([
  'involve/involve-token-prewarm.cron.ts',
]);
// Liveness watchdogs: schedules whose PURPOSE is to run on the services that
// do NOT own the crons (the CRON_ENABLED=false web service must notice a dead
// worker — the dead worker cannot report itself). The heartbeat WRITER in
// scheduler-heartbeat.writer.ts stays normally gated; only the watchdog file
// is exempt. Alert dedup is the ops-alert delivery ledger.
const LIVENESS_WATCHDOG_SCHEDULE_FILES = new Set([
  'ops-alert/scheduler-heartbeat-watchdog.cron.ts',
  // The dead man's switch: a daily "still fine" note whose ABSENCE is the
  // signal. Gating it would wire it to the machine it reports on, so a dead
  // worker would stop the note AND the alarm — the blind spot it exists to
  // close.
  'ops-alert/scheduler-healthy-digest.cron.ts',
]);
const ACTIVE_SCHEDULE_DECORATOR = /^\s*@(Cron|Interval|Timeout)\(/;

/**
 * Every legacy scheduled handler (`file#method`, relative to apps/api/src)
 * and its stable job id. Pinned whole: a new, moved or renamed handler fails
 * the sweep until this map says which id it carries.
 */
const LEGACY_CRON_JOB_SITES: Readonly<Record<string, LegacyCronJobId>> = {
  'admin/stuck-reservations/stuck-reservation-autoclear.cron.ts#run':
    'stuck_reservation_autoclear',
  'affiliate/multi-link-rate-refresh.cron.ts#run': 'multi_link_rate_refresh',
  'analytics/analytics-outbox-consumer.service.ts#scheduledDrain':
    'analytics_outbox_drain',
  'analytics/person-profile-sync.service.ts#nightlyPersonProfileSync':
    'person_profile_sync',
  'analytics/posthog-person-deletion.service.ts#scheduledProcessDue':
    'posthog_person_deletion',
  'channel-usage/channel-usage-snapshot.cron.ts#run': 'channel_usage_snapshot',
  'customer-billing/gogopass-reconciliation.service.ts#reconcileOnSchedule':
    'gogopass_reconciliation',
  'customer-billing/revenuecat-entitlement-refresh.service.ts#refreshOnSchedule':
    'revenuecat_entitlement_refresh',
  'involve-xtra/commissions-xtra.scheduler.ts#nightlyShopeeXtra':
    'xtra_nightly_shopee',
  'involve-xtra/commissions-xtra.scheduler.ts#dailyCampaigns':
    'xtra_daily_campaigns',
  'involve/involve-tracking-liveness.cron.ts#drainTrackingLivenessRuns':
    'tracking_liveness_drain',
  'notification-campaign/campaign-outbox-consumer.service.ts#scheduledDrain':
    'campaign_outbox_drain',
  'notification/expo-receipt-reconciler.service.ts#scheduledReconcile':
    'expo_receipt_reconcile',
  'notification/gogopass-trial-reminder.service.ts#remindOnSchedule':
    'gogopass_trial_reminder',
  'notification/push-outbox-consumer.service.ts#scheduledDrain':
    'push_outbox_drain',
  'offer/tasksService.ts#handleCron': 'affiliate_offer_sync_monthly',
  'ops-alert/involve-notice-silence.cron.ts#run': 'involve_notice_silence',
  'ops-alert/on-hold-conversion-digest.cron.ts#run':
    'on_hold_conversion_digest',
  'ops-alert/ops-daily-report.cron.ts#run': 'ops_daily_report',
  'ops-alert/overdue-confirmation.cron.ts#run': 'overdue_confirmation',
  'ops-alert/scheduler-heartbeat.writer.ts#scheduledBeat':
    'scheduler_heartbeat',
  'ops-alert/stuck-mint-reservation.cron.ts#run': 'stuck_mint_reservation',
  'ops-alert/taps-vs-conversions-weekly.cron.ts#run':
    'taps_vs_conversions_weekly',
  'ops-alert/untagged-orders-weekly.cron.ts#run': 'untagged_orders_weekly',
  'ops-alert/withdraw-sla-reminder.cron.ts#run': 'withdraw_sla_reminder',
  'pdpa/pdpa-export-retention.cron.ts#run': 'pdpa_export_retention',
  'point/quest-auto-close.cron.ts#run': 'quest_auto_close',
  'point/quest-media-cleanup.service.ts#retryPending':
    'quest_media_cleanup_retry',
  'point/quest-media-write.service.ts#recoverExpiredCommands':
    'quest_media_expired_commands',
  'point/quest-media-write.service.ts#recoverCommittedReplacementCleanup':
    'quest_media_replacement_cleanup',
  'point/tasksService.ts#scheduledHandleCron': 'daily_points',
  'policy/policy-aggregate.service.ts#retryPendingCleanupOnSchedule':
    'policy_aggregate_cleanup_retry',
  'policy/policy-media-cleanup.service.ts#retryPendingLegacyReplacementsOnSchedule':
    'policy_media_replacement_cleanup',
  'policy/policy-media-write.service.ts#recoverExpiredCommandsOnSchedule':
    'policy_media_expired_commands',
  'spend/spend-import.service.ts#drainTick': 'spend_import_drain',
  'support-inbox/support-retention.cron.ts#run': 'support_retention',
  'user/referral-reconcile.cron.ts#run': 'referral_reconcile',
  'user/user.service.ts#purgeDueAccountDeletionsCron': 'account_deletion_purge',
  'withdraw/tasksService.ts#handleCron': 'purchase_pull',
  'withdraw/tasksService.ts#handleHistoricalReconciliation':
    'purchase_reconciliation',
  'withdraw/tasksService.ts#addConversionReward': 'monthly_ranking_payout',
};

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return walk(full);
    return [full];
  });
}

function activeScheduleSites(src: string): number {
  return src.split('\n').filter((line) => ACTIVE_SCHEDULE_DECORATOR.test(line))
    .length;
}

const COMMENT_LINE = /^\s*(\/\/|\/\*|\*)/;
const ANY_DECORATOR = /^\s*@[A-Za-z_$]/;
const METHOD_SIGNATURE_START = /^\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*\(/;
/** The one accepted opening statement; the id must be a string literal. */
const PER_JOB_GATE_STATEMENT =
  /^if \(!isLegacyCronJobEnabled\('([a-z][a-z0-9_]*)'\)\) return;$/;

function isSkippableLine(line: string): boolean {
  return line.trim() === '' || COMMENT_LINE.test(line);
}

/** Advance past a decorator, tolerating multi-line args; returns the index after its closing line. */
function skipDecorator(lines: string[], start: number): number {
  let i = start;
  while (i < lines.length && !lines[i].includes(')')) i += 1;
  return i + 1;
}

interface ScheduleSite {
  readonly method: string;
  /** 1-based line of the decorator. */
  readonly line: number;
  /** The literal id of the opening per-job gate, or null when there is none. */
  readonly jobId: string | null;
}

/**
 * Structural scan of every ACTIVE @Cron/@Interval/@Timeout site: the
 * decorated method, and the job id when its first statement is exactly
 * `if (!isLegacyCronJobEnabled('<id>')) return;`. A gate mentioned only in a
 * comment, an inverted gate, a non-literal id or the bare global
 * `isLegacyCronEnabled()` gate has no id.
 */
function scanScheduleSites(src: string): ScheduleSite[] {
  const lines = src.split('\n');
  const sites: ScheduleSite[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!ACTIVE_SCHEDULE_DECORATOR.test(lines[i])) {
      i += 1;
      continue;
    }
    const siteLine = i + 1;
    i = skipDecorator(lines, i);
    // Skip stacked decorators and comments up to the method signature start.
    let methodName: string | undefined;
    while (i < lines.length) {
      const line = lines[i];
      if (isSkippableLine(line)) {
        i += 1;
        continue;
      }
      if (ANY_DECORATOR.test(line)) {
        i = skipDecorator(lines, i);
        continue;
      }
      methodName = METHOD_SIGNATURE_START.exec(line)?.[1];
      break;
    }
    if (methodName === undefined) {
      sites.push({ method: 'unknown', line: siteLine, jobId: null });
      continue;
    }
    // Tolerate multi-line signatures: scan to the line opening the body.
    while (i < lines.length && !lines[i].trimEnd().endsWith('{')) i += 1;
    i += 1;
    // The first statement of the decorated method must be exactly the gate.
    while (i < lines.length && isSkippableLine(lines[i])) i += 1;
    const gate = PER_JOB_GATE_STATEMENT.exec(lines[i]?.trim() ?? '');
    sites.push({
      method: methodName,
      line: siteLine,
      jobId: gate?.[1] ?? null,
    });
  }
  return sites;
}

/**
 * Returns `methodName@line` for every active schedule site whose decorated
 * method does NOT open with the per-job gate.
 */
export function findUngatedScheduleSites(src: string): string[] {
  return scanScheduleSites(src)
    .filter((site) => site.jobId === null)
    .map((site) => `${site.method}@${site.line}`);
}

const scheduledFiles = walk(SRC)
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
  .map((f) => ({
    rel: relative(SRC, f).replaceAll('\\', '/'),
    src: readFileSync(f, 'utf8'),
  }))
  .filter(({ src }) => activeScheduleSites(src) > 0);

describe('legacy-cron gate sweep (dual-stack scheduled-job ownership)', () => {
  it('finds the known scheduled-job files (sweep sanity)', () => {
    expect(scheduledFiles.length).toBeGreaterThanOrEqual(11);
  });

  it('every exempted file exists, is scheduled, and stays a dedicated single-site file', () => {
    // Guard the exemptions themselves: a renamed/deleted path must fail here
    // (not silently stop exempting), and an exempted file must never grow a
    // second scheduled site — the whole point of dedicating a file per
    // exemption is that an ungated money cron cannot hide behind it.
    for (const rel of [
      ...PER_REPLICA_CACHE_SCHEDULE_FILES,
      ...LIVENESS_WATCHDOG_SCHEDULE_FILES,
    ]) {
      const match = scheduledFiles.find((f) => f.rel === rel);
      expect(match).toBeDefined();
      expect(activeScheduleSites(match!.src)).toBe(1);
      // Exempt files own their gating story; importing the legacy gate there
      // would mean the exemption is hiding a gate that the sweep should see.
      // Match the import line only — their comments may (and do) NAME the gate
      // to explain why they are exempt.
      expect(match!.src).not.toMatch(/from '.*legacy-cron-gate'/);
    }
  });

  const legacyFiles = () =>
    scheduledFiles.filter(
      ({ rel }) =>
        !rel.startsWith(V2_EXEMPT_PREFIX) &&
        !PROVISIONAL_SCORE_OWNED_SCHEDULE_FILES.has(rel) &&
        !PER_REPLICA_CACHE_SCHEDULE_FILES.has(rel) &&
        !LIVENESS_WATCHDOG_SCHEDULE_FILES.has(rel),
    );

  it('every legacy scheduled handler opens with the per-job isLegacyCronJobEnabled(<id>) gate', () => {
    const offenders = legacyFiles().flatMap(({ rel, src }) =>
      findUngatedScheduleSites(src).map((site) => `${rel}#${site}`),
    );
    expect(offenders).toEqual([]);
  });

  /**
   * Migration program P1 step 4: the stable ids. Every legacy handler carries
   * exactly the id pinned for it, the ids are unique, and together they are
   * LEGACY_CRON_JOB_IDS, the set LEGACY_CRON_DISABLED_JOBS is checked against
   * at boot.
   */
  it('covers all 41 stable job ids, one per legacy handler, exactly as pinned', () => {
    const found = Object.fromEntries(
      legacyFiles().flatMap(({ rel, src }) =>
        scanScheduleSites(src).map((site) => [
          `${rel}#${site.method}`,
          site.jobId,
        ]),
      ),
    );
    expect(found).toEqual(LEGACY_CRON_JOB_SITES);

    const ids = Object.values(LEGACY_CRON_JOB_SITES);
    expect(ids).toHaveLength(41);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual([...LEGACY_CRON_JOB_IDS].sort());
  });

  describe('findUngatedScheduleSites parser', () => {
    it('given a properly gated site > then reports no offender', () => {
      const src = [
        'class Svc {',
        "  @Cron('0 0 * * *')",
        '  async nightly() {',
        "    if (!isLegacyCronJobEnabled('nightly_job')) return;",
        '    await this.run();',
        '  }',
        '}',
      ].join('\n');
      expect(findUngatedScheduleSites(src)).toEqual([]);
    });

    it('given only a comment mentioning the gate > then flags the site', () => {
      const src = [
        'class Svc {',
        "  @Cron('0 0 * * *')",
        '  async nightly() {',
        "    // TODO: wire isLegacyCronJobEnabled('nightly_job') here",
        '    await this.run();',
        '  }',
        '}',
      ].join('\n');
      expect(findUngatedScheduleSites(src)).toEqual(['nightly@2']);
    });

    it('given an inverted gate > then flags the site', () => {
      const src = [
        'class Svc {',
        "  @Cron('0 0 * * *')",
        '  async nightly() {',
        "    if (isLegacyCronJobEnabled('nightly_job')) return;",
        '    await this.run();',
        '  }',
        '}',
      ].join('\n');
      expect(findUngatedScheduleSites(src)).toEqual(['nightly@2']);
    });

    it.each([
      ['the bare global gate', '    if (!isLegacyCronEnabled()) return;'],
      ['a non-literal id', '    if (!isLegacyCronJobEnabled(JOB_ID)) return;'],
      [
        'a double-quoted id',
        '    if (!isLegacyCronJobEnabled("nightly_job")) return;',
      ],
    ])('given %s > then flags the site (no stable id)', (_label, gate) => {
      const src = [
        'class Svc {',
        "  @Cron('0 0 * * *')",
        '  async nightly() {',
        gate,
        '    await this.run();',
        '  }',
        '}',
      ].join('\n');
      expect(findUngatedScheduleSites(src)).toEqual(['nightly@2']);
    });

    it('given a commented-out decorator > then ignores the site', () => {
      const src = [
        'class Svc {',
        "  // @Cron('0 0 * * *')",
        '  async nightly() {',
        '    await this.run();',
        '  }',
        '}',
      ].join('\n');
      expect(findUngatedScheduleSites(src)).toEqual([]);
    });

    it('given one gated and one ungated site > then flags exactly the ungated one', () => {
      const src = [
        'class Svc {',
        "  @Cron('0 0 * * *')",
        '  async gatedJob() {',
        "    if (!isLegacyCronJobEnabled('gated_job')) return;",
        '    await this.a();',
        '  }',
        '',
        '  @Interval(60000)',
        '  async ungatedJob() {',
        '    await this.b();',
        '  }',
        '}',
      ].join('\n');
      expect(findUngatedScheduleSites(src)).toEqual(['ungatedJob@8']);
    });

    it('given multi-line decorator args and signatures > then still resolves the gate', () => {
      const src = [
        'class Svc {',
        "  @Cron('0 0 * * *', {",
        "    name: 'gated-job',",
        '  })',
        '  async gatedJob(',
        '    context: JobContext,',
        '  ): Promise<void> {',
        "    if (!isLegacyCronJobEnabled('gated_job')) return;",
        '    await this.a(context);',
        '  }',
        '',
        '  @Timeout(5_000, {',
        "    name: 'ungated-job',",
        '  })',
        '  async ungatedJob(',
        '    context: JobContext,',
        '  ): Promise<void> {',
        '    await this.b(context);',
        '  }',
        '}',
      ].join('\n');
      expect(findUngatedScheduleSites(src)).toEqual(['ungatedJob@12']);
    });
  });

  it('quest task-v2 jobs stay exempt from the legacy gate', () => {
    const v2Files = scheduledFiles.filter(({ rel }) =>
      rel.startsWith(V2_EXEMPT_PREFIX),
    );
    expect(v2Files.length).toBeGreaterThanOrEqual(2);
    for (const { src } of v2Files) {
      expect(src).not.toContain('legacy-cron-gate');
    }
  });

  it('only the named independently-owned provisional-score schedules stay exempt', () => {
    const independentlyOwned = scheduledFiles.filter(({ rel }) =>
      PROVISIONAL_SCORE_OWNED_SCHEDULE_FILES.has(rel),
    );
    expect(independentlyOwned.map(({ rel }) => rel).sort()).toEqual(
      [...PROVISIONAL_SCORE_OWNED_SCHEDULE_FILES].sort(),
    );
    for (const { src } of independentlyOwned) {
      expect(src).toContain('provisionalScoreMode()');
      expect(src).toContain('provisionalScoreConsumerEnabled()');
      expect(src).not.toContain('legacy-cron-gate');
    }
  });
});
