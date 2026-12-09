// The response headers nginx sends for a routing rule (#6448, Part 2).
//
// Pure functions over the table in routes.ts. No network, no Workers API.
// headers.test.ts compares every location with what the template's own
// add_header and expires lines give under the documented rules below.
//
// The rules, from nginx's ngx_http_headers_module documentation:
// - `add_header` without `always` adds its field only when the status is 200,
//   201, 204, 206, 301, 302, 303, 304, 307 or 308. With `always` it adds it on
//   every status.
// - `expires <time>` adds `Expires` (now plus the time) and
//   `Cache-Control: max-age=<seconds>`, under the same status list. It does not
//   replace a `Cache-Control` that add_header writes: both lines are sent.
// - An add_header whose value expands to an empty string adds no header.
// Taken from nginx's source and not run here: expires' lines come before the
// add_header lines, and an empty value is skipped.

import { mapDirectives, pcre, type LocationRule } from "./routes.ts";

export type HeaderList = Array<[name: string, value: string]>;

const SAFE_STATUS = new Set([200, 201, 204, 206, 301, 302, 303, 304, 307, 308]);

export const isSafeStatus = (status: number): boolean =>
  SAFE_STATUS.has(status);

// nginx time units: a year is 365 days, a month 30 days.
const UNITS: Record<string, number> = {
  ms: 0.001,
  s: 1,
  m: 60,
  h: 3600,
  d: 86400,
  w: 604800,
  M: 2592000,
  y: 31536000,
};

// The validity check for `expires`. The grammar is `(\d+ unit?)+`, but that form
// nests a quantifier: a long run of digits can be split into groups in
// exponentially many ways, so a failing input (`"1111...1!"`) backtracks without
// end (CodeQL js/polynomial-redos, #116). The language is the same as this one,
// in which every position has one reading: digits first, then each unit must be
// followed by digits or by the end. Only the table decides which units exist.
const EXPIRES_SHAPE = /^\d+(?:(?:ms|[smhdwMy])(?:\d+|$))*$/;
const EXPIRES_TOKEN_RE = /(\d+)(ms|s|m|h|d|w|M|y)?/g;

/** Seconds of an `expires` time such as `1y`, `7d` or `1h30m`. Throws on the rest (`epoch`, `max`, negative, `@`). */
export function expiresSeconds(expires: string): number {
  if (!EXPIRES_SHAPE.test(expires))
    throw new Error(`unsupported expires value: "${expires}"`);
  let total = 0;
  for (const [, n, unit] of expires.matchAll(EXPIRES_TOKEN_RE)) {
    const unitKey = unit ?? "s";
    const multiplier = Object.hasOwn(UNITS, unitKey) ? UNITS[unitKey]! : 1;
    total += Number(n) * multiplier;
  }
  return Math.floor(total);
}

/** An HTTP date, as nginx writes `Expires`. */
export const httpDate = (date: Date): string => date.toUTCString();

const JS_CONTENT_ENCODING_MAP = mapDirectives.find(
  (m) => m.variable === "$js_content_encoding",
)!;
const JS_CONTENT_ENCODING_RULES: Array<{ regex: RegExp; value: string }> =
  JS_CONTENT_ENCODING_MAP.entries
    .filter(([pattern]) => pattern!.startsWith("~"))
    .map(([pattern, value]) => ({
      regex: pcre(pattern!.slice(1)),
      value: value!,
    }));
const JS_CONTENT_ENCODING_DEFAULT = JS_CONTENT_ENCODING_MAP.entries.find(
  ([p]) => p === "default",
)![1]!;

/** The `$js_content_encoding` map: `br` only for a served `.js.br` file. */
export function jsContentEncoding(servedUri: string): string {
  for (const entry of JS_CONTENT_ENCODING_RULES) {
    if (entry.regex.test(servedUri)) return entry.value;
  }
  return JS_CONTENT_ENCODING_DEFAULT;
}

export interface Options {
  /** The time `Expires` counts from. */
  now?: Date;
  /**
   * The file nginx served, after `try_files` chose the `.br` twin or not. Needed
   * only by a value that holds `$js_content_encoding`.
   */
  uri?: string;
}

/** The header lines nginx sends for a rule on a response with this status. */
export function responseHeaders(
  rule: LocationRule,
  status: number,
  options: Options = {},
): HeaderList {
  const out: HeaderList = [];
  if (rule.expires !== undefined && isSafeStatus(status)) {
    const seconds = expiresSeconds(rule.expires);
    const now = options.now ?? new Date();
    out.push(["Expires", httpDate(new Date(now.getTime() + seconds * 1000))]);
    out.push(["Cache-Control", `max-age=${seconds}`]);
  }
  for (const [name, raw, always] of rule.headers) {
    if (!always && !isSafeStatus(status)) continue;
    let value = raw;
    if (value.includes("$js_content_encoding")) {
      if (options.uri === undefined)
        throw new Error(`${name} needs the served uri`);
      value = value.replace(
        "$js_content_encoding",
        jsContentEncoding(options.uri),
      );
    }
    if (value !== "") out.push([name, value]);
  }
  return out;
}

/**
 * Resolves the explicit `Content-Type` header nginx emits for a location rule
 * when `types { }` clears extensions or `default_type` applies to an
 * extensionless or `application/octet-stream` asset response.
 */
export function contentTypeForRule(
  rule: LocationRule,
  uri: string,
  existingContentType: string | null,
): string | undefined {
  if (!rule.defaultType) return undefined;
  const formatted = rule.charset
    ? `${rule.defaultType}; charset=${rule.charset}`
    : rule.defaultType;
  if (rule.types !== undefined && rule.types.length === 0) {
    return formatted;
  }
  const segment = uri.slice(uri.lastIndexOf("/") + 1);
  const baseType = (existingContentType ?? "")
    .split(";")[0]!
    .trim()
    .toLowerCase();
  if (
    !segment.includes(".") ||
    baseType === "" ||
    baseType === "application/octet-stream"
  ) {
    return formatted;
  }
  return undefined;
}
