import { ServiceUnavailableException } from '@nestjs/common';

/**
 * Per-partner kill switch for ingest / postback quarantining.
 *
 * When a partner starts misbehaving (spammy postbacks, bad rank_bearing
 * attestations, a compromised credential) an operator flips a single env
 * var on the API and Phase 9's circuit breaker refuses to accept any
 * further events from that partner.
 *
 * The idiom is deliberately the same as `withdraw-gate.ts`
 * (`WITHDRAWALS_ENABLED`) and `posthog-gate` (`POSTHOG_ENABLED`): ONLY the
 * literal string `'false'` disables. Any other value — unset, `'FALSE'`,
 * `'0'`, ` false`, `'disabled'`, a typo — leaves the partner ENABLED.
 *
 * Why fail-open on typos: partner ingest is by definition ~untrusted
 * traffic. If a typo silently disabled every partner, we'd have blackhole
 * ingest on a deploy that shipped a stale value; if a typo silently
 * enabled a partner we meant to kill, we'd only find out via the greppable
 * `partner_circuit_breaker` log line that Phase 9 emits on every ingest
 * — which is louder than a silent 503. See the ADR on
 * https://github.com/mygogocash/gogocash-monorepo/issues/1060 for the
 * full rationale.
 *
 * Env name format: `PARTNER_<UPPERCASED_KEY>_ENABLED`, where any
 * non-alphanumeric character in the partner key becomes `_`. So
 * `minipay` → `PARTNER_MINIPAY_ENABLED`, `some-partner.v2` →
 * `PARTNER_SOME_PARTNER_V2_ENABLED`.
 */

const PARTNER_KEY_PATTERN = /[^a-z0-9]/gi;

/**
 * Derive the env var name that gates one partner. Exported so tests and
 * ops runbooks can compute it without duplicating the mangling rule.
 */
export function partnerKillSwitchEnvName(partnerKey: string): string {
  const trimmed = typeof partnerKey === 'string' ? partnerKey.trim() : '';
  if (!trimmed) {
    throw new Error('partnerKillSwitchEnvName requires a non-empty partnerKey');
  }
  const mangled = trimmed.replace(PARTNER_KEY_PATTERN, '_').toUpperCase();
  return `PARTNER_${mangled}_ENABLED`;
}

/**
 * Is this partner allowed to ingest right now?
 *
 * Reads from `process.env` by default; the second argument is a seam so
 * tests (and the circuit breaker service, in unit tests) can pass a
 * synthetic env map without mutating global state.
 */
export function isPartnerEnabled(
  partnerKey: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const varName = partnerKillSwitchEnvName(partnerKey);
  const raw = env[varName];
  return raw !== 'false';
}

/**
 * Throwing convenience wrapper for controller/service call sites that
 * want a clean 503 instead of building the message themselves. The
 * partner_key is included in the response so a customer-visible retry
 * screen can render "partner <key> is temporarily paused" without a
 * second API call.
 */
export function assertPartnerEnabled(
  partnerKey: string,
  env: Record<string, string | undefined> = process.env,
): void {
  if (!isPartnerEnabled(partnerKey, env)) {
    throw new ServiceUnavailableException(
      `Partner "${partnerKey}" is temporarily paused. Please try again shortly.`,
    );
  }
}
