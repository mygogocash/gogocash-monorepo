import { readPlayIntegrityServiceAccount } from './play-integrity-credentials';
import {
  PLAY_INTEGRITY_RECORD_ONLY_SIGNALS,
  isPlayIntegrityRiskSignal,
  type PlayIntegrityRiskSignal,
} from './play-integrity-verdict';

/**
 * Rollout switch for Play Integrity on the withdraw money routes.
 *
 * DEFAULT OFF, and every step up is explicit:
 *   off      — the guard returns true before touching the database or Google;
 *              the challenge route answers `{ enabled: false }`.
 *   shadow   — verify and record every attempt, block nothing. An outage, a
 *              bad verdict and a missing token are all allowed.
 *   enforce  — a presented token that fails a hard check is refused (403). A
 *              request with no token, and a Google outage, are still allowed:
 *              web, iOS, MiniPay and older Android builds send no token.
 *   require  — as enforce, and a missing token is refused (403) unless the
 *              route is marked tokenOptional; an outage is a 503.
 *
 * Read per request (not cached) so the Railway variable is the brake: flipping
 * it back to `off` takes effect on the next request after the restart.
 *
 * An unrecognized value falls back to SHADOW, not off: a typo such as
 * `enfroce` then still shows up as verdict rows and in the boot line as
 * `config=unrecognized`, instead of silently doing nothing — and shadow can
 * never block a withdrawal.
 */
export type PlayIntegrityMode = 'off' | 'shadow' | 'enforce' | 'require';

const KNOWN_PLAY_INTEGRITY_MODES: readonly PlayIntegrityMode[] = [
  'off',
  'shadow',
  'enforce',
  'require',
];

/**
 * base64url (unpadded) of the Play App Signing certificate SHA-256
 * 50:ED:E1:75:…:43:C9, the same certificate published in
 * apps/app/well-known/assetlinks.production.json. Confirm against the first real
 * verdict before enforcing; PLAY_INTEGRITY_CERT_SHA256 overrides it.
 */
export const PLAY_INTEGRITY_DEFAULT_CERT_DIGESTS: readonly string[] = [
  'UO3hdXp6LjuvotRfjTEuEkdChOWNPWkQnOZuJisJQ8k',
];

const DEFAULT_DECODE_TIMEOUT_MS = 5_000;
const MIN_DECODE_TIMEOUT_MS = 1_000;
const MAX_DECODE_TIMEOUT_MS = 15_000;

export function resolvePlayIntegrityMode(
  raw: string | undefined = process.env.PLAY_INTEGRITY_MODE,
): PlayIntegrityMode {
  const normalized = raw?.trim().toLowerCase() ?? '';
  if (normalized === '') return 'off';
  return (KNOWN_PLAY_INTEGRITY_MODES as readonly string[]).includes(normalized)
    ? (normalized as PlayIntegrityMode)
    : 'shadow';
}

/**
 * Boot-time audit line, in the payout-validation style: `config` classifies
 * the raw value instead of echoing it, and `decoder` says whether a usable
 * service-account key is present without saying anything about it.
 */
export function describePlayIntegrityMode(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const raw = env.PLAY_INTEGRITY_MODE;
  // `raw ?? ''`, never bare `raw`: undefined would trigger the default
  // parameter and read ambient process.env instead of the injected env.
  const mode = resolvePlayIntegrityMode(raw ?? '');
  const normalized = raw?.trim().toLowerCase();
  const config =
    normalized === undefined
      ? 'unset'
      : normalized === ''
        ? 'empty'
        : (KNOWN_PLAY_INTEGRITY_MODES as readonly string[]).includes(normalized)
          ? 'known'
          : 'unrecognized';
  const decoder = readPlayIntegrityServiceAccount(env).ok
    ? 'configured'
    : 'unconfigured';
  return `play-integrity mode=${mode} config=${config} decoder=${decoder}`;
}

/**
 * The misconfiguration worth an error line at boot: a mode that can block, with
 * no way to verify a token. Every presented token is then recorded as an
 * outage — allowed in enforce, a 503 in require. Deliberately NOT a startup
 * throw: refusing to boot would take every other route down with it.
 */
export function playIntegrityDecoderAlarm(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const mode = resolvePlayIntegrityMode(env.PLAY_INTEGRITY_MODE ?? '');
  if (mode !== 'enforce' && mode !== 'require') return undefined;
  if (readPlayIntegrityServiceAccount(env).ok) return undefined;
  return `play-integrity decoder unconfigured while mode=${mode}: presented tokens cannot be verified and are recorded as outages`;
}

/**
 * Risk signals the operator chose to block on. Unknown names — and the
 * record-only signals — are ignored and counted, never echoed.
 */
export function playIntegrityBlockSignals(
  raw: string | undefined = process.env.PLAY_INTEGRITY_BLOCK_SIGNALS,
): { signals: ReadonlySet<PlayIntegrityRiskSignal>; unrecognized: number } {
  const signals = new Set<PlayIntegrityRiskSignal>();
  let unrecognized = 0;
  for (const entry of (raw ?? '').split(',')) {
    const name = entry.trim().toUpperCase();
    if (!name) continue;
    if (
      isPlayIntegrityRiskSignal(name) &&
      !PLAY_INTEGRITY_RECORD_ONLY_SIGNALS.has(name)
    ) {
      signals.add(name);
    } else {
      unrecognized += 1;
    }
  }
  return { signals, unrecognized };
}

export function describePlayIntegrityBlockSignals(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const { signals, unrecognized } = playIntegrityBlockSignals(
    env.PLAY_INTEGRITY_BLOCK_SIGNALS ?? '',
  );
  const list = [...signals].sort().join(',') || 'none';
  return `play-integrity block-signals=${list} unrecognized=${unrecognized}`;
}

/**
 * One configured signing-certificate SHA-256, as the unpadded base64url the
 * verdict carries. Play Console and keytool print colon-separated hex, so hex
 * (with or without colons) is accepted, as is base64/base64url that decodes to
 * exactly 32 bytes. Anything else is rejected.
 */
function normalizeConfiguredCertDigest(entry: string): string | undefined {
  const hex = entry.replace(/:/g, '');
  if (/^[0-9a-fA-F]{64}$/.test(hex)) {
    return Buffer.from(hex, 'hex').toString('base64url');
  }
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(entry)) {
    const bytes = Buffer.from(
      entry.replace(/-/g, '+').replace(/_/g, '/'),
      'base64',
    );
    if (bytes.length === 32) return bytes.toString('base64url');
  }
  return undefined;
}

function parsePlayIntegrityCertDigests(raw: string | undefined): {
  digests: string[];
  invalid: number;
  source: 'default' | 'env';
} {
  const entries = (raw ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  const digests: string[] = [];
  let invalid = 0;
  for (const entry of entries) {
    const digest = normalizeConfiguredCertDigest(entry);
    if (digest) digests.push(digest);
    else invalid += 1;
  }
  // A typo must not silently leave no trusted certificate at all.
  return digests.length > 0
    ? { digests, invalid, source: 'env' }
    : {
        digests: [...PLAY_INTEGRITY_DEFAULT_CERT_DIGESTS],
        invalid,
        source: 'default',
      };
}

export function playIntegrityCertDigests(
  raw: string | undefined = process.env.PLAY_INTEGRITY_CERT_SHA256,
): string[] {
  return parsePlayIntegrityCertDigests(raw).digests;
}

/** Counts only: digests are not secret, but config values are never echoed. */
export function describePlayIntegrityCertDigests(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const { digests, invalid, source } = parsePlayIntegrityCertDigests(
    env.PLAY_INTEGRITY_CERT_SHA256,
  );
  return `play-integrity cert-digests=${digests.length} invalid=${invalid} source=${source}`;
}

/** Digits only, or nothing: it is sent to the client verbatim. */
export function playIntegrityCloudProjectNumber(
  raw: string | undefined = process.env.PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER,
): string | undefined {
  const value = raw?.trim() ?? '';
  return /^\d{1,32}$/.test(value) ? value : undefined;
}

/**
 * googleapis sets no timeout on this POST and never retries it, so without a
 * bound a slow Google call would hang a withdrawal even in shadow mode.
 */
export function playIntegrityDecodeTimeoutMs(
  raw: string | undefined = process.env.PLAY_INTEGRITY_DECODE_TIMEOUT_MS,
): number {
  const value = raw?.trim() ?? '';
  if (!/^-?\d+$/.test(value)) return DEFAULT_DECODE_TIMEOUT_MS;
  return Math.min(
    MAX_DECODE_TIMEOUT_MS,
    Math.max(MIN_DECODE_TIMEOUT_MS, Number(value)),
  );
}
