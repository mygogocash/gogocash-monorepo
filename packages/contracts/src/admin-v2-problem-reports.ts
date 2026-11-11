/**
 * #5710 E7: Send to Super Admin. The admin presses "Send to Super Admin" in
 * "Report this problem" and the redacted report (E3, `buildProblemReport` in
 * the admin) is emailed to the address a head-office Super Admin set. Nothing
 * is sent unless the admin presses it.
 *
 * Routes (all behind the admin session):
 * - `POST /admin/problem-reports`: `viewer` floor, so any signed-in admin
 *   sends; 5 an hour per admin, 50 a day for everyone. The body is the
 *   redacted report and three facts the API keeps as its minimal record.
 *   The API re-checks the redaction and refuses a body that still looks like
 *   it holds an email, a phone number, a token or a member id.
 * - `GET /admin/problem-reports/availability`: `viewer`, `{ available }`,
 *   whether an address is set. It never returns the address.
 * - `GET /admin/problem-reports/email` and `PUT` the same path: Super Admin
 *   reads the address; only head office writes it (403
 *   `GLOBAL_SETTING_COUNTRY_SCOPED` for a region lead or a country team).
 *
 * The API stores no report body. It keeps one record per sent report (admin
 * id, time, route template, error code, correlation id, and whether a
 * screenshot went with it) and one Platform activity row that holds none of
 * the body either.
 *
 * #5710 E4: the admin may add a masked screenshot (`screenshot`, a PNG data
 * URL of at most 2 MiB, checked by its bytes with
 * `checkProblemReportScreenshot`). The API attaches it to the email as a file
 * and keeps only a yes or no that it was there: the picture is never stored,
 * logged or put in the email's text.
 */
import { normalizeRequestId } from "./request-id.ts";

export const ADMIN_V2_PROBLEM_REPORTS_PATH = "/admin/problem-reports";
export const ADMIN_V2_PROBLEM_REPORT_AVAILABILITY_PATH =
  "/admin/problem-reports/availability";
export const ADMIN_V2_PROBLEM_REPORT_EMAIL_PATH =
  "/admin/problem-reports/email";

/**
 * The report is a few kilobytes (five calls, five console lines, a handful of
 * facts); this is a ceiling for a tampered body, not a target.
 */
export const ADMIN_V2_PROBLEM_REPORT_MAX_CHARACTERS = 12_000;
/** Reports one admin may send in any hour. */
export const ADMIN_V2_PROBLEM_REPORT_PER_ADMIN_PER_HOUR = 5;
/** Reports all admins together may send in any 24 hours. */
export const ADMIN_V2_PROBLEM_REPORT_PER_DAY = 50;
/** An address is at most this long (RFC 5321). */
export const ADMIN_V2_PROBLEM_REPORT_EMAIL_MAX_LENGTH = 254;

/** 413: the report is over `ADMIN_V2_PROBLEM_REPORT_MAX_CHARACTERS`. */
export const ADMIN_V2_PROBLEM_REPORT_TOO_LARGE_CODE =
  "PROBLEM_REPORT_TOO_LARGE";
/** 422: the body still looks like it holds personal data. */
export const ADMIN_V2_PROBLEM_REPORT_NOT_REDACTED_CODE =
  "PROBLEM_REPORT_NOT_REDACTED";
/** 503: no problem report email is set, so nothing was sent. */
export const ADMIN_V2_PROBLEM_REPORT_NOT_CONFIGURED_CODE =
  "PROBLEM_REPORT_NOT_CONFIGURED";
/** 429: 50 reports went out in the last 24 hours. */
export const ADMIN_V2_PROBLEM_REPORT_DAILY_LIMIT_CODE =
  "PROBLEM_REPORT_DAILY_LIMIT";
/** 503: the email was certainly not sent. */
export const ADMIN_V2_PROBLEM_REPORT_SEND_FAILED_CODE =
  "PROBLEM_REPORT_SEND_FAILED";
/** 503: the email may have been delivered although the send did not finish. */
export const ADMIN_V2_PROBLEM_REPORT_SEND_UNCONFIRMED_CODE =
  "PROBLEM_REPORT_SEND_UNCONFIRMED";
/** 413: the screenshot decodes to more than `ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_BYTES`. */
export const ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_TOO_LARGE_CODE =
  "PROBLEM_REPORT_SCREENSHOT_TOO_LARGE";
/** 400: the screenshot is not a PNG data URL (the bytes decide, not the prefix). */
export const ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_INVALID_CODE =
  "PROBLEM_REPORT_SCREENSHOT_INVALID";

/** The screenshot, once decoded: 2 MiB at most. */
export const ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_BYTES = 2 * 1024 * 1024;
/**
 * The only data URL the API takes: lower case, base64, no parameters. The
 * admin's capture writes exactly this, so nothing else needs to be accepted.
 */
export const ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_PREFIX =
  "data:image/png;base64,";
/**
 * The longest side the PNG's header may declare: the largest canvas a browser
 * draws. A header that declares more is a picture no screen made, and a small
 * file can declare a size that only chokes the mail client that opens it.
 */
export const ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_SIDE = 16_384;
/**
 * The most pixels the PNG's header may declare: 4096 x 4096, more than a
 * window at twice its size holds. A side limit alone lets a 2 MiB file declare
 * 16,384 x 16,384 pixels, a gigabyte to decode for whoever opens the email
 * (review of #6098, IR-2).
 */
export const ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_PIXELS = 4096 * 4096;

/**
 * 12000 as "12,000". Plain JavaScript on purpose: this file is loaded by the
 * customer app too, and `toLocaleString` can answer differently (or with no
 * grouping) on an engine with partial Intl support, which would make the API
 * and the admin's mock word the same refusal two ways.
 */
function withThousands(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * The words the API answers with, written once here so the admin's mock says
 * exactly what the API says. Each refusal that stops a send says "Nothing was
 * sent"; the unconfirmed one says the report may have been sent.
 */
export const ADMIN_V2_PROBLEM_REPORT_MESSAGES = {
  tooLarge: `The report is too large to send (over ${withThousands(ADMIN_V2_PROBLEM_REPORT_MAX_CHARACTERS)} characters). Nothing was sent. Use Copy for AI instead.`,
  notRedacted:
    "The report still looks like it holds personal data, so it was not sent. Nothing was sent. Use Copy for AI and check it before you share it.",
  notConfigured:
    "No problem report email is set. Nothing was sent. A head-office Super Admin sets one under Alert routing.",
  dailyLimit: `${ADMIN_V2_PROBLEM_REPORT_PER_DAY} problem reports were already sent in the last 24 hours. Nothing was sent. Use Copy for AI, or try again tomorrow.`,
  sendFailed:
    "The report could not be sent. Nothing was sent. Try again later, or use Copy for AI.",
  sendUnconfirmed:
    "The email service did not confirm the send, so the report may have been sent. Check with the Super Admin before you send it again.",
  screenshotTooLarge: `The screenshot is too large to send (over ${ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_BYTES / (1024 * 1024)} MB). Nothing was sent. Remove the screenshot and send the report without it.`,
  screenshotInvalid:
    "The screenshot is not a PNG image, so it was not sent. Nothing was sent. Remove it and capture it again.",
  empty: "The report is empty. Nothing was sent.",
  badFacts:
    "The report details are not in the expected form. Nothing was sent.",
  notAnEmail:
    "Enter one email address, for example reports@example.com. Nothing was saved.",
} as const;

/** What the admin client sends: the E3 report and the facts the API keeps. */
export interface AdminV2ProblemReportRequest {
  /** The redacted Markdown report (`buildProblemReport(...).text`). */
  report: string;
  /** The page's route template, never a raw path (`ProblemReport.summary.route`). */
  route: string;
  /** The API's own error code (`OFFER_CHANGED`), or null when it sent none. */
  error_code: string | null;
  /** The failing answer's `x-request-id`, or null when it carried none. */
  request_id: string | null;
  /**
   * The masked screenshot the admin added: a PNG data URL
   * (`ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_PREFIX`), at most
   * `ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_BYTES` decoded. Left out when the
   * admin added none.
   */
  screenshot?: string;
}

export interface AdminV2ProblemReportResponse {
  ok: true;
  /** The id of the record the API kept. */
  report_id: string;
}

/** `GET /admin/problem-reports/availability`: whether Send is offered. */
export interface AdminV2ProblemReportAvailability {
  available: boolean;
}

/** `GET` and `PUT /admin/problem-reports/email`: the address, for a Super Admin. */
export interface AdminV2ProblemReportEmailSetting {
  email: string | null;
  updated_at: string | null;
}

/** `PUT /admin/problem-reports/email`: an address, or null to clear it. */
export interface AdminV2ProblemReportEmailUpdate {
  email: string | null;
}

/** Why the API would refuse a report: the kinds of personal data it found. */
export type AdminV2ProblemReportLeak =
  "email" | "phone" | "token" | "member_id";

const EMAIL_LOCAL_PART =
  /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const EMAIL_DOMAIN_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const EMAIL_TOP_LEVEL_LABEL = /^[A-Za-z]{2,63}$/;

/**
 * True when `value` is exactly one email address: no name before it, no
 * list, no space, no quote, no comment and no IP literal. The caller trims
 * first: a space or a line break at either end is refused, never cut. One
 * rule behind the setting's form and its route.
 */
export function isProblemReportEmail(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (
    value.length < 3 ||
    value.length > ADMIN_V2_PROBLEM_REPORT_EMAIL_MAX_LENGTH
  ) {
    return false;
  }
  // A second "@" lands in the local part or the domain, and neither accepts it.
  const at = value.indexOf("@");
  if (at === -1) return false;
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (local.length === 0 || local.length > 64) return false;
  if (!EMAIL_LOCAL_PART.test(local)) return false;
  if (domain.length === 0 || domain.length > 253) return false;
  const labels = domain.split(".");
  if (labels.length < 2) return false;
  if (!labels.every((label) => EMAIL_DOMAIN_LABEL.test(label))) return false;
  return EMAIL_TOP_LEVEL_LABEL.test(labels[labels.length - 1]);
}

/** A route's own word: lowercase, kebab or snake case (the admin's `routeTemplate`). */
const ROUTE_WORD = /^[a-z]+(?:[-_][a-z0-9]+)*$/;
const ROUTE_QUERY_KEY = /^[A-Za-z_][\w.[\]-]{0,40}$/;
const ROUTE_MAX_CHARACTERS = 200;

/**
 * True when `value` is a route template as the E3 report writes it
 * (`routeTemplate` in the admin): `/`, route words and `:id`, and a query
 * whose keys are kept with their values dropped (`?page=…&limit=…`), or
 * `[route]` for a URL that would not parse. A raw id, a number of four
 * digits or more, a capital letter, an `@` or a query value is not one, so
 * a stored template can never hold an email, a phone number or a member id.
 */
export function isProblemReportRouteTemplate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > ROUTE_MAX_CHARACTERS) return false;
  if (value === "[route]") return true;
  const question = value.indexOf("?");
  const path = question === -1 ? value : value.slice(0, question);
  if (!path.startsWith("/")) return false;
  for (const segment of path.split("/").slice(1)) {
    if (segment === "" || segment === ":id") continue;
    if (segment.length > 48 || !ROUTE_WORD.test(segment)) return false;
    const parts = segment.split(/[-_]/);
    if (parts.some((part) => /^\d{4,}$/.test(part) || part.length > 24)) {
      return false;
    }
  }
  if (question === -1) return true;
  return value
    .slice(question + 1)
    .split("&")
    .every((pair) => {
      if (!pair.endsWith("=…")) return false;
      return ROUTE_QUERY_KEY.test(pair.slice(0, -2));
    });
}

/** True when `value` has the shape of an API error code (`OFFER_CHANGED`). */
export function isProblemReportErrorCode(value: unknown): value is string {
  return typeof value === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(value);
}

const EDGE_REQUEST_ID = /^req_[a-z2-7]{16,52}$/;

/**
 * The correlation id as the report keeps it (lower case): a UUID, which is
 * what the API sets (`normalizeRequestId`), or the edge's `req_` and base32
 * id (the admin's `errorFacts` reads both). Null for anything else.
 */
export function normalizeProblemReportRequestId(value: unknown): string | null {
  const uuid = normalizeRequestId(value);
  if (uuid !== null) return uuid;
  if (typeof value !== "string") return null;
  const lower = value.toLowerCase();
  return EDGE_REQUEST_ID.test(lower) ? lower : null;
}

/*
 * The patterns below are the admin's `redactForReport`
 * (`apps/admin/src/lib/diagnostics/redact.ts`, E3), kept in the same order,
 * so the API refuses what the redaction would have removed and nothing more.
 * `redact.contract.test.ts` in the admin feeds both the same samples and
 * checks that redacted text is never refused, so a change to one that the
 * other lacks fails there. No lookbehind: the file is read by Safari too.
 */
const CREDENTIAL_HEADER =
  /\b(set-cookie|cookie|proxy-authorization|authorization|x-api-key)(\s*[:=]\s*)([^\n]*)/gi;
const SCHEME_TOKEN = /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]+/g;
const JWT = /\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g;
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const SECRET_PAIR =
  /\b((?:access|refresh|id|auth|csrf|xsrf|session|api)?[_-]?(?:token|key|secret)|password|passwd|pwd|apikey|sessionid|sid|jwt|otp|pin)\b(["']?\s*[:=]\s*["']?)([^\s"'&,;}]+)/gi;
const UUID =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const LONG_HEX = /\b[0-9a-f]{16,}\b/gi;
const LONG_TOKEN = /(^|[^\w=-])([\w=-]{20,})(?![\w=-])/g;
const LONG_NUMBER = /(^|[^\d.])(\+?)(\(?)(\d(?:[\s().-]{0,2}\d){7,14})(?!\d)/g;

/** What the redaction writes in place of a value it removed. */
const PLACEHOLDERS: ReadonlySet<string> = new Set([
  "[email]",
  "[number]",
  "[ip]",
  "[id]",
  "[token]",
  "[amount]",
  "[personal]",
  "[redacted]",
  "…",
]);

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
 * The two lines of a report whose value is a number the builder writes
 * itself, and checks by shape, rather than free text it redacts: the
 * correlation id (a UUID is a "member id" shape) and the Bangkok time (a
 * date is a "phone" shape). Each is kept only when it has exactly the shape
 * the builder writes, so these lines cannot carry anything else.
 */
const KNOWN_FIELDS: ReadonlyArray<RegExp> = [
  /^(- Request id: )(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|req_[a-z2-7]{16,52})$/i,
  /^(- Time \(Bangkok, UTC\+7\): )\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/,
];

function withoutKnownFields(text: string): string {
  return text
    .split("\n")
    .map((raw) => {
      const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      for (const known of KNOWN_FIELDS) {
        const match = known.exec(line);
        if (match) return `${match[1]}[ok]`;
      }
      return raw;
    })
    .join("\n");
}

const LEAK_ORDER: readonly AdminV2ProblemReportLeak[] = [
  "email",
  "phone",
  "token",
  "member_id",
];

/**
 * The kinds of personal data a report still holds, in a fixed order, empty
 * when it holds none. Kinds only: the matched text never leaves this
 * function, so a caller cannot log or echo it by mistake.
 *
 * Each pattern masks what it finds before the next runs, as the redaction
 * does, so one value is one kind (a 24-character hex id is a member id, not
 * also a token). The caller checks the length first
 * (`ADMIN_V2_PROBLEM_REPORT_MAX_CHARACTERS`): the patterns are linear, but
 * the text is the admin's to send.
 */
export function findProblemReportLeaks(
  text: string,
): AdminV2ProblemReportLeak[] {
  const found = new Set<AdminV2ProblemReportLeak>();
  let rest = withoutKnownFields(String(text));

  rest = rest.replace(
    CREDENTIAL_HEADER,
    (match: string, _name: string, _glue: string, value: string) => {
      if (PLACEHOLDERS.has(value.trim())) return match;
      found.add("token");
      return " ";
    },
  );
  rest = rest.replace(SCHEME_TOKEN, () => {
    found.add("token");
    return " ";
  });
  rest = rest.replace(JWT, () => {
    found.add("token");
    return " ";
  });
  if (rest.includes("@")) {
    rest = rest.replace(EMAIL, () => {
      found.add("email");
      return " ";
    });
  }
  rest = rest.replace(
    SECRET_PAIR,
    (match: string, _key: string, _glue: string, value: string) => {
      if (PLACEHOLDERS.has(value)) return match;
      found.add("token");
      return " ";
    },
  );
  rest = rest.replace(UUID, () => {
    found.add("member_id");
    return " ";
  });
  rest = rest.replace(LONG_HEX, () => {
    found.add("member_id");
    return " ";
  });
  rest = rest.replace(
    LONG_TOKEN,
    (match: string, before: string, run: string) => {
      if (!isToken(run)) return match;
      found.add("token");
      return `${before} `;
    },
  );
  rest.replace(LONG_NUMBER, (match: string) => {
    found.add("phone");
    return match;
  });

  return LEAK_ORDER.filter((kind) => found.has(kind));
}

/*
 * The screenshot check below is plain JavaScript on purpose, like the rest of
 * this file: no `Buffer` and no `atob`, so the API, the admin's mock and the
 * browser read the same text the same way. It decodes only the bytes it
 * judges (the first 24 and the last 18 of the file), never the whole picture.
 */
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** `IHDR`: the first chunk of every PNG, 13 bytes long. */
const PNG_IHDR_HEAD = [0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52];
/** `IEND`: the last chunk of every PNG, with its fixed length and checksum. */
const PNG_IEND_CHUNK = [
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
];
/** Signature (8), IHDR chunk (25) and IEND chunk (12): no PNG is smaller. */
const PNG_MIN_BYTES = 45;
const BASE64_BODY = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * The base64 alphabet by character code: A to Z, a to z, 0 to 9, then "+" and
 * "/" are the values 0 to 63. Built from its ranges, so no run of 64 letters
 * sits in the source for a secret scanner to take for a key.
 */
const BASE64_RANGES: ReadonlyArray<readonly [string, string]> = [
  ["A", "Z"],
  ["a", "z"],
  ["0", "9"],
  ["+", "+"],
  ["/", "/"],
];
const BASE64_VALUES: number[] = new Array(128).fill(-1);
let base64Next = 0;
for (const [first, last] of BASE64_RANGES) {
  for (let code = first.charCodeAt(0); code <= last.charCodeAt(0); code += 1) {
    BASE64_VALUES[code] = base64Next;
    base64Next += 1;
  }
}

/**
 * The bytes of `text[from, to)`: whole groups of four characters, the last
 * group of the text possibly padded with `=`. The text is already checked to
 * hold only the base64 alphabet.
 */
function decodeBase64Groups(text: string, from: number, to: number): number[] {
  const bytes: number[] = [];
  for (let at = from; at < to; at += 4) {
    const third = text.charCodeAt(at + 2);
    const fourth = text.charCodeAt(at + 3);
    const padding = (third === 61 ? 1 : 0) + (fourth === 61 ? 1 : 0);
    const group =
      (BASE64_VALUES[text.charCodeAt(at)] << 18) |
      (BASE64_VALUES[text.charCodeAt(at + 1)] << 12) |
      ((third === 61 ? 0 : BASE64_VALUES[third]) << 6) |
      (fourth === 61 ? 0 : BASE64_VALUES[fourth]);
    bytes.push((group >> 16) & 255);
    if (padding < 2) bytes.push((group >> 8) & 255);
    if (padding < 1) bytes.push(group & 255);
  }
  return bytes;
}

function startsWithBytes(bytes: number[], expected: number[]): boolean {
  return expected.every((value, index) => bytes[index] === value);
}

/**
 * Whether `value` is a masked screenshot the API takes: one PNG data URL, no
 * larger than `ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_BYTES` once decoded.
 * Answers with the decoded size, or why not (`too_large` is a 413, `invalid`
 * a 400). Never the text: a caller cannot log or echo the picture by mistake.
 *
 * The bytes decide, not the prefix: the file must open with the PNG signature
 * and an `IHDR` chunk that declares a picture of 1 to 16,384 pixels a side,
 * and no more than `ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_PIXELS` in all,
 * and must end with the `IEND` chunk, so a JPEG, an SVG or a page labelled as
 * a PNG is refused, and so is a PNG with anything appended after it. The size
 * is read from the length of the text, before any other work, so a body of
 * rubbish that is too large is refused without being scanned.
 */
export function checkProblemReportScreenshot(
  value: unknown,
):
  { ok: true; bytes: number } | { ok: false; reason: "invalid" | "too_large" } {
  const invalid = { ok: false, reason: "invalid" } as const;
  if (
    typeof value !== "string" ||
    !value.startsWith(ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_PREFIX)
  ) {
    return invalid;
  }
  const text = value.slice(ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_PREFIX.length);
  if (text.length === 0 || text.length % 4 !== 0) return invalid;
  const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  const bytes = (text.length / 4) * 3 - padding;
  if (bytes > ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_BYTES) {
    return { ok: false, reason: "too_large" };
  }
  if (bytes < PNG_MIN_BYTES || !BASE64_BODY.test(text)) return invalid;

  const head = decodeBase64Groups(text, 0, 32);
  if (
    !startsWithBytes(head, PNG_SIGNATURE) ||
    !startsWithBytes(head.slice(8), PNG_IHDR_HEAD)
  ) {
    return invalid;
  }
  const width =
    ((head[16] << 24) | (head[17] << 16) | (head[18] << 8) | head[19]) >>> 0;
  const height =
    ((head[20] << 24) | (head[21] << 16) | (head[22] << 8) | head[23]) >>> 0;
  const side = ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_SIDE;
  if (width < 1 || width > side || height < 1 || height > side) return invalid;
  if (width * height > ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_PIXELS) {
    return invalid;
  }

  const tail = decodeBase64Groups(text, text.length - 24, text.length).slice(
    -12,
  );
  if (!startsWithBytes(tail, PNG_IEND_CHUNK)) return invalid;
  return { ok: true, bytes };
}
