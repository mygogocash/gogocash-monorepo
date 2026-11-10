/**
 * The one redaction function behind "Copy for AI" (#5710 E3). Every free-text
 * value that goes into a problem report passes through `redactForReport`: the
 * words a line showed, what failed, the page and API routes, console error
 * messages and the admin's role. The two logs (`problemLog.ts`) redact as
 * they keep, and the report builder (`redesign/ui/problemReport.ts`) redacts
 * again with the values the page marks as personal at that moment.
 *
 * Removed: emails, phone numbers and other numbers of 8 digits or more (a
 * digit run glued to a word, `user_0812345678`, too), order numbers that mix
 * letters and digits (`2411087TABCDE`, see `isOrderLike`), IPv4 addresses, member
 * and user ids (ObjectIds, UUIDs, long hex), tokens (JWTs, bearer values,
 * long random strings, `token=` style pairs), cookie and authorization
 * headers, query values, amounts (with a currency or baht, grouped, with two
 * decimals, or after a money word: "Withdraw 500"), and every value the page
 * marks with `data-personal` (names have no shape a pattern can find, so the
 * page names them).
 *
 * Kept: the kit's own words, support codes (`HTTP 409 · OFFER_CHANGED`),
 * statuses, durations, the route's own words (`/admin-v2/brands/:id`) and the
 * error number in a React or Next.js docs link (`react.dev/errors/418`).
 *
 * Redact a value whole, then cut it: a value cut first (an email at a length
 * limit) matches no pattern, and its part would stay.
 *
 * No lookbehind: Safari before 16.4 cannot parse it, and a parse error here
 * would break every page that imports the axios client.
 */

/**
 * Marks an element whose text (or input value) is personal data: a member's
 * name, phone or email. "Copy for AI" removes every such value from the
 * report, as a whole and word by word (`personalValuesOnPage`).
 */
export const PERSONAL_DATA_ATTRIBUTE = "data-personal";

/**
 * Marked elements read from the page: enough for every row of a long list
 * (a 300-row table marks a name and an email on each). The values are removed
 * in one pass (`removeValues`), so the count costs little.
 */
const MAX_PERSONAL_ELEMENTS = 2000;
/** A whole value is kept for removal up to this long; its words always are. */
const MAX_WHOLE_VALUE = 120;
/** A value or a word shorter than this is too common to remove safely. */
const MIN_WORD_LENGTH = 3;

const API_PROXY_PREFIXES = ["/api/backend", "/api/mock"] as const;

/** A route's own word: lowercase, kebab or snake case (`admin-v2`, `quest-tasks`). */
const ROUTE_WORD = /^[a-z]+(?:[-_][a-z0-9]+)*$/;
const UUID_EXACT =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_ID_EXACT = /^[0-9a-f]{12,}$/i;
const QUERY_KEY = /^[A-Za-z_][\w.[\]-]{0,40}$/;

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function templateSegment(raw: string): string {
  const segment = safeDecode(raw);
  if (UUID_EXACT.test(segment) || HEX_ID_EXACT.test(segment)) return ":id";
  if (segment.length > 48 || !ROUTE_WORD.test(segment)) return ":id";
  // `order-1234567`, `p-5031`: a number in a route word is a record's number.
  const parts = segment.split(/[-_]/);
  if (parts.some((part) => /^\d{4,}$/.test(part) || part.length > 24)) {
    return ":id";
  }
  return segment;
}

/**
 * A URL or path as its route template: no origin, the admin proxy's or the
 * mock's prefix dropped, every segment that is not a route word read as
 * `:id`, the query's keys kept with their values dropped (`?page=…`), and no
 * hash. `/api/backend/admin/members/66f1…?phone=081…` reads
 * `/admin/members/:id?phone=…`.
 */
export function routeTemplate(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url, "http://report.invalid");
  } catch {
    return "[route]";
  }
  let path = parsed.pathname;
  for (const prefix of API_PROXY_PREFIXES) {
    if (path === prefix || path.startsWith(`${prefix}/`)) {
      path = path.slice(prefix.length) || "/";
      break;
    }
  }
  const template = path
    .split("/")
    .map((segment) => (segment === "" ? segment : templateSegment(segment)))
    .join("/");
  const keys = [...new Set(parsed.searchParams.keys())].map((key) =>
    QUERY_KEY.test(key) ? key : "[key]",
  );
  return keys.length > 0
    ? `${template}?${keys.map((key) => `${key}=…`).join("&")}`
    : template;
}

/**
 * Words that name a role, a route or a test account, never a person. A marked
 * value or the admin's own name equal to one of them ("Admin", a member
 * called "test") is left in place: removing it would wipe `/admin/` and
 * `super_admin` out of every line while hiding no one.
 */
const NOT_A_NAME: ReadonlySet<string> = new Set([
  "admin",
  "administrator",
  "admins",
  "api",
  "approver",
  "demo",
  "editor",
  "gogocash",
  "guest",
  "manager",
  "member",
  "members",
  "mock",
  "operator",
  "staff",
  "super",
  "super admin",
  "super_admin",
  "superadmin",
  "support",
  "system",
  "team",
  "test",
  "tester",
  "user",
  "users",
  "viewer",
]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Each value whole (up to 120 characters), and each of its words of 3 or more
 * characters, from the whole value however long: a console line often names
 * a member by the first name only, and a long marked address ends in words
 * that must go too.
 */
export function personalValues(
  texts: Iterable<string | null | undefined>,
): string[] {
  const values = new Set<string>();
  for (const raw of texts) {
    if (typeof raw !== "string") continue;
    const full = raw.replace(/\s+/g, " ").trim();
    if (full.length < 2) continue;
    values.add(full.slice(0, MAX_WHOLE_VALUE));
    for (const word of full.split(" ")) {
      if (word.length >= MIN_WORD_LENGTH && /[\p{L}\p{N}]/u.test(word)) {
        values.add(word);
      }
    }
  }
  return [...values].sort((a, b) => b.length - a.length);
}

/**
 * The text of every element the page marks as personal data (`data-personal`),
 * and the value of every field inside one, as the page shows them: no
 * trimming, no splitting into words. The report removes them word by word
 * (`personalValuesOnPage`); the masked screenshot (#5710 E4) acts on each
 * whole value.
 */
export function markedTextsOnPage(
  root: ParentNode | null = typeof document === "undefined" ? null : document,
): string[] {
  if (!root) return [];
  const texts: string[] = [];
  const marked = [
    ...root.querySelectorAll(`[${PERSONAL_DATA_ATTRIBUTE}]`),
  ].slice(0, MAX_PERSONAL_ELEMENTS);
  for (const element of marked) {
    texts.push(element.textContent ?? "");
    const fields = [
      element,
      ...element.querySelectorAll("input, textarea, select"),
    ];
    for (const field of fields) {
      if (
        field instanceof HTMLInputElement ||
        field instanceof HTMLTextAreaElement ||
        field instanceof HTMLSelectElement
      ) {
        texts.push(field.value);
      }
    }
  }
  return texts;
}

/** Every value the page marks as personal data (`data-personal`), longest first. */
export function personalValuesOnPage(
  root: ParentNode | null = typeof document === "undefined" ? null : document,
): string[] {
  return personalValues(markedTextsOnPage(root));
}

// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]+/g;
const CREDENTIAL_HEADER =
  /\b(set-cookie|cookie|proxy-authorization|authorization|x-api-key)(\s*[:=]\s*)[^\n]*/gi;
const SCHEME_TOKEN = /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]+/g;
const JWT = /\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g;
const URL_IN_TEXT = /\bhttps?:\/\/[^\s"'<>`]+/gi;
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const SECRET_PAIR =
  /\b((?:access|refresh|id|auth|csrf|xsrf|session|api)?[_-]?(?:token|key|secret)|password|passwd|pwd|apikey|sessionid|sid|jwt|otp|pin)\b(["']?\s*[:=]\s*["']?)([^\s"'&,;}]+)/gi;
const QUERY_VALUE = /([?&])([A-Za-z_][\w.[\]-]{0,40})=([^&#\s"'<>`]*)/g;
const UUID =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const LONG_HEX = /\b[0-9a-f]{16,}\b/gi;
const LONG_TOKEN = /(^|[^\w=-])([\w=-]{20,})(?![\w=-])/g;
const IPV4 = /(^|[^\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.]*\d)/g;
const CURRENCY = "THB|USD|VND|SGD|MYR|IDR|PHP|EUR";
const AMOUNT_WITH_CURRENCY = new RegExp(
  `(?:[฿$€₫]|\\b(?:${CURRENCY})\\b)\\s?-?\\d[\\d,]*(?:\\.\\d+)?|-?\\d[\\d,]*(?:\\.\\d+)?\\s?(?:[฿₫]|บาท|\\b(?:${CURRENCY}|baht|points?|pts)\\b)`,
  "gi",
);
/** "Withdraw 500", "balance: 75": a bare number after a word about money. */
const AMOUNT_AFTER_MONEY_WORD =
  /\b(withdraw(?:al|als|n|s)?|paid|pay(?:out|outs|ment|ments)?|amount|balance|cashback|refund(?:ed|s)?|credit(?:ed|s)?|debit(?:ed|s)?|fee|fees|bonus|reward|price|total)(\s*[:=]?\s*)-?\d[\d,]*(?:\.\d+)?(?![\d.]*\d)/gi;
const GROUPED_NUMBER = /\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g;
const TWO_DECIMALS = /\b\d+\.\d{2}\b/g;
/**
 * 8 to 15 digits, with up to two separators between them: a Thai or
 * Vietnamese mobile, an 8-digit Singapore number, a national id. A letter or
 * an underscore before the run does not protect it (`user_0812345678`).
 */
const LONG_NUMBER = /(^|[^\d.])(\+?)(\(?)(\d(?:[\s().-]{0,2}\d){7,14})(?!\d)/g;
/**
 * A run of letters and digits, single or repeated `-` or `_` between them
 * allowed (`ORD-2411087-ABC`), never starting or ending on one. Each match is
 * kept or removed by `isOrderLike`.
 */
const ALNUM_RUN =
  /(^|[^A-Za-z0-9])([A-Za-z0-9]+(?:[-_]+[A-Za-z0-9]+)*)(?![A-Za-z0-9])/g;
/** Letters and digits an order number holds, at least. */
const ORDER_MIN_CHARACTERS = 10;
/** Digits an order number holds, at least. */
const ORDER_MIN_DIGITS = 4;

/** Docs hosts whose short numbers are error numbers an AI can look up, never ids. */
const DOC_HOSTS: ReadonlySet<string> = new Set([
  "react.dev",
  "reactjs.org",
  "legacy.reactjs.org",
  "nextjs.org",
]);

/**
 * A URL found in free text: a React or Next.js docs link keeps its host and
 * its short numbers (`https://react.dev/errors/418?args[]=…`); any other URL
 * is its route template.
 */
function urlInText(url: string): string {
  let parsed: URL | null = null;
  try {
    parsed = new URL(url);
  } catch {
    parsed = null;
  }
  if (!parsed || !DOC_HOSTS.has(parsed.hostname.toLowerCase())) {
    return routeTemplate(url);
  }
  const path = parsed.pathname
    .split("/")
    .map((segment) =>
      segment === "" || /^\d{1,5}$/.test(segment)
        ? segment
        : templateSegment(segment),
    )
    .join("/");
  const keys = [...new Set(parsed.searchParams.keys())].map((key) =>
    QUERY_KEY.test(key) ? key : "[key]",
  );
  const query =
    keys.length > 0 ? `?${keys.map((key) => `${key}=…`).join("&")}` : "";
  return `https://${parsed.hostname.toLowerCase()}${path}${query}`;
}

/** A long run that is a support code or a route word, not a token. */
function isCodeWord(value: string): boolean {
  if (/^[A-Z][A-Z0-9_]*$/.test(value)) return true;
  return (
    /^[a-z]+(?:[-_][a-z0-9]+)*$/.test(value) &&
    value.split(/[-_]/).every((part) => part.length <= 12)
  );
}

function isToken(value: string): boolean {
  return /\d/.test(value) && /[A-Za-z]/.test(value) && !isCodeWord(value);
}

/**
 * #5862 P-L5: an order number that mixes letters and digits, which
 * `LONG_NUMBER` misses when no 8 digits stand in a row (`2411087TABCDE`).
 * A run (`ALNUM_RUN`) is one when it holds at least 10 letters and digits in
 * all, at least 4 of them digits: `2411087TABCDE`, `GGC1A2B3C4D5`,
 * `ORD-2411087-ABC`, a username like `somchai1990x`, and a number
 * `LONG_NUMBER` does not read because underscores split it
 * (`0812_345_678`). `LONG_NUMBER` runs first.
 *
 * Kept, because each holds fewer than 4 digits or fewer than 10 characters:
 * words, support codes (`ADMIN_V2_REWARD_BATCH_DISABLED`), route words
 * (`admin-v2`), code names (`Uint8Array`, `Float64Array`, `base64Encode`),
 * sizes and versions (`1280x720`, `v14.9.0`).
 */
function isOrderLike(run: string): boolean {
  const characters = run.replace(/[-_]/g, "");
  if (characters.length < ORDER_MIN_CHARACTERS) return false;
  return characters.replace(/\D/g, "").length >= ORDER_MIN_DIGITS;
}

/**
 * The values `redactForReport` and the masked screenshot act on wherever they
 * appear: trimmed, two characters or more, never a role, route or test-account
 * word (`NOT_A_NAME`), each once, longest first, so a whole name is tried
 * before its words.
 */
export function usablePersonalValues(
  personal: ReadonlyArray<string | null | undefined> = [],
): string[] {
  return [
    ...new Set(
      personal
        .filter((value): value is string => typeof value === "string")
        .map((value) => value.trim())
        .filter(
          (value) => value.length >= 2 && !NOT_A_NAME.has(value.toLowerCase()),
        ),
    ),
  ].sort((a, b) => b.length - a.length);
}

/**
 * A pattern that finds any of `values` as a whole word, in any case ("Anna"
 * stays inside "Annabelle"; a Thai word ends at a space, not at a vowel mark).
 * A space inside a value matches any run of whitespace, so a name the page
 * breaks over two lines, or spaces twice, is still found. Group 1 is the
 * character before the value (or nothing at the start), group 2 the value as
 * written, so a caller can tell where the value starts. Null for no values.
 * Pass `usablePersonalValues`, longest first.
 */
export function personalValuePattern(values: readonly string[]): RegExp | null {
  if (values.length === 0) return null;
  const edge = "[^\\p{L}\\p{M}\\p{N}]";
  return new RegExp(
    `(^|${edge})(${values
      .map((value) => escapeRegExp(value).replace(/ +/g, "\\s+"))
      .join("|")})(?=$|${edge})`,
    "giu",
  );
}

/** Every value in one pass, longest first, so a whole name goes before its words. */
function removeValues(text: string, values: readonly string[]): string {
  const pattern = personalValuePattern(values);
  return pattern ? text.replace(pattern, "$1[personal]") : text;
}

export type RedactOptions = {
  /**
   * Values to remove wherever they appear, in any case, as whole words:
   * `personalValuesOnPage()` and the signed-in admin's own name, email and id.
   */
  personal?: readonly string[];
};

/**
 * One value for a problem report, with personal data and secrets removed
 * (see the file's note). Safe to run twice: the placeholders (`[email]`,
 * `[number]`, `[ip]`, `[id]`, `[token]`, `[amount]`, `[personal]`,
 * `[redacted]`, `…`) match none of the patterns.
 */
export function redactForReport(
  text: string,
  options: RedactOptions = {},
): string {
  let out = String(text).replace(CONTROL_CHARACTERS, " ");
  out = out
    .replace(CREDENTIAL_HEADER, "$1$2[redacted]")
    .replace(SCHEME_TOKEN, "$1 [token]")
    .replace(JWT, "[token]")
    .replace(URL_IN_TEXT, (url) => urlInText(url))
    .replace(EMAIL, "[email]");
  out = removeValues(out, usablePersonalValues(options.personal));
  return out
    .replace(SECRET_PAIR, "$1$2[redacted]")
    .replace(QUERY_VALUE, "$1$2=…")
    .replace(UUID, "[id]")
    .replace(LONG_HEX, "[id]")
    .replace(LONG_TOKEN, (match, before: string, run: string) =>
      isToken(run) ? `${before}[token]` : match,
    )
    .replace(IPV4, "$1[ip]")
    .replace(AMOUNT_WITH_CURRENCY, "[amount]")
    .replace(AMOUNT_AFTER_MONEY_WORD, "$1$2[amount]")
    .replace(GROUPED_NUMBER, "[amount]")
    .replace(TWO_DECIMALS, "[amount]")
    .replace(
      LONG_NUMBER,
      (_match, before: string, _plus: string, paren: string, digits: string) =>
        // "(081) 234-5678" loses its bracket with the number; in
        // "(0812345678, …" the bracket is the sentence's and stays.
        paren && !digits.includes(")")
          ? `${before}([number]`
          : `${before}[number]`,
    )
    .replace(ALNUM_RUN, (match, before: string, run: string) =>
      isOrderLike(run) ? `${before}[number]` : match,
    );
}
