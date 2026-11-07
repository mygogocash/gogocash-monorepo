/**
 * The one redaction function behind "Copy for AI" (#5710 E3). Every free-text
 * value that goes into a problem report passes through `redactForReport`: the
 * words a line showed, what failed, the page and API routes, console error
 * messages and the admin's role. The two logs (`problemLog.ts`) redact as
 * they keep, and the report builder (`redesign/ui/problemReport.ts`) redacts
 * again with the values the page marks as personal at that moment.
 *
 * Removed: emails, phone numbers and other long numbers, member and user ids
 * (ObjectIds, UUIDs, long hex), tokens (JWTs, bearer values, long random
 * strings, `token=` style pairs), cookie and authorization headers, query
 * values, amounts, and every value the page marks with `data-personal` (names
 * have no shape a pattern can find, so the page names them).
 *
 * Kept: the kit's own words, support codes (`HTTP 409 · OFFER_CHANGED`),
 * statuses, durations and the route's own words (`/admin-v2/brands/:id`).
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

/** At most this many values from the page, longest first. */
const MAX_PERSONAL_VALUES = 200;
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
 * Each value whole, and, with `words`, each of its words of 3 or more
 * characters: a console line often names a member by the first name only.
 */
export function personalValues(
  texts: Iterable<string | null | undefined>,
  { words = true }: { words?: boolean } = {},
): string[] {
  const values = new Set<string>();
  for (const raw of texts) {
    if (typeof raw !== "string") continue;
    const whole = raw.replace(/\s+/g, " ").trim().slice(0, 120);
    if (whole.length < 2) continue;
    values.add(whole);
    if (!words) continue;
    for (const word of whole.split(" ")) {
      if (word.length >= MIN_WORD_LENGTH && /[\p{L}\p{N}]/u.test(word)) {
        values.add(word);
      }
    }
  }
  return [...values].sort((a, b) => b.length - a.length);
}

/** Every value the page marks as personal data (`data-personal`), longest first. */
export function personalValuesOnPage(
  root: ParentNode | null = typeof document === "undefined" ? null : document,
): string[] {
  if (!root) return [];
  const texts: string[] = [];
  for (const element of root.querySelectorAll(`[${PERSONAL_DATA_ATTRIBUTE}]`)) {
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
    if (texts.length >= MAX_PERSONAL_VALUES) break;
  }
  return personalValues(texts).slice(0, MAX_PERSONAL_VALUES);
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
const CURRENCY = "THB|USD|VND|SGD|MYR|IDR|PHP|EUR";
const AMOUNT_WITH_CURRENCY = new RegExp(
  `(?:[฿$€₫]|\\b(?:${CURRENCY})\\b)\\s?-?\\d[\\d,]*(?:\\.\\d+)?|-?\\d[\\d,]*(?:\\.\\d+)?\\s?(?:[฿₫]|\\b(?:${CURRENCY}|baht|points?|pts)\\b)`,
  "gi",
);
const GROUPED_NUMBER = /\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g;
const TWO_DECIMALS = /\b\d+\.\d{2}\b/g;
const LONG_NUMBER = /(^|[^\w.])(\+?)(\(?)(\d(?:[\s().-]{0,2}\d){8,14})(?!\w)/g;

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

function removeValue(text: string, value: string): string {
  // Whole words only, in any case: "Anna" stays inside "Annabelle".
  const edge = "[^\\p{L}\\p{M}\\p{N}]";
  const pattern = new RegExp(
    `(^|${edge})${escapeRegExp(value)}(?=$|${edge})`,
    "giu",
  );
  return text.replace(pattern, "$1[personal]");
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
 * `[number]`, `[id]`, `[token]`, `[amount]`, `[personal]`, `[redacted]`,
 * `…`) match none of the patterns.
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
    .replace(URL_IN_TEXT, (url) => routeTemplate(url))
    .replace(EMAIL, "[email]");
  const personal = [...(options.personal ?? [])]
    .filter(
      (value) =>
        typeof value === "string" &&
        value.trim().length >= 2 &&
        !NOT_A_NAME.has(value.trim().toLowerCase()),
    )
    .sort((a, b) => b.length - a.length);
  for (const value of personal) out = removeValue(out, value.trim());
  return out
    .replace(SECRET_PAIR, "$1$2[redacted]")
    .replace(QUERY_VALUE, "$1$2=…")
    .replace(UUID, "[id]")
    .replace(LONG_HEX, "[id]")
    .replace(LONG_TOKEN, (match, before: string, run: string) =>
      isToken(run) ? `${before}[token]` : match,
    )
    .replace(AMOUNT_WITH_CURRENCY, "[amount]")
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
    );
}
