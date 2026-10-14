/**
 * Gate for LEGACY in-process scheduled jobs (@Cron/@Interval/@Timeout).
 *
 * During the Railway beta/cutover two API instances share one database and
 * these jobs have no distributed lock, so exactly one stack may run them:
 * the other sets CRON_ENABLED=false. Only the literal string 'false'
 * disables (same exact-match idiom as POSTHOG_ENABLED).
 *
 * Every scheduled handler opens with the per-job form below,
 * `if (!isLegacyCronJobEnabled('<stable id>')) return;`, which also honours
 * LEGACY_CRON_DISABLED_JOBS (migration program P1 step 4).
 *
 * Quest task-v2 jobs must NOT use this gate — they are governed solely by
 * QUEST_TASK_V2_ENABLED and owned by whichever stack has v2 enabled. The
 * legacy-cron-gate.sweep spec enforces both sides of this split.
 */
export function isLegacyCronEnabled(
  raw: string | undefined = process.env.CRON_ENABLED,
): boolean {
  return raw !== 'false';
}

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The stable id of every legacy scheduled job (migration program P1 step 4),
 * one per handler; legacy-cron-gate.sweep.spec.ts pins which handler carries
 * which id. An id is what an operator types into LEGACY_CRON_DISABLED_JOBS, so
 * it never changes when its handler is renamed or moved.
 */
export const LEGACY_CRON_JOB_IDS = [
  'account_deletion_purge',
  'affiliate_offer_sync_monthly',
  'analytics_outbox_drain',
  'campaign_outbox_drain',
  'channel_usage_snapshot',
  'daily_points',
  'expo_receipt_reconcile',
  'gogopass_reconciliation',
  'gogopass_trial_reminder',
  'involve_notice_silence',
  'monthly_ranking_payout',
  'multi_link_rate_refresh',
  'on_hold_conversion_digest',
  'ops_daily_report',
  'overdue_confirmation',
  'pdpa_export_retention',
  'person_profile_sync',
  'policy_aggregate_cleanup_retry',
  'policy_media_expired_commands',
  'policy_media_replacement_cleanup',
  'posthog_person_deletion',
  'purchase_pull',
  'purchase_reconciliation',
  'push_outbox_drain',
  'quest_auto_close',
  'quest_media_cleanup_retry',
  'quest_media_expired_commands',
  'quest_media_replacement_cleanup',
  'referral_reconcile',
  'revenuecat_entitlement_refresh',
  'scheduler_heartbeat',
  'spend_import_drain',
  'stuck_mint_reservation',
  'stuck_reservation_autoclear',
  'support_retention',
  'taps_vs_conversions_weekly',
  'tracking_liveness_drain',
  'untagged_orders_weekly',
  'withdraw_sla_reminder',
  'xtra_daily_campaigns',
  'xtra_nightly_shopee',
] as const;

export type LegacyCronJobId = (typeof LEGACY_CRON_JOB_IDS)[number];

const KNOWN_JOB_IDS: ReadonlySet<string> = new Set(LEGACY_CRON_JOB_IDS);

/**
 * Ids that LEGACY_CRON_DISABLED_JOBS may not name. The heartbeat attests that
 * this process owns the legacy crons; switching it off alone would page
 * "owner dead" while the jobs keep running. CRON_ENABLED=false stops it with
 * everything else.
 */
const NEVER_DISABLED_PER_JOB: ReadonlySet<LegacyCronJobId> = new Set([
  'scheduler_heartbeat',
]);

export interface LegacyCronDisabledJobs {
  /** Known ids switched off, deduplicated. */
  readonly disabled: ReadonlySet<LegacyCronJobId>;
  /** Entries that are not a job id (exact, case-sensitive match). */
  readonly unknown: readonly string[];
  /** Known ids that may not be switched off per job. */
  readonly refused: readonly string[];
}

/**
 * LEGACY_CRON_DISABLED_JOBS: a comma-separated list of stable job ids.
 * Entries are trimmed, blank entries ignored, and ids matched exactly.
 */
export function parseLegacyCronDisabledJobs(
  raw: string | undefined,
): LegacyCronDisabledJobs {
  const disabled = new Set<LegacyCronJobId>();
  const unknown: string[] = [];
  const refused: string[] = [];
  for (const entry of (raw ?? '').split(',')) {
    const id = entry.trim();
    if (!id) continue;
    if (!KNOWN_JOB_IDS.has(id)) {
      if (!unknown.includes(id)) unknown.push(id);
    } else if (NEVER_DISABLED_PER_JOB.has(id as LegacyCronJobId)) {
      if (!refused.includes(id)) refused.push(id);
    } else {
      disabled.add(id as LegacyCronJobId);
    }
  }
  return { disabled, unknown, refused };
}

/**
 * The per-job gate every legacy scheduled handler opens with: on while the
 * legacy crons are (CRON_ENABLED is not the literal 'false') and the job is
 * not listed in LEGACY_CRON_DISABLED_JOBS. With the list unset this is
 * exactly isLegacyCronEnabled(). Reads only the injected env: an omitted
 * CRON_ENABLED never falls back to the ambient process env.
 */
export function isLegacyCronJobEnabled(
  jobId: LegacyCronJobId,
  env: Env = process.env,
): boolean {
  return (
    isLegacyCronEnabled(env.CRON_ENABLED ?? '') &&
    !parseLegacyCronDisabledJobs(env.LEGACY_CRON_DISABLED_JOBS).disabled.has(
      jobId,
    )
  );
}

const ID_SHAPED = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * Boot check for both entry points: refuse to start when
 * LEGACY_CRON_DISABLED_JOBS names something that is not a job id (a typo
 * would leave the job it meant running beside its new owner) or names the
 * heartbeat. Inert while the variable is unset. Echoes an entry only when it
 * is id-shaped, so a value pasted into the wrong variable is never logged.
 */
export function assertLegacyCronDisabledJobs(env: Env = process.env): void {
  const { unknown, refused } = parseLegacyCronDisabledJobs(
    env.LEGACY_CRON_DISABLED_JOBS,
  );
  const problems: string[] = [];
  const shaped = unknown.filter((entry) => ID_SHAPED.test(entry));
  if (shaped.length > 0) {
    problems.push(`unknown job id(s) ${shaped.join(', ')}`);
  }
  const unshaped = unknown.length - shaped.length;
  if (unshaped > 0) {
    problems.push(
      `${unshaped} ${unshaped === 1 ? 'entry that is not a job id' : 'entries that are not job ids'}`,
    );
  }
  if (refused.length > 0) {
    problems.push(
      `${refused.join(', ')} cannot be disabled per job (use CRON_ENABLED=false)`,
    );
  }
  if (problems.length > 0) {
    throw new Error(
      `Refusing to start: LEGACY_CRON_DISABLED_JOBS has ${problems.join('; ')}.`,
    );
  }
}

/**
 * The boot-line value for LEGACY_CRON_DISABLED_JOBS: undefined when unset or
 * blank (no key at all), else the sorted disabled ids or `none`, with
 * `(invalid)` when any entry is unknown or refused. Never echoes an entry.
 */
export function describeLegacyCronDisabledJobs(
  env: Env = process.env,
): string | undefined {
  const raw = env.LEGACY_CRON_DISABLED_JOBS;
  if (raw === undefined || raw.split(',').every((entry) => !entry.trim())) {
    return undefined;
  }
  const { disabled, unknown, refused } = parseLegacyCronDisabledJobs(raw);
  const value = disabled.size > 0 ? [...disabled].sort().join(',') : 'none';
  return unknown.length > 0 || refused.length > 0 ? `${value}(invalid)` : value;
}
