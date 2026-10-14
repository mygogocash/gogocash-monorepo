/**
 * One-line summary of which single-owner resources THIS instance holds.
 *
 * Multiple API-image services share one database (beta/cutover stacks, and the
 * gogocash-worker service), and exactly one may own the legacy crons, quest-v2
 * jobs, and the Telegram poller at a time (withdrawals is the global
 * kill-switch state). Logged once at bootstrap (both dist/main and dist/worker)
 * so the single-owner audit is a log grep on each service instead of guesswork.
 *
 * The referral and purchase-payout keys at the end are the switches that decide
 * whether inviter cash moves (#2819). Each renders what its own runtime gate
 * resolves the value to — never the raw value — with `(invalid)` appended when
 * the value is not a spelling that gate or its docs name, so
 * `REFERRAL_BONUS_ENABLED=1` shows as `off(invalid)` instead of passing for a
 * switch someone turned on. New keys are appended only: operators grep the
 * existing ones (`quest_v2=on`) as they stand.
 *
 * `solana_sender` (contract v0 §9.6) is the env half of the Solana sender's
 * gates (§9 table), with `(invalid)` when either Solana switch holds a value
 * its exact-match gate does not name.
 *
 * The cutover tail (#3011, migration plan §9.3 and §9.4) follows it:
 * - `watchdog` is the scheduler heartbeat watchdog and healthy digest, which
 *   stop only on the literal `false`, so `FALSE` reads `on(invalid)`;
 * - `maintenance` is the maintenance guard, which starts only on the literal
 *   `1`, so `true` reads `off(invalid)`. The worker serves no requests, so
 *   there it reports the switch, not a running guard;
 * - `db_backend` is always `mongo`, because nothing reads `DB_BACKEND` yet;
 *   any other value, `postgres` included, reads `mongo(invalid)` until the
 *   flip wires it.
 * The freeze's PASS reads the all-off line (§9.3); the flip reads
 * `maintenance=` and `db_backend=` (§9.4 T+50).
 *
 * `legacy_cron_disabled` (migration program P1 step 4) is appended only when
 * LEGACY_CRON_DISABLED_JOBS is set: the sorted job ids it switches off, or
 * `none`, with `(invalid)` when an entry is not a disableable id. A service
 * that does not set it logs exactly the line it logged before.
 */
import { isTrackingLivenessProbesEnabled } from '../involve/involve-tracking-liveness-gate';
import { purchasePayoutRepairMode } from '../point/purchase-payout-repair';
import { isReferralBonusEnvEnabledLegacy } from '../point/referral-bonus';
import { referralReconcileMode } from '../user/referral-reconcile-gate';
import { isReferralViewTrackingEnabled } from '../user/referral-view-id';
import {
  describeLegacyCronDisabledJobs,
  isLegacyCronEnabled,
} from './legacy-cron-gate';
import { readMaintenanceMode } from './maintenance-mode';
import { isTelegramPollerEnabled } from './telegram-poller-gate';
import {
  isWithdrawalRequestsEnabled,
  isWithdrawalSettlementsEnabled,
  isWithdrawalsEnabled,
} from '../withdraw/withdraw-gate';

/** Spellings the opt-in `true`-only switches treat as deliberate. */
const BOOLEAN_SPELLINGS = ['true', 'false'];
/** `apply` writes; the other two are the names the code and docs give report mode. */
const PURCHASE_PAYOUT_REPAIR_SPELLINGS = ['apply', 'dry', 'report'];

/**
 * The Solana switches compare exactly (§7.5: the rail needs the literal
 * `'true'`, the sender stops only on the literal `'false'`), so unlike
 * `withValidity` this does not trim or lowercase: `TRUE` is a typo the gate
 * reads as unset. Blank counts as unset.
 */
function isExactSwitchSpelling(raw: string | undefined): boolean {
  return (
    raw === undefined || raw.trim() === '' || raw === 'true' || raw === 'false'
  );
}

/** The maintenance guard's exact spellings: `1` turns it on, `0` is off. */
function isMaintenanceSpelling(raw: string | undefined): boolean {
  return raw === undefined || raw.trim() === '' || raw === '1' || raw === '0';
}

/** `mongo` is the only backend there is until the flip wires DB_BACKEND. */
function isDbBackendSpelling(raw: string | undefined): boolean {
  return raw === undefined || raw.trim() === '' || raw === 'mongo';
}

/**
 * A resolved state, suffixed `(invalid)` when the raw value was set to
 * something the gate does not recognize. Blank counts as unset: every gate
 * here treats the two alike.
 */
function withValidity(
  state: string,
  raw: string | undefined,
  known: readonly string[],
): string {
  const normalized = raw?.trim().toLowerCase() ?? '';
  return normalized === '' || known.includes(normalized)
    ? state
    : `${state}(invalid)`;
}

export function describeSchedulerOwnership(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const onOff = (enabled: boolean) => (enabled ? 'on' : 'off');
  // `?? ''`, never bare: an undefined argument triggers the gate's default
  // parameter and reads ambient process.env, and the referral and repair modes
  // below are derived from this. Blank and absent both mean on.
  const legacyCrons = isLegacyCronEnabled(env.CRON_ENABLED ?? '');
  // Same semantics as quest-task-transaction.service.ts (trim + lowercase).
  const questV2 = env.QUEST_TASK_V2_ENABLED?.trim().toLowerCase() === 'true';
  const questProvisionalMode = ['shadow', 'live'].includes(
    env.QUEST_PROVISIONAL_SCORE_MODE?.trim().toLowerCase() ?? '',
  )
    ? env.QUEST_PROVISIONAL_SCORE_MODE!.trim().toLowerCase()
    : 'off';
  const questProvisionalConsumer =
    env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED?.trim().toLowerCase() ===
    'true';
  // Same gating as app.module.ts: real token (trimmed, not the PLACEHOLDER
  // sentinel) AND the poller not disabled via TELEGRAM_POLLER_ENABLED=false.
  // Pass the whole env object so an injected env stays authoritative — the
  // gate must not fall back to ambient process.env for omitted keys.
  const telegram = isTelegramPollerEnabled(env);
  const withdrawals = isWithdrawalsEnabled(env.WITHDRAWALS_ENABLED);
  const withdrawalRequests = isWithdrawalRequestsEnabled(
    env.WITHDRAWAL_REQUESTS_ENABLED,
    env.WITHDRAWALS_ENABLED,
  );
  const withdrawalSettlements = isWithdrawalSettlementsEnabled(
    env.WITHDRAWAL_SETTLEMENTS_ENABLED,
    env.WITHDRAWALS_ENABLED,
  );
  // Opt-in RFM/LTV person-profile job (Workstream E). Fail-closed: only
  // literal `true` enables it, and the cron itself still requires legacy crons.
  const personProfileSync =
    env.PERSON_PROFILE_SYNC_ENABLED?.trim().toLowerCase() === 'true';
  const revenueCatRefresh =
    legacyCrons &&
    ['1', 'true', 'yes'].includes(
      env.REVENUECAT_ENTITLEMENTS_ENABLED?.trim().toLowerCase() ?? '',
    );
  // #3101 — bonus on/off is admin DB (`referral_bonus_enabled`). The retired
  // Railway env is reported for ops visibility only and does not gate money.
  const referralBonusRaw = env.REFERRAL_BONUS_ENABLED;
  const referralBonus = withValidity(
    onOff(isReferralBonusEnvEnabledLegacy(referralBonusRaw ?? '')),
    referralBonusRaw,
    BOOLEAN_SPELLINGS,
  );
  // Invitation tracking is always on (#3101); env is ignored.
  const referralViewTrackingRaw = env.REFERRAL_VIEW_TRACKING_ENABLED;
  const referralViewTrackingOn = isReferralViewTrackingEnabled(
    referralViewTrackingRaw ?? '',
  );
  const referralViewTracking = withValidity(
    onOff(referralViewTrackingOn),
    referralViewTrackingRaw,
    BOOLEAN_SPELLINGS,
  );
  // The same off/dry/apply the nightly jobs compute, so a web stack with
  // CRON_ENABLED=false reports off even when the flag is set to write.
  const referralReconcile = withValidity(
    referralReconcileMode({
      apply: env.REFERRAL_RECONCILE_APPLY,
      cronEnabled: legacyCrons,
    }),
    env.REFERRAL_RECONCILE_APPLY,
    BOOLEAN_SPELLINGS,
  );
  const purchasePayoutRepair = withValidity(
    purchasePayoutRepairMode({
      cronEnabled: legacyCrons,
      repair: env.PURCHASE_PAYOUT_REPAIR,
    }),
    env.PURCHASE_PAYOUT_REPAIR,
    PURCHASE_PAYOUT_REPAIR_SPELLINGS,
  );
  // Contract v0 §9.6 and the §9 sender gates that live in env: the loop runs
  // only on the CRON owner, needs the opt-in rail switch, stops on the opt-out
  // sender switch, and needs settlements (and so the master). The latch,
  // config, attestation, genesis, signer and watcher heartbeat are runtime
  // reads; the rail's own `solana-withdraw` boot line covers config and signer.
  // `?? ''` on the settlement switches, unlike `withdrawalSettlements` above:
  // an undefined argument would make the gate read ambient process.env.
  const solanaSenderState = onOff(
    legacyCrons &&
      env.SOLANA_WITHDRAW_ENABLED === 'true' &&
      env.SOLANA_WITHDRAW_SENDER_ENABLED !== 'false' &&
      isWithdrawalSettlementsEnabled(
        env.WITHDRAWAL_SETTLEMENTS_ENABLED ?? '',
        env.WITHDRAWALS_ENABLED ?? '',
      ),
  );
  const solanaSender =
    isExactSwitchSpelling(env.SOLANA_WITHDRAW_ENABLED) &&
    isExactSwitchSpelling(env.SOLANA_WITHDRAW_SENDER_ENABLED)
      ? solanaSenderState
      : `${solanaSenderState}(invalid)`;
  // The cutover tail. Each reads only the injected env and renders the state
  // its gate resolves to, with `(invalid)` for a spelling the gate ignores.
  const watchdogRaw = env.SCHEDULER_WATCHDOG_ENABLED;
  const watchdogState = onOff(watchdogRaw !== 'false');
  const watchdog = isExactSwitchSpelling(watchdogRaw)
    ? watchdogState
    : `${watchdogState}(invalid)`;
  const maintenanceRaw = env.MAINTENANCE_MODE_ENABLED;
  const maintenanceState = onOff(readMaintenanceMode(env).enabled);
  const maintenance = isMaintenanceSpelling(maintenanceRaw)
    ? maintenanceState
    : `${maintenanceState}(invalid)`;
  const dbBackend = isDbBackendSpelling(env.DB_BACKEND)
    ? 'mongo'
    : 'mongo(invalid)';
  const legacyCronDisabled = describeLegacyCronDisabledJobs(env);
  return (
    `scheduler-ownership legacy_crons=${onOff(legacyCrons)} ` +
    `quest_v2=${onOff(questV2)} ` +
    `quest_provisional=${questProvisionalMode} ` +
    `quest_provisional_consumer=${onOff(questProvisionalConsumer)} ` +
    `telegram=${onOff(telegram)} ` +
    `withdrawals=${onOff(withdrawals)} ` +
    `withdrawal_requests=${onOff(withdrawalRequests)} ` +
    `withdrawal_settlements=${onOff(withdrawalSettlements)} ` +
    `person_profile_sync=${onOff(personProfileSync)} ` +
    `revenuecat_refresh=${onOff(revenueCatRefresh)} ` +
    `tracking_liveness_probes=${onOff(isTrackingLivenessProbesEnabled(env.TRACKING_LIVENESS_PROBES_ENABLED ?? ''))} ` +
    `referral_bonus=${referralBonus} ` +
    `referral_view_tracking=${referralViewTracking} ` +
    `referral_reconcile=${referralReconcile} ` +
    `purchase_payout_repair=${purchasePayoutRepair} ` +
    `solana_sender=${solanaSender} ` +
    `watchdog=${watchdog} ` +
    `maintenance=${maintenance} ` +
    `db_backend=${dbBackend}` +
    (legacyCronDisabled === undefined
      ? ''
      : ` legacy_cron_disabled=${legacyCronDisabled}`)
  );
}
