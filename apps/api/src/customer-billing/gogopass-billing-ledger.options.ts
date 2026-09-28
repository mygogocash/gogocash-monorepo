/**
 * Flags for the GoGoPass billing ledger and daily reconciliation.
 *
 * Both default OFF and fail closed: only an exact, documented spelling turns
 * either on, so a typo leaves the feature off rather than half on.
 *
 * - GOGOPASS_BILLING_LEDGER_ENABLED: `true` (or `shadow`) records every
 *   verified RevenueCat billing event in `gogopass_billing_events`. Shadow is
 *   the only mode: a ledger failure never fails a webhook and never changes an
 *   entitlement.
 * - GOGOPASS_RECONCILIATION_ENABLED: `true` runs the daily reconciliation on
 *   the single legacy-cron owner (CRON_ENABLED), and only while RevenueCat
 *   entitlements are enabled.
 */
export type GoGoPassBillingLedgerOptions = {
  ledgerMode: 'off' | 'shadow';
  reconciliationEnabled: boolean;
};

export const GOGOPASS_BILLING_LEDGER_OPTIONS = Symbol(
  'GOGOPASS_BILLING_LEDGER_OPTIONS',
);

const ENABLED_SPELLINGS = ['1', 'true', 'yes'];

function normalized(
  env: Record<string, string | undefined>,
  name: string,
): string {
  return env[name]?.trim().toLowerCase() ?? '';
}

export function createGoGoPassBillingLedgerOptions(
  env: Record<string, string | undefined> = process.env,
): GoGoPassBillingLedgerOptions {
  const ledger = normalized(env, 'GOGOPASS_BILLING_LEDGER_ENABLED');
  return {
    ledgerMode:
      ENABLED_SPELLINGS.includes(ledger) || ledger === 'shadow'
        ? 'shadow'
        : 'off',
    reconciliationEnabled: ENABLED_SPELLINGS.includes(
      normalized(env, 'GOGOPASS_RECONCILIATION_ENABLED'),
    ),
  };
}
