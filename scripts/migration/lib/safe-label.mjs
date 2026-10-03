/**
 * The redaction rule for names the migration tools print (#3030 G0-b, #3015 G6).
 *
 * A MongoDB user, database or appName label can be any string, an email
 * address, a host or an IP address included. The log census, the grants census
 * and the negative write probe print such labels, so they share one rule: a
 * label that is shaped like a host, an address, a URI or an email, that carries
 * control, format (bidi, zero-width), private-use or unassigned code points, or
 * that is longer than 128 characters is printed as "(redacted)". Kept in one
 * module so the tools cannot drift apart.
 */

export const NONE = "(none)";
export const REDACTED = "(redacted)";
export const OTHER = "(other)";
export const SENTINELS = new Set([NONE, REDACTED, OTHER]);

const MAX_LABEL = 128;
const TLDS =
  "com|net|org|io|dev|app|internal|cloud|co|th|local|localdomain|invalid|example|test";
const UNSAFE_LABEL = [
  // Control, format (bidi, zero-width), private-use and unassigned code points.
  /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/u,
  /\b\d{1,3}(?:\.\d{1,3}){3}\b/,
  // IPv6: two colons with at most one hex group between them (`::` included).
  /:[0-9a-f]{0,4}:/i,
  /[a-z0-9-]:\d{2,5}\b/i,
  /:\/\//,
  /@[^@\s]*\./,
  /\blocalhost\b/i,
  new RegExp(
    `(?:^|[^a-z0-9-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+(?:${TLDS})(?![a-z0-9-])`,
    "i",
  ),
];

/** A label as it may be printed: null when absent, "(redacted)" when unsafe. */
export function safeLabel(value) {
  if (typeof value !== "string") return null;
  const label = value.trim();
  if (label === "") return null;
  if (SENTINELS.has(label)) return label;
  if (label.length > MAX_LABEL) return REDACTED;
  return UNSAFE_LABEL.some((pattern) => pattern.test(label)) ? REDACTED : label;
}
