import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  type PayoutRail,
  isPayoutRailAllowedForMarket,
  toWithdrawMarket,
} from '@gogocash/contracts';

import { isLaunchedMarket } from 'src/utils/market';

const PRODUCTION_CLOSED_MODE = 'true';
const PRODUCTION_CLOSED_MODE_DISABLED = 'false';

/**
 * Global withdrawal kill-switch for cutover/maintenance windows.
 *
 * WITHDRAWALS_ENABLED=false is the master emergency brake and overrides the
 * request/settlement switches below. The split switches let operators keep
 * customer requests queued while preventing every action that can acknowledge
 * or execute settlement during a closed-test incident.
 * Only the literal string 'false' disables (same exact-match idiom as
 * CRON_ENABLED / POSTHOG_ENABLED) so a dropped or typo'd variable can
 * never silently pause real payouts.
 */
export function isWithdrawalsEnabled(
  raw: string | undefined = process.env.WITHDRAWALS_ENABLED,
): boolean {
  return raw !== 'false';
}

export function assertWithdrawalsEnabled(
  raw: string | undefined = process.env.WITHDRAWALS_ENABLED,
): void {
  if (!isWithdrawalsEnabled(raw)) {
    throw new ServiceUnavailableException(
      'Withdrawals are temporarily paused. Please try again shortly.',
    );
  }
}

export function isWithdrawalRequestsEnabled(
  raw: string | undefined = process.env.WITHDRAWAL_REQUESTS_ENABLED,
  masterRaw: string | undefined = process.env.WITHDRAWALS_ENABLED,
): boolean {
  return isWithdrawalsEnabled(masterRaw) && raw !== 'false';
}

export function assertWithdrawalRequestsEnabled(
  raw: string | undefined = process.env.WITHDRAWAL_REQUESTS_ENABLED,
  masterRaw: string | undefined = process.env.WITHDRAWALS_ENABLED,
): void {
  if (!isWithdrawalRequestsEnabled(raw, masterRaw)) {
    throw new ServiceUnavailableException(
      'Withdrawal requests are temporarily paused. Please try again shortly.',
    );
  }
}

/**
 * Per-market request switch (M1, SEA expansion), layered UNDER the global
 * switches: the master and global request switches always win, then
 * `WITHDRAWAL_REQUESTS_ENABLED_<MARKET>` (e.g. `_VN`) can pause one market's
 * intake without touching the rest. Same literal-'false' idiom — an unset
 * per-market variable never pauses payouts, and an unknown/absent market
 * falls back to the global posture only.
 */
export function isWithdrawalRequestsEnabledForMarket(
  market: string | undefined | null,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (
    !isWithdrawalRequestsEnabled(
      env.WITHDRAWAL_REQUESTS_ENABLED,
      env.WITHDRAWALS_ENABLED,
    )
  ) {
    return false;
  }
  const marketCode = market?.trim().toUpperCase();
  if (!marketCode || !/^[A-Z]{2}$/.test(marketCode)) {
    return true;
  }
  // #1923: launch is the one dimension that is opt-IN. The literal-'false'
  // idiom below is right for a live market — a dropped or typo'd variable must
  // never silently pause real payouts — but that reasoning inverts for a market
  // nobody has opened, where the worse failure is an unproven USD/stablecoin
  // lane being reachable. Markets absent from LAUNCHED_MARKETS refuse intake;
  // the home market is always launched, so this can never pause TH. Accounts
  // with no market at all took the branch above and are unaffected.
  if (!isLaunchedMarket(marketCode, env)) {
    return false;
  }
  return env[`WITHDRAWAL_REQUESTS_ENABLED_${marketCode}`] !== 'false';
}

export function assertWithdrawalRequestsEnabledForMarket(
  market: string | undefined | null,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!isWithdrawalRequestsEnabledForMarket(market, env)) {
    throw new ServiceUnavailableException(
      'Withdrawal requests are temporarily paused. Please try again shortly.',
    );
  }
}

/**
 * Reject a payout rail the requesting member's market cannot settle (#1906).
 *
 * This is a POLICY block, not a maintenance pause: a Thai bank transfer or
 * PromptPay payout settles from a Thai operator account and can never pay a
 * VN/PH/LA member, so the answer does not change by retrying. It therefore
 * throws `BadRequestException`, not the `ServiceUnavailableException` the
 * kill-switch valves above use — reusing the "temporarily paused" copy would
 * promise a recovery that will not come.
 *
 * The rail table lives in `@gogocash/contracts` and is the same one the
 * customer app's `resolvePayoutMethodTabs` reads, so the tab the client offers
 * and the rail this server accepts cannot drift. The client gate is
 * presentation only — installed older binaries still POST bank transfers, and
 * this is what actually stops them.
 *
 * An absent or unrecognised market resolves to the default market, which keeps
 * every pre-market Thai account on the rails it has always used.
 */
export function assertPayoutRailAllowedForMarket(
  market: string | undefined | null,
  rail: PayoutRail,
): void {
  if (isPayoutRailAllowedForMarket(market ?? undefined, rail)) {
    return;
  }
  throw new BadRequestException(
    `This payout method is not available in your market (${toWithdrawMarket(
      market ?? undefined,
    )}). Withdraw to a stablecoin wallet address instead.`,
  );
}

export function isWithdrawalSettlementsEnabled(
  raw: string | undefined = process.env.WITHDRAWAL_SETTLEMENTS_ENABLED,
  masterRaw: string | undefined = process.env.WITHDRAWALS_ENABLED,
): boolean {
  return isWithdrawalsEnabled(masterRaw) && raw !== 'false';
}

export function assertWithdrawalSettlementsEnabled(
  raw: string | undefined = process.env.WITHDRAWAL_SETTLEMENTS_ENABLED,
  masterRaw: string | undefined = process.env.WITHDRAWALS_ENABLED,
): void {
  if (!isWithdrawalSettlementsEnabled(raw, masterRaw)) {
    throw new ServiceUnavailableException(
      'Withdrawal settlement is temporarily paused. Please try again shortly.',
    );
  }
}

/**
 * Closed-store testing must never share the normal default-enabled settlement
 * posture. Fail API startup unless all three controls are explicit and exact:
 * requests remain available for acceptance testing while settlement is paused.
 *
 * This intentionally does not change the established production defaults when
 * PRODUCTION_CLOSED_TEST_MODE is absent. It is a deployment-mode invariant,
 * not a replacement for the per-operation withdrawal assertions above.
 */
export function assertProductionClosedWithdrawalContainment(
  env: NodeJS.ProcessEnv = process.env,
): void {
  const mode = env.PRODUCTION_CLOSED_TEST_MODE;
  if (mode === undefined || mode === PRODUCTION_CLOSED_MODE_DISABLED) {
    return;
  }
  if (mode !== PRODUCTION_CLOSED_MODE) {
    throw new Error(
      'PRODUCTION_CLOSED_TEST_MODE must equal the literal true or false',
    );
  }

  const required: string[] = [];

  if (env.WITHDRAWALS_ENABLED !== 'true') {
    required.push('WITHDRAWALS_ENABLED=true');
  }
  if (env.WITHDRAWAL_REQUESTS_ENABLED !== 'true') {
    required.push('WITHDRAWAL_REQUESTS_ENABLED=true');
  }
  if (env.WITHDRAWAL_SETTLEMENTS_ENABLED !== 'false') {
    required.push('WITHDRAWAL_SETTLEMENTS_ENABLED=false');
  }

  if (required.length > 0) {
    throw new Error(
      `PRODUCTION_CLOSED_TEST_MODE requires ${required.join(', ')}`,
    );
  }
}
