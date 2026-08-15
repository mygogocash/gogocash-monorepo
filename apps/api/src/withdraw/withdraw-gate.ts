import { ServiceUnavailableException } from '@nestjs/common';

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
