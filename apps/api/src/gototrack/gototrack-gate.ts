import { HttpException } from '@nestjs/common';

/**
 * Global GoGoTrack kill-switch, mirroring `withdraw-gate.ts`.
 *
 * Layer 1 of the kill-switch stack (see
 * `knowledge/delivery/kill-switches.md`). During Android e2e rollout the
 * detection and activation paths reach the paid Involve provider, so we
 * need an operator-controlled brake that pauses them with a clean 503
 * without touching the rest of the API.
 *
 * Canonical env var is `GOGOTRACK_ENABLED`. `GOTOTRACK_ENABLED` (legacy
 * typo — the module name still reads "gototrack") is honoured as an
 * alias so an operator who reads the module name and typos the variable
 * doesn't accidentally leave the gate open. Only the literal string
 * `'false'` disables (same exact-match idiom as WITHDRAWALS_ENABLED /
 * CRON_ENABLED / POSTHOG_ENABLED); primary wins over alias.
 */

/**
 * Stable error code the mobile client pins to for L2 self-disarm.
 * Do not rename without coordinating a client release — the app decides
 * whether to hide GoGoTrack surfaces based on this exact string.
 */
export const GOTOTRACK_DISABLED_CODE = 'GOTOTRACK_DISABLED';

const GOTOTRACK_DISABLED_MESSAGE =
  'GoGoTrack is temporarily paused. Please try again shortly.';

export function isGototrackEnabled(
  rawPrimary: string | undefined = process.env.GOGOTRACK_ENABLED,
  rawAlias: string | undefined = process.env.GOTOTRACK_ENABLED,
): boolean {
  if (rawPrimary !== undefined) {
    return rawPrimary !== 'false';
  }
  return rawAlias !== 'false';
}

export function assertGototrackEnabled(
  rawPrimary: string | undefined = process.env.GOGOTRACK_ENABLED,
  rawAlias: string | undefined = process.env.GOTOTRACK_ENABLED,
): void {
  if (!isGototrackEnabled(rawPrimary, rawAlias)) {
    // We need a stable `code` in the JSON body for the mobile client to
    // pin to, so this is HttpException(object, 503) rather than the
    // string-only ServiceUnavailableException.
    throw new HttpException(
      { message: GOTOTRACK_DISABLED_MESSAGE, code: GOTOTRACK_DISABLED_CODE },
      503,
    );
  }
}
