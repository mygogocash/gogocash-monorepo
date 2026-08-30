import { SUPPORTED_MARKETS } from 'src/utils/market';

/**
 * The push kill switch and the two sets of transport credentials.
 *
 * Everything here is fail-CLOSED. The repo's generic `resolveFeatureEnabled`
 * returns `value !== '0'`, which treats an unset variable as ON — a documented
 * incident class. Push is a member-facing surface that reaches a lock screen,
 * so it follows the `COMPARE_ENABLED` / `MISSING_ORDER_EVIDENCE_ENABLED` idiom
 * instead: the literal string `'1'` and nothing else opens it. Unset, `'0'`,
 * `'true'`, `' 1 '` and garbage all keep the transport dark.
 *
 * Credentials are resolved the same way — a partially configured VAPID triple
 * or a missing Expo access token makes that transport report itself
 * unconfigured, and an unconfigured transport SKIPS rather than throwing.
 */

/** Server-side rollout brake for every push send. */
export const PUSH_ENABLED_ENV = 'PUSH_ENABLED';
/** Internal dogfood cohort. Comma-separated Mongo user ObjectIds. */
export const PUSH_INTERNAL_USER_IDS_ENV = 'PUSH_INTERNAL_USER_IDS';
/** Explicit external rollout markets. Comma-separated uppercase market codes. */
export const PUSH_ENABLED_MARKETS_ENV = 'PUSH_ENABLED_MARKETS';

const EXACT_OBJECT_ID_HEX = /^[0-9a-f]{24}$/;
const MAX_INTERNAL_PUSH_USERS = 100;

function exactCsv(raw: string | undefined): string[] | null {
  if (raw === undefined || raw === '') return [];
  const values = raw.split(',');
  if (
    values.length === 0 ||
    values.some((value) => value.length === 0 || value !== value.trim())
  ) {
    return null;
  }
  return values;
}

function internalUserIds(env: NodeJS.Dict<string>): Set<string> {
  const values = exactCsv(env[PUSH_INTERNAL_USER_IDS_ENV]);
  if (
    !values ||
    values.length > MAX_INTERNAL_PUSH_USERS ||
    values.some((value) => !EXACT_OBJECT_ID_HEX.test(value))
  ) {
    return new Set();
  }
  return new Set(values);
}

function enabledMarkets(env: NodeJS.Dict<string>): Set<string> {
  const values = exactCsv(env[PUSH_ENABLED_MARKETS_ENV]);
  const supported = new Set(SUPPORTED_MARKETS);
  if (
    !values ||
    values.some((value) => !/^[A-Z]{2}$/.test(value) || !supported.has(value))
  ) {
    return new Set();
  }
  return new Set(values);
}

/**
 * Transactional rollout cohort.
 *
 * The internal allowlist wins independently so a malformed market rollout can
 * never lock out the explicitly named dogfood accounts. Everyone else needs an
 * exact uppercase market in a wholly valid `PUSH_ENABLED_MARKETS` list. Empty,
 * omitted, padded, lowercase, unknown, or partly malformed lists admit nobody.
 */
export function isPushRolloutAllowed(
  user: { readonly userId: string; readonly market: unknown },
  env: NodeJS.Dict<string> = process.env,
): boolean {
  const userId = String(user.userId ?? '').toLowerCase();
  if (EXACT_OBJECT_ID_HEX.test(userId) && internalUserIds(env).has(userId)) {
    return true;
  }
  if (typeof user.market !== 'string') return false;
  return enabledMarkets(env).has(user.market);
}

/**
 * Read at SEND time, never at module load, so flipping the Railway variable
 * takes effect without a deploy and a test can flip it per case.
 */
export function isPushEnabled(env: NodeJS.Dict<string> = process.env): boolean {
  return env[PUSH_ENABLED_ENV] === '1';
}

/**
 * Expo credentials. `EXPO_ACCESS_TOKEN` is a SECRET and server-side only —
 * anything named `EXPO_PUBLIC_*` is compiled into a client bundle by Expo's own
 * tooling, so the access token must never adopt that prefix.
 */
export type ExpoPushCredentials = {
  readonly accessToken: string;
};

/**
 * VAPID credentials. The public key is public by design (Phase 2 already ships
 * it to the browser as `EXPO_PUBLIC_VAPID_PUBLIC_KEY`); the private key is a
 * secret whose leak lets anyone push to every subscribed browser.
 */
export type WebPushCredentials = {
  readonly subject: string;
  readonly publicKey: string;
  readonly privateKey: string;
};

function readNonEmpty(
  env: NodeJS.Dict<string>,
  name: string,
): string | undefined {
  const value = String(env[name] ?? '').trim();
  return value.length > 0 ? value : undefined;
}

/**
 * Null when the access token is absent.
 *
 * Expo will accept an unauthenticated send today, but a project with enhanced
 * security enabled rejects it, and a silently-unauthenticated production sender
 * is exactly the kind of "works until it doesn't" configuration this repo keeps
 * failing closed on. No token means no expo transport.
 */
export function resolveExpoPushCredentials(
  env: NodeJS.Dict<string> = process.env,
): ExpoPushCredentials | null {
  const accessToken = readNonEmpty(env, 'EXPO_ACCESS_TOKEN');
  return accessToken ? { accessToken } : null;
}

/**
 * Null unless all three VAPID values are present.
 *
 * `web-push` throws when handed a partial triple, and a throw inside the
 * notification fan-out is the one thing `dispatch()` may never do. Resolving to
 * null instead turns a half-configured environment into a skip.
 *
 * `VAPID_SUBJECT` must be a `mailto:` or `https:` contact per RFC 8292; a bad
 * value is rejected here rather than by the push service at send time.
 */
export function resolveWebPushCredentials(
  env: NodeJS.Dict<string> = process.env,
): WebPushCredentials | null {
  const subject = readNonEmpty(env, 'VAPID_SUBJECT');
  const publicKey =
    readNonEmpty(env, 'VAPID_PUBLIC_KEY') ??
    readNonEmpty(env, 'EXPO_PUBLIC_VAPID_PUBLIC_KEY');
  const privateKey = readNonEmpty(env, 'VAPID_PRIVATE_KEY');
  if (!subject || !publicKey || !privateKey) return null;
  if (!/^(mailto:|https:\/\/)/i.test(subject)) return null;
  return { subject, publicKey, privateKey };
}

/**
 * Length-preserving mask, last six characters kept.
 *
 * A push token and a subscription endpoint are both bearer credentials for one
 * installation: printing either into a log hands anyone reading that log the
 * ability to push to a member's device. Matches the mask
 * `push-device-index.migration.ts` already uses for duplicate tokens, so an
 * operator correlating a log line with a migration report sees the same suffix.
 */
export function maskPushToken(value: unknown): string {
  const token = typeof value === 'string' ? value : '';
  const suffix = token.length > 6 ? token.slice(-6) : '';
  return `${'*'.repeat(Math.max(0, token.length - suffix.length))}${suffix}`;
}
