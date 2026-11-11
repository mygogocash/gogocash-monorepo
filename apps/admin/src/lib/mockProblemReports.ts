/**
 * #5710 E7 mock: answers the four Send to Super Admin routes (typed in
 * `packages/contracts/src/admin-v2-problem-reports.ts`) so the Report this
 * problem panel and the Problem report email card behave in mock mode as they
 * do on the API. Fixture-only; `/api/backend` (real API) never reaches this
 * module.
 *
 *   GET  /admin/problem-reports/availability  `viewer`: { available }, never the address
 *   GET  /admin/problem-reports/email         Super Admin: { email, updated_at }
 *   PUT  /admin/problem-reports/email         Super Admin: sets or clears (null)
 *   POST /admin/problem-reports               `viewer`: sends one redacted report
 *
 * The API's checks run here on the same shared functions, so a refusal is the
 * API's refusal: the size cap, the shape of the facts, the masked screenshot
 * (a PNG by its bytes, at most 2 MiB: `checkProblemReportScreenshot`), the
 * personal data check, no address set (503), and 50 in 24 hours (429). Nothing
 * is emailed, and a screenshot is checked and dropped: it is never kept.
 * Not modelled: the 5-an-hour limit per admin, and the head-office-only rule
 * (see the fixture switch). The words are the API's, from `@gogocash/contracts`.
 *
 * The address starts unset, as on a new database, so Send to Super Admin is
 * hidden until a Super Admin sets one on Alert routing.
 *
 * Fixture switch: NEXT_PUBLIC_ADMIN_V2_MOCK, read on every request, a comma
 * list of <key>:<state>:
 *   problem-report-email:refused   PUT answers 403 GLOBAL_SETTING_COUNTRY_SCOPED
 *                                  (what a region lead or a country team gets)
 *   problem-reports:error          POST answers 503 PROBLEM_REPORT_SEND_FAILED
 *   problem-reports:unconfirmed    POST answers 503 PROBLEM_REPORT_SEND_UNCONFIRMED
 * "*" applies to every key; an exact key wins. Example:
 *   NEXT_PUBLIC_ADMIN_V2_MOCK="problem-reports:error" npm run dev
 *
 * Errors use the API's envelope (`SanitisedExceptionFilter`): `statusCode`,
 * one `message` string, the allowlisted `code` when there is one, `timestamp`
 * and `path`.
 */
import {
  ADMIN_V2_PROBLEM_REPORT_DAILY_LIMIT_CODE,
  ADMIN_V2_PROBLEM_REPORT_MAX_CHARACTERS,
  ADMIN_V2_PROBLEM_REPORT_MESSAGES,
  ADMIN_V2_PROBLEM_REPORT_NOT_CONFIGURED_CODE,
  ADMIN_V2_PROBLEM_REPORT_NOT_REDACTED_CODE,
  ADMIN_V2_PROBLEM_REPORT_PER_DAY,
  ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_INVALID_CODE,
  ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_TOO_LARGE_CODE,
  ADMIN_V2_PROBLEM_REPORT_SEND_FAILED_CODE,
  ADMIN_V2_PROBLEM_REPORT_SEND_UNCONFIRMED_CODE,
  ADMIN_V2_PROBLEM_REPORT_TOO_LARGE_CODE,
  checkProblemReportScreenshot,
  findProblemReportLeaks,
  isProblemReportEmail,
  isProblemReportErrorCode,
  isProblemReportRouteTemplate,
  normalizeProblemReportRequestId,
} from "@gogocash/contracts";

import { meetsApiRoleFloor } from "@/lib/rbac/roles";

// Structural copies of mockApiCore's MockApiInput and MockApiResult (a type
// import from mockApiCore would close a cycle).
type MockApiInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
  role?: string;
};
type MockApiResult = { status: number; body: unknown };

const FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";
/** The words of `requireGlobalSettingWrite` (the API's `global-setting-write.ts`). */
export const MOCK_PROBLEM_REPORT_HEAD_OFFICE_ONLY =
  "This setting applies to every country, so only head office can change it. Nothing was saved.";
const DAY_MS = 24 * 60 * 60 * 1000;

/** Each route's role floor, as the API's `@Roles` declares it (the parity test pins them). */
export const MOCK_PROBLEM_REPORT_FLOORS = {
  send: "viewer",
  availability: "viewer",
  readEmail: "superadmin",
  updateEmail: "superadmin",
} as const;

let address: string | null = null;
let updatedAt: string | null = null;
let sentAt: number[] = [];

/** Forgets the address and the sends (tests). */
export function resetMockProblemReports(): void {
  address = null;
  updatedAt = null;
  sentAt = [];
}

function fixtureState(key: string): string | null {
  const entries = (process.env.NEXT_PUBLIC_ADMIN_V2_MOCK ?? "")
    .split(",")
    .map((entry) => entry.trim().split(":"));
  const exact = entries.find(([entryKey]) => entryKey === key);
  const any = entries.find(([entryKey]) => entryKey === "*");
  return (exact ?? any)?.[1] ?? null;
}

function apiError(
  status: number,
  message: string,
  path: string,
  code?: string,
): MockApiResult {
  return {
    status,
    body: {
      statusCode: status,
      message,
      ...(code ? { code } : {}),
      timestamp: new Date().toISOString(),
      path,
    },
  };
}

function randomHex24(): string {
  return Array.from({ length: 24 }, () =>
    Math.floor(Math.random() * 16).toString(16),
  ).join("");
}

function sendReport(body: unknown, path: string): MockApiResult {
  const fields =
    typeof body === "object" && body !== null
      ? (body as Record<string, unknown>)
      : {};
  const allowed = new Set([
    "report",
    "route",
    "error_code",
    "request_id",
    "screenshot",
  ]);
  const textOrNull = (value: unknown) =>
    value === undefined || value === null || typeof value === "string";
  if (
    typeof fields.report !== "string" ||
    typeof fields.route !== "string" ||
    !textOrNull(fields.error_code) ||
    !textOrNull(fields.request_id) ||
    !textOrNull(fields.screenshot) ||
    Object.keys(fields).some((key) => !allowed.has(key))
  ) {
    return apiError(400, "Bad Request", path);
  }
  const report = fields.report;
  if (report.length > ADMIN_V2_PROBLEM_REPORT_MAX_CHARACTERS) {
    return apiError(
      413,
      ADMIN_V2_PROBLEM_REPORT_MESSAGES.tooLarge,
      path,
      ADMIN_V2_PROBLEM_REPORT_TOO_LARGE_CODE,
    );
  }
  if (report.trim() === "") {
    return apiError(400, ADMIN_V2_PROBLEM_REPORT_MESSAGES.empty, path);
  }
  const errorCode = (fields.error_code as string | null | undefined) ?? null;
  const requestId = (fields.request_id as string | null | undefined) ?? null;
  if (
    !isProblemReportRouteTemplate(fields.route) ||
    (errorCode !== null && !isProblemReportErrorCode(errorCode)) ||
    (requestId !== null && normalizeProblemReportRequestId(requestId) === null)
  ) {
    return apiError(400, ADMIN_V2_PROBLEM_REPORT_MESSAGES.badFacts, path);
  }
  // The API's order: the report's size, its facts, then the screenshot (its
  // size and then its bytes), then the personal data check. `=== false`, not
  // `!checked.ok`, as in the API's non-strict program.
  if (typeof fields.screenshot === "string") {
    const checked = checkProblemReportScreenshot(fields.screenshot);
    if (checked.ok === false) {
      return checked.reason === "too_large"
        ? apiError(
            413,
            ADMIN_V2_PROBLEM_REPORT_MESSAGES.screenshotTooLarge,
            path,
            ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_TOO_LARGE_CODE,
          )
        : apiError(
            400,
            ADMIN_V2_PROBLEM_REPORT_MESSAGES.screenshotInvalid,
            path,
            ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_INVALID_CODE,
          );
    }
  }
  if (findProblemReportLeaks(report).length > 0) {
    return apiError(
      422,
      ADMIN_V2_PROBLEM_REPORT_MESSAGES.notRedacted,
      path,
      ADMIN_V2_PROBLEM_REPORT_NOT_REDACTED_CODE,
    );
  }
  if (address === null) {
    return apiError(
      503,
      ADMIN_V2_PROBLEM_REPORT_MESSAGES.notConfigured,
      path,
      ADMIN_V2_PROBLEM_REPORT_NOT_CONFIGURED_CODE,
    );
  }
  const now = Date.now();
  sentAt = sentAt.filter((at) => at > now - DAY_MS);
  if (sentAt.length >= ADMIN_V2_PROBLEM_REPORT_PER_DAY) {
    return apiError(
      429,
      ADMIN_V2_PROBLEM_REPORT_MESSAGES.dailyLimit,
      path,
      ADMIN_V2_PROBLEM_REPORT_DAILY_LIMIT_CODE,
    );
  }
  const state = fixtureState("problem-reports");
  if (state === "error") {
    return apiError(
      503,
      ADMIN_V2_PROBLEM_REPORT_MESSAGES.sendFailed,
      path,
      ADMIN_V2_PROBLEM_REPORT_SEND_FAILED_CODE,
    );
  }
  if (state === "unconfirmed") {
    sentAt.push(now);
    return apiError(
      503,
      ADMIN_V2_PROBLEM_REPORT_MESSAGES.sendUnconfirmed,
      path,
      ADMIN_V2_PROBLEM_REPORT_SEND_UNCONFIRMED_CODE,
    );
  }
  sentAt.push(now);
  return { status: 200, body: { ok: true, report_id: randomHex24() } };
}

function putEmail(body: unknown, path: string): MockApiResult {
  const fields =
    typeof body === "object" && body !== null
      ? (body as Record<string, unknown>)
      : null;
  if (
    fields === null ||
    Object.keys(fields).some((key) => key !== "email") ||
    !("email" in fields) ||
    (fields.email !== null && typeof fields.email !== "string")
  ) {
    return apiError(400, "Bad Request", path);
  }
  if (fixtureState("problem-report-email") === "refused") {
    return apiError(
      403,
      MOCK_PROBLEM_REPORT_HEAD_OFFICE_ONLY,
      path,
      "GLOBAL_SETTING_COUNTRY_SCOPED",
    );
  }
  const trimmed = fields.email === null ? "" : fields.email.trim();
  if (trimmed !== "" && !isProblemReportEmail(trimmed)) {
    return apiError(400, ADMIN_V2_PROBLEM_REPORT_MESSAGES.notAnEmail, path);
  }
  address = trimmed === "" ? null : trimmed;
  updatedAt = new Date().toISOString();
  return { status: 200, body: { email: address, updated_at: updatedAt } };
}

/** Answers the four Send to Super Admin routes, or returns null for every other route. */
export function tryMockProblemReportsRequest(
  input: MockApiInput,
): MockApiResult | null {
  const [admin, reports, tail, ...rest] = input.path;
  if (admin !== "admin" || reports !== "problem-reports") return null;
  const method = input.method.toUpperCase();
  const role = input.role ?? "viewer";
  const path = `/${input.path.join("/")}`;
  const floorOk = (floor: "viewer" | "superadmin") =>
    meetsApiRoleFloor(role, floor);

  if (tail === undefined && rest.length === 0 && method === "POST") {
    if (!floorOk(MOCK_PROBLEM_REPORT_FLOORS.send)) {
      return apiError(403, FORBIDDEN_MESSAGE, path);
    }
    return sendReport(input.body, path);
  }
  if (tail === "availability" && rest.length === 0 && method === "GET") {
    if (!floorOk(MOCK_PROBLEM_REPORT_FLOORS.availability)) {
      return apiError(403, FORBIDDEN_MESSAGE, path);
    }
    return { status: 200, body: { available: address !== null } };
  }
  if (tail === "email" && rest.length === 0 && method === "GET") {
    if (!floorOk(MOCK_PROBLEM_REPORT_FLOORS.readEmail)) {
      return apiError(403, FORBIDDEN_MESSAGE, path);
    }
    return { status: 200, body: { email: address, updated_at: updatedAt } };
  }
  if (tail === "email" && rest.length === 0 && method === "PUT") {
    if (!floorOk(MOCK_PROBLEM_REPORT_FLOORS.updateEmail)) {
      return apiError(403, FORBIDDEN_MESSAGE, path);
    }
    return putEmail(input.body, path);
  }
  return null;
}
