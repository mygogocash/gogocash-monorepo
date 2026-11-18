import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  isMarketWithdrawalEnabled,
  type CountryRecord,
  type MarketAvailability,
  type PayoutRail,
  isPayoutRailAllowedForMarket,
  parseIso2,
  SEEDED_COUNTRIES,
} from '@gogocash/contracts';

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

/**
 * #6758: a scheduled job read the master brake (`WITHDRAWALS_ENABLED=false`)
 * in its own process and stopped. Thrown inside an item's transaction, it
 * aborts that transaction, so the item commits nothing. The jobs catch it to
 * end their run with one warning line. No route throws it, so it never
 * becomes an HTTP answer.
 */
export class WithdrawalsBrakeError extends Error {
  constructor() {
    super('WITHDRAWALS_ENABLED=false');
    this.name = 'WithdrawalsBrakeError';
  }
}

/**
 * #6758: the master brake as a scheduled job reads it, before each item and
 * again as the last step of an item's transaction. Same rule as
 * `isWithdrawalsEnabled`: only the literal `false` stops the job, and unset
 * or any other value lets it run as before. Each process reads its own
 * environment, so the worker's jobs stop only when the worker carries the
 * variable too (docs/railway-env-matrix.md).
 */
export function assertWithdrawalsEnabledForJob(
  raw: string | undefined = process.env.WITHDRAWALS_ENABLED,
): void {
  if (!isWithdrawalsEnabled(raw)) throw new WithdrawalsBrakeError();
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
 * switches: the master and global request switches always win, then the
 * market's own recorded state can pause one market's intake without touching
 * the rest. An unknown or absent market falls back to the global posture only.
 *
 * `availability` is the resolved `market_availability` state, and it is a
 * REQUIRED parameter rather than something this module reads for itself. Both
 * per-market dimensions used to be environment variables — `LAUNCHED_MARKETS`
 * (#1922) and `WITHDRAWAL_REQUESTS_ENABLED_<MARKET>` (#1923) — which made them
 * operator-only and unreachable from the admin panel. Mongo is the source of
 * truth now, so the value has to be read asynchronously by a caller that has
 * a service to read it with.
 *
 * Two properties follow from taking it as a parameter, and both are the point:
 *
 * - This module stays pure and synchronous. It needs no Nest injection, and
 *   every one of its rules remains testable by passing a literal.
 * - Fail-CLOSED is structural rather than remembered. `getAvailability()`
 *   deliberately does not catch, and there is no default here to fall back
 *   onto, so a Mongo failure propagates out of the request before this
 *   function is ever reached and intake is refused. Unknown state is not open
 *   state — a permissive default would turn a database blip into an unbraked
 *   payout window. Never give this parameter a default, and never wrap the
 *   read in a `catch` that supplies one.
 *
 * `isMarketWithdrawalEnabled` applies both dimensions together: launch is
 * opt-IN (a market nobody has opened refuses intake, because the worse failure
 * there is an unproven USD/stablecoin lane being reachable) and the brake is
 * opt-OUT (a live market keeps paying unless someone explicitly pauses it).
 * The home market is always launched, so this can never pause TH, and accounts
 * carrying no market at all took the branch above and are unaffected.
 */
export function isWithdrawalRequestsEnabledForMarket(
  market: string | undefined | null,
  availability: MarketAvailability,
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
  return isMarketWithdrawalOpen(market, availability);
}

export function assertWithdrawalRequestsEnabledForMarket(
  market: string | undefined | null,
  availability: MarketAvailability,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!isWithdrawalRequestsEnabledForMarket(market, availability, env)) {
    throw new ServiceUnavailableException(
      'Withdrawal requests are temporarily paused. Please try again shortly.',
    );
  }
}

/**
 * The market's own launch and brake state, without the global request switch
 * that `isWithdrawalRequestsEnabledForMarket` layers on top. Signature
 * issuance (`getSign`) needs exactly this: the runbook keeps it under the
 * settlement switch rather than WITHDRAWAL_REQUESTS_ENABLED, but a closed or
 * braked market must still refuse it. An absent or malformed market is
 * unaffected, as above.
 */
export function isMarketWithdrawalOpen(
  market: string | undefined | null,
  availability: MarketAvailability,
): boolean {
  const marketCode = market?.trim().toUpperCase();
  if (!marketCode || !/^[A-Z]{2}$/.test(marketCode)) {
    return true;
  }
  return isMarketWithdrawalEnabled(availability, marketCode);
}

export function assertMarketWithdrawalOpen(
  market: string | undefined | null,
  availability: MarketAvailability,
): void {
  if (!isMarketWithdrawalOpen(market, availability)) {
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
 * An absent or malformed market resolves to the default (Thai) rails, which
 * keeps every pre-market Thai account on the rails it has always used. A
 * valid unknown ISO-2 is fail-closed: no rails, never Thailand's bank.
 * Pass the runtime registry so Create country can actually open crypto
 * (or any compiled rail) for a new ISO-2.
 */
export function assertPayoutRailAllowedForMarket(
  market: string | undefined | null,
  rail: PayoutRail,
  countries: readonly CountryRecord[] = SEEDED_COUNTRIES,
): void {
  if (isPayoutRailAllowedForMarket(market ?? undefined, rail, countries)) {
    return;
  }
  throw new BadRequestException(
    `This payout method is not available in your market (${parseIso2(market) ?? 'unknown'}). Withdraw to a stablecoin wallet address instead.`,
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
