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
 * `REFERRAL_RECONCILE_APPLY=1` shows as `dry(invalid)` instead of passing for
 * a switch someone turned on. New keys are appended only: operators grep the
 * existing ones (`quest_v2=on`) as they stand.
 *
 * Two of those keys no longer have a variable behind them (#3101).
 * `referral_bonus=admin` says the bonus is switched on the admin Referral page
 * (stored in the database, so a boot line cannot know its value), and
 * `referral_view_tracking=on` says invitation tracking is always on. Both keep
 * their place so existing greps still find them.
 *
 * `paid_only_withdraw_from` (#3107) is the paid-only cut-over
 * as the withdraw gate reads it: the instant in UTC when on, `off` when unset
 * or blank, and `off(invalid)` for a value the gate cannot read (it stays off).
 * `bot_fx` and `bot_fx_key` (#3097, founder decision D7) are the Bank of
 * Thailand rate switch, as its literal-`1`-only gate reads it, and whether
 * `BOT_FX_API_KEY` is set (`set` or `missing`, never the value).
 * `reward_list` (#3504 S1) is the reward list switch together with the reward
 * record switch it needs, as its literal-`1`-only gate reads them; any other
 * set value shows `(invalid)`.
 * `reward_schedule` (#3504 S2) is the later-payout switch together with the
 * reward record switch, read the same way; to pay, the worker also needs
 * `legacy_crons=on` and the idempotency index.
 * `point_grant_schedule` (#4970 S2) is the switch for giving points later or
 * after approval, read the same way (literal `1` only; any other set value
 * shows `(invalid)`); the worker job also needs `legacy_crons=on`.
 *
 * The six money switches (#6356) are `legacy_crons`, `quest_v2`, `telegram`
 * (its poller variable), `withdrawals`, `withdrawal_requests` and
 * `withdrawal_settlements`. Each prints the state its gate resolves and adds
 * `(invalid)` when the variable is set to anything but `true` or `false`, so
 * `CRON_ENABLED=0` shows `legacy_crons=on(invalid)` instead of passing for a
 * switch that was turned off. Blank counts as a value here, not as unset. The
 * last key, `unset=`, lists the variable NAMES (never a value) of those six
 * that are absent, or `none`. The words match the read-only script of #6348:
 * unset, `true`, `false`, and anything else.
 *
 * The final key, `scheduler_lock=` (#6357), is the job-lock switch as its
 * literal-`1`-only gate reads it: `on`, `off`, or `off(invalid)` for any other
 * set value (the gate treats it as off). It says only that the switch is on,
 * not that this process holds the lock. It is not one of the six, so it never
 * appears under `unset=`.
 */
import { isBotFxEnabled } from '../fx/bot-fx-rates';
import { isTrackingLivenessProbesEnabled } from '../involve/involve-tracking-liveness-gate';
import { purchasePayoutRepairMode } from '../point/purchase-payout-repair';
import { referralReconcileMode } from '../user/referral-reconcile-gate';
import {
  REWARD_BATCH_ENABLED_ENV,
  isRewardListEnabled,
} from '../admin/rewards/reward-list-switch';
import {
  REWARD_SCHEDULE_ENABLED_ENV,
  isRewardScheduleEnabled,
} from '../admin/rewards/reward-schedule-switch';
import {
  ADMIN_POINT_GRANT_SCHEDULE_ENABLED_ENV,
  isAdminPointGrantScheduleEnabled,
} from '../point/admin-point-grant-schedule-switch';
import { resolvePaidOnlyWithdrawFrom } from './confirmed-conversion';
import {
  isLegacyCronConfigured,
  isSchedulerLockEnabled,
} from './legacy-cron-gate';
import { maintenanceWritesState } from './maintenance-gate';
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
 * `BOT_FX_ENABLED` spellings the gate and its docs name. Compared exactly, not
 * trimmed or lowercased, because the gate is exact: only the literal `1` is
 * on, so `true` or ` 1 ` must show as `off(invalid)`.
 */
const BOT_FX_SPELLINGS = ['1', '0'];
/** `REWARD_BATCH_ENABLED` spellings the gate names, compared exactly like `BOT_FX_SPELLINGS`. */
const REWARD_LIST_SPELLINGS = ['1', '0'];
/** `SCHEDULER_LOCK_ENABLED` spellings the gate names, compared exactly like `BOT_FX_SPELLINGS`. */
const SCHEDULER_LOCK_SPELLINGS = ['1', '0'];
/** `REWARD_SCHEDULE_ENABLED` spellings the gate names, compared exactly like `BOT_FX_SPELLINGS`. */
const REWARD_SCHEDULE_SPELLINGS = ['1', '0'];
/** `ADMIN_POINT_GRANT_SCHEDULE_ENABLED` spellings the gate names, compared exactly like `BOT_FX_SPELLINGS`. */
const POINT_GRANT_SCHEDULE_SPELLINGS = ['1', '0'];

/**
 * The six money switches and the variable behind each, in the order the keys
 * appear on the line. `unset=` lists the names of those absent from the env.
 */
const MONEY_SWITCH_VARIABLES = [
  'CRON_ENABLED',
  'QUEST_TASK_V2_ENABLED',
  'TELEGRAM_POLLER_ENABLED',
  'WITHDRAWALS_ENABLED',
  'WITHDRAWAL_REQUESTS_ENABLED',
  'WITHDRAWAL_SETTLEMENTS_ENABLED',
] as const;

/**
 * A money switch's resolved state, suffixed `(invalid)` when the variable is
 * set to anything but `true` or `false`, blank and whitespace included (unlike
 * `withValidity`, where blank passes for unset). `exact` is for the gates that
 * compare the literal string, where `FALSE` or ` false ` changes nothing and
 * must say so; the quest-v2 gate trims and lowercases, so it passes
 * `exact: false`. Absent means unset: no suffix, listed under `unset=`.
 */
function withSwitchValidity(
  state: string,
  raw: string | undefined,
  exact: boolean,
): string {
  if (raw === undefined) return state;
  const value = exact ? raw : raw.trim().toLowerCase();
  return BOOLEAN_SPELLINGS.includes(value) ? state : `${state}(invalid)`;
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
  // `isLegacyCronConfigured`, not the gate: the line says what is configured,
  // while the gate also asks the lock, which is not held yet at boot.
  const legacyCrons = isLegacyCronConfigured(env.CRON_ENABLED ?? '');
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
  // #3101 — fixed values, not variables: see the header. The bonus switch and
  // the emergency hold are both on the admin Referral page.
  const referralBonus = 'admin';
  const referralViewTracking = 'on';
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
  // #3107 D3: the injected env is passed whole, so ambient process.env is
  // never read for it. An unreadable value also logs the gate's own warning.
  const paidOnlyFrom = resolvePaidOnlyWithdrawFrom(env);
  const paidOnlyWithdrawFrom = paidOnlyFrom
    ? paidOnlyFrom.toISOString()
    : withValidity('off', env.PAID_ONLY_WITHDRAW_FROM, []);
  // #3097 (D7): the Bank of Thailand switch as its own gate reads it (the
  // injected env, never ambient process.env), and whether its key is present
  // by the same trimmed test fetchBotFxRates uses. Never the key itself.
  const botFxRaw = env.BOT_FX_ENABLED;
  const botFxState = onOff(isBotFxEnabled(env));
  const botFx =
    botFxRaw === undefined ||
    botFxRaw === '' ||
    BOT_FX_SPELLINGS.includes(botFxRaw)
      ? botFxState
      : `${botFxState}(invalid)`;
  const botFxKey = env.BOT_FX_API_KEY?.trim() ? 'set' : 'missing';
  // #3504 S1: from the injected env, never ambient process.env.
  const rewardListRaw = env[REWARD_BATCH_ENABLED_ENV];
  const rewardListState = onOff(isRewardListEnabled(env));
  const rewardList =
    rewardListRaw === undefined ||
    rewardListRaw === '' ||
    REWARD_LIST_SPELLINGS.includes(rewardListRaw)
      ? rewardListState
      : `${rewardListState}(invalid)`;
  // #3504 S2: from the injected env, never ambient process.env.
  const rewardScheduleRaw = env[REWARD_SCHEDULE_ENABLED_ENV];
  const rewardScheduleState = onOff(isRewardScheduleEnabled(env));
  const rewardSchedule =
    rewardScheduleRaw === undefined ||
    rewardScheduleRaw === '' ||
    REWARD_SCHEDULE_SPELLINGS.includes(rewardScheduleRaw)
      ? rewardScheduleState
      : `${rewardScheduleState}(invalid)`;

  const pointGrantScheduleRaw = env[ADMIN_POINT_GRANT_SCHEDULE_ENABLED_ENV];
  const pointGrantScheduleState = onOff(isAdminPointGrantScheduleEnabled(env));
  const pointGrantSchedule =
    pointGrantScheduleRaw === undefined ||
    pointGrantScheduleRaw === '' ||
    POINT_GRANT_SCHEDULE_SPELLINGS.includes(pointGrantScheduleRaw)
      ? pointGrantScheduleState
      : `${pointGrantScheduleState}(invalid)`;
  // Names only, never a value. Absent means not in the env at all; a blank
  // value is set, and shows as (invalid) on its own key instead.
  const unsetNames = MONEY_SWITCH_VARIABLES.filter(
    (name) => env[name] === undefined,
  );
  const unsetSwitches = unsetNames.length > 0 ? unsetNames.join(',') : 'none';
  const schedulerLockRaw = env.SCHEDULER_LOCK_ENABLED;
  // `?? ''`, never bare: an undefined argument reads ambient process.env.
  const schedulerLockState = onOff(
    isSchedulerLockEnabled(schedulerLockRaw ?? ''),
  );
  const schedulerLock =
    schedulerLockRaw === undefined ||
    schedulerLockRaw === '' ||
    SCHEDULER_LOCK_SPELLINGS.includes(schedulerLockRaw)
      ? schedulerLockState
      : `${schedulerLockState}(invalid)`;
  return (
    `scheduler-ownership legacy_crons=${withSwitchValidity(onOff(legacyCrons), env.CRON_ENABLED, true)} ` +
    `quest_v2=${withSwitchValidity(onOff(questV2), env.QUEST_TASK_V2_ENABLED, false)} ` +
    `quest_provisional=${questProvisionalMode} ` +
    `quest_provisional_consumer=${onOff(questProvisionalConsumer)} ` +
    `telegram=${withSwitchValidity(onOff(telegram), env.TELEGRAM_POLLER_ENABLED, true)} ` +
    `withdrawals=${withSwitchValidity(onOff(withdrawals), env.WITHDRAWALS_ENABLED, true)} ` +
    `withdrawal_requests=${withSwitchValidity(onOff(withdrawalRequests), env.WITHDRAWAL_REQUESTS_ENABLED, true)} ` +
    `withdrawal_settlements=${withSwitchValidity(onOff(withdrawalSettlements), env.WITHDRAWAL_SETTLEMENTS_ENABLED, true)} ` +
    `person_profile_sync=${onOff(personProfileSync)} ` +
    `revenuecat_refresh=${onOff(revenueCatRefresh)} ` +
    `tracking_liveness_probes=${onOff(isTrackingLivenessProbesEnabled(env.TRACKING_LIVENESS_PROBES_ENABLED))} ` +
    `referral_bonus=${referralBonus} ` +
    `referral_view_tracking=${referralViewTracking} ` +
    `referral_reconcile=${referralReconcile} ` +
    `purchase_payout_repair=${purchasePayoutRepair} ` +
    `paid_only_withdraw_from=${paidOnlyWithdrawFrom} ` +
    `bot_fx=${botFx} ` +
    `bot_fx_key=${botFxKey} ` +
    `reward_list=${rewardList} ` +
    `reward_schedule=${rewardSchedule} ` +
    `point_grant_schedule=${pointGrantSchedule} ` +
    `maintenance_writes=${maintenanceWritesState(env.MAINTENANCE_WRITES_FROZEN_ENABLED)} ` +
    `unset=${unsetSwitches} ` +
    `scheduler_lock=${schedulerLock}`
  );
}
