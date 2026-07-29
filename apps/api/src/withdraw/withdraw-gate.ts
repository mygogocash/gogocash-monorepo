import { ServiceUnavailableException } from '@nestjs/common';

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
