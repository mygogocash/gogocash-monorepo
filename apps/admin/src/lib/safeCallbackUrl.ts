/**
 * Validates post-login redirect targets to reduce open-redirect risk.
 * Accepts same-origin paths only (must start with `/`, not `//`, no scheme).
 */

/**
 * Characters a browser strips out of a URL before parsing it (TAB, LF, CR),
 * plus the rest of the C0 range and DEL.
 *
 * Stripping is what makes them dangerous: `/<TAB>/evil.com` satisfies every
 * shape check below — it starts with a single `/`, carries no `://` and no
 * `/\` — and then reaches the network stack as `//evil.com`, a
 * protocol-relative URL pointing off-origin. The shape has to be judged on the
 * raw string, so any character that would change that shape afterwards is
 * refused outright rather than normalised away.
 *
 * Written as escapes, never as literal bytes: a raw control character in a
 * regex literal makes the file unreviewable (git reports it as binary).
 */
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const URL_STRIPPED_CHARS = /[\u0000-\u001f\u007f]/;
export function safeAppPathFromCallback(
  raw: string | null | undefined,
): string | null {
  if (raw == null || typeof raw !== "string") return null;
  if (URL_STRIPPED_CHARS.test(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/")) return null;
  if (trimmed.startsWith("//")) return null;
  if (trimmed.includes("://")) return null;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("/\\")) return null;
  return trimmed;
}

export const DEFAULT_POST_LOGIN_PATH = "/dashboard";
