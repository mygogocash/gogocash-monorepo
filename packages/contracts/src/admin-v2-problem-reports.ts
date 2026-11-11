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
