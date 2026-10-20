/**
 * #3096 — which app build made a tracking tap.
 *
 * The customer app sends `X-GoGoCash-Client: <platform>/<version>`, for example
 * `android/1.0.10`. This module is the ONE place that header is read: every tap
 * front door passes `readTapClient(req)` into its tap context, and the tap
 * recorder re-checks the result with {@link toTapClient} before writing it.
 *
 * It answers "which builds still open links" (issue #3096, solution 2). Rows
 * without a build are older app builds or callers that do not send the header.
 *
 * Privacy: only a platform from a fixed list and a dotted numeric version are
 * kept. The raw header and the User-Agent are never stored, and a value that
 * does not match exactly is dropped whole rather than trimmed into shape. The
 * header is a client claim, so it is a label for ops reports, never a basis for
 * an access or payout decision.
 */
export const TAP_CLIENT_HEADER = 'X-GoGoCash-Client';

export const TAP_CLIENT_PLATFORMS = [
  'ios',
  'android',
  'web',
  'miniapp',
] as const;
export type TapClientPlatform = (typeof TAP_CLIENT_PLATFORMS)[number];

export const TAP_CLIENT_VERSION_MAX_LENGTH = 20;
/** Up to four dot-separated numbers: `1`, `1.0`, `1.0.10`, `1.0.10.3`. */
export const TAP_CLIENT_VERSION_PATTERN = /^[0-9]+(\.[0-9]+){0,3}$/;

/**
 * Longest raw header worth parsing: the longest platform (7), the slash, a
 * 20-character version, plus slack for surrounding whitespace. Anything longer
 * is dropped before any split or regex runs on it.
 */
const TAP_CLIENT_HEADER_MAX_LENGTH = 40;

export type TapClient = { platform: TapClientPlatform; version: string };

function isTapClientPlatform(value: unknown): value is TapClientPlatform {
  return (
    typeof value === 'string' &&
    (TAP_CLIENT_PLATFORMS as readonly string[]).includes(value)
  );
}

/** A validated build, or `undefined` when either part is not exactly valid. */
export function toTapClient(
  platform: unknown,
  version: unknown,
): TapClient | undefined {
  if (!isTapClientPlatform(platform)) return undefined;
  if (
    typeof version !== 'string' ||
    version.length > TAP_CLIENT_VERSION_MAX_LENGTH ||
    !TAP_CLIENT_VERSION_PATTERN.test(version)
  ) {
    return undefined;
  }
  return { platform, version };
}

/** Parse one `X-GoGoCash-Client` value; malformed or oversized → `undefined`. */
export function parseTapClientHeader(raw: unknown): TapClient | undefined {
  if (typeof raw !== 'string' || raw.length > TAP_CLIENT_HEADER_MAX_LENGTH) {
    return undefined;
  }
  const parts = raw.trim().split('/');
  if (parts.length !== 2) return undefined;
  return toTapClient(parts[0], parts[1]);
}

/**
 * The build that sent this request, from `X-GoGoCash-Client` only. Node
 * lower-cases incoming header names. Never throws and never reads the
 * User-Agent.
 */
export function readTapClient(
  req: { headers?: Record<string, unknown> } | null | undefined,
): TapClient | undefined {
  return parseTapClientHeader(req?.headers?.[TAP_CLIENT_HEADER.toLowerCase()]);
}
