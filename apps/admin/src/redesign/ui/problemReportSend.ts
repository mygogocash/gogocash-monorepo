import {
  ADMIN_V2_PROBLEM_REPORT_DAILY_LIMIT_CODE,
  ADMIN_V2_PROBLEM_REPORT_NOT_CONFIGURED_CODE,
  ADMIN_V2_PROBLEM_REPORT_NOT_REDACTED_CODE,
  ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_INVALID_CODE,
  ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_TOO_LARGE_CODE,
  ADMIN_V2_PROBLEM_REPORT_SEND_FAILED_CODE,
  ADMIN_V2_PROBLEM_REPORT_SEND_UNCONFIRMED_CODE,
  ADMIN_V2_PROBLEM_REPORT_TOO_LARGE_CODE,
  isProblemReportErrorCode,
  isProblemReportRouteTemplate,
  normalizeProblemReportRequestId,
} from "@gogocash/contracts";

import {
  fetchProblemReportAvailability,
  postProblemReport,
} from "@/lib/problemReportsApi";

import {
  describeError,
  errorFacts,
  serverWordsOf,
  type ErrorCaseKind,
} from "./errorCases";
import type { ProblemReport } from "./problemReport";

/**
 * Send to Super Admin (#5710 E7), the browser's half: whether Send is offered
 * at all, the send itself, and the words for a send that did not go through.
 * The report is the one `buildProblemReport` writes for Copy for AI (with
 * `delivery: "send"`), so the two never say different things.
 */

let knownAvailability: boolean | null = null;
let loadingAvailability: Promise<boolean> | null = null;

/** The last answer to "is an address set", or null before the first one. */
export function knownProblemReportAvailability(): boolean | null {
  return knownAvailability;
}

/**
 * Asks the server whether an address is set, each time the panel opens
 * (concurrent opens share one request). Any failure reads as "not set": Send
 * stays hidden and Copy for AI still works, so a custom role the route refuses
 * or a server that does not answer never shows a button that cannot work.
 */
export function loadProblemReportAvailability(): Promise<boolean> {
  if (loadingAvailability) return loadingAvailability;
  const request: Promise<boolean> = readAvailability().finally(() => {
    // Only this request's own entry: one from before a reset must not clear
    // the newer request that replaced it.
    if (loadingAvailability === request) loadingAvailability = null;
  });
  loadingAvailability = request;
  return request;
}

async function readAvailability(): Promise<boolean> {
  try {
    knownAvailability = (await fetchProblemReportAvailability()).available;
  } catch {
    knownAvailability = false;
  }
  return knownAvailability;
}

/** The address was just changed: the next open asks again. */
export function forgetProblemReportAvailability(): void {
  knownAvailability = null;
}

/** Forgets both (tests). */
export function resetProblemReportSendForTests(): void {
  knownAvailability = null;
  loadingAvailability = null;
}

/**
 * Sends the report and the three facts the API keeps. Each fact is sent only
 * in the shape the API checks (`@gogocash/contracts`), else as "not known",
 * so a value the redaction reshaped never turns a good report into a 400.
 *
 * `screenshot` (E4) is the masked picture the admin added, as a PNG data URL;
 * the key is left out of the body when there is none, so a send without one is
 * exactly the E7 body. The picture goes nowhere else: not into the report text
 * (`ProblemReport.text` is what Copy for AI copies) and not into a log.
 */
export async function sendProblemReport(
  report: ProblemReport,
  screenshot?: string,
): Promise<void> {
  const { route, errorCode, requestId } = report.summary;
  await postProblemReport({
    report: report.text,
    route: isProblemReportRouteTemplate(route) ? route : "[route]",
    error_code:
      errorCode !== null && isProblemReportErrorCode(errorCode)
        ? errorCode
        : null,
    request_id: normalizeProblemReportRequestId(requestId),
    ...(screenshot ? { screenshot } : {}),
  });
}

/** The codes whose words the API wrote for this route ("Nothing was sent."). */
const OWN_CODES: ReadonlySet<string> = new Set([
  ADMIN_V2_PROBLEM_REPORT_TOO_LARGE_CODE,
  ADMIN_V2_PROBLEM_REPORT_NOT_REDACTED_CODE,
  ADMIN_V2_PROBLEM_REPORT_NOT_CONFIGURED_CODE,
  ADMIN_V2_PROBLEM_REPORT_DAILY_LIMIT_CODE,
  ADMIN_V2_PROBLEM_REPORT_SEND_FAILED_CODE,
  ADMIN_V2_PROBLEM_REPORT_SEND_UNCONFIRMED_CODE,
  ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_TOO_LARGE_CODE,
  ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_INVALID_CODE,
]);

export type SendFailure = {
  /** What happened and what to do, in plain words. */
  words: string;
  /** For support: "HTTP 503 · PROBLEM_REPORT_SEND_FAILED". */
  code: string;
  /** The failed call's `x-request-id`, drawn as "Ref: <id>"; null when none came. */
  requestId: string | null;
};

const WORDS_BY_KIND: Record<Exclude<ErrorCaseKind, "refused">, string> = {
  noAnswer:
    "No answer came back, so the report may have been sent. Check with the Super Admin before you send it again.",
  offline: "You are offline. Nothing was sent.",
  sessionExpired:
    "Your session ended. Sign in again, then send it. Nothing was sent.",
  rateLimited:
    "Too many reports were sent just now. Nothing was sent. Try again in a few minutes.",
  validation:
    "The report could not be sent. Nothing was sent. Use Copy for AI instead.",
  notFound:
    "The report could not be sent. Nothing was sent. Use Copy for AI instead.",
  conflict:
    "The report could not be sent. Nothing was sent. Use Copy for AI instead.",
  server:
    "The report could not be sent. Nothing was sent. Try again later, or use Copy for AI.",
};

/**
 * The words for a send that did not go through, honest about what the server
 * confirmed (rule 9): the API's own words when it wrote them for this route
 * (they already say "Nothing was sent" or "may have been sent"), a refusal's
 * words as the server wrote them, and otherwise a fixed sentence per case. A
 * timeout, a gateway answer or an empty one says the report may have been
 * sent, never "nothing was sent".
 */
export function describeSendFailure(error: unknown): SendFailure {
  const shown = describeError(error, { op: "write" });
  const code = errorFacts(error).code;
  const own =
    code !== null && OWN_CODES.has(code) ? serverWordsOf(error) : null;
  const words =
    own ?? (shown.kind === "refused" ? shown.title : WORDS_BY_KIND[shown.kind]);
  return { words, code: shown.code, requestId: shown.requestId };
}
