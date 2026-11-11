import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ADMIN_V2_PROBLEM_REPORTS_PATH,
  ADMIN_V2_PROBLEM_REPORT_AVAILABILITY_PATH,
  ADMIN_V2_PROBLEM_REPORT_DAILY_LIMIT_CODE,
  ADMIN_V2_PROBLEM_REPORT_EMAIL_PATH,
  ADMIN_V2_PROBLEM_REPORT_MAX_CHARACTERS,
  ADMIN_V2_PROBLEM_REPORT_MESSAGES,
  ADMIN_V2_PROBLEM_REPORT_NOT_CONFIGURED_CODE,
  ADMIN_V2_PROBLEM_REPORT_NOT_REDACTED_CODE,
  ADMIN_V2_PROBLEM_REPORT_PER_DAY,
  ADMIN_V2_PROBLEM_REPORT_SEND_FAILED_CODE,
  ADMIN_V2_PROBLEM_REPORT_SEND_UNCONFIRMED_CODE,
  ADMIN_V2_PROBLEM_REPORT_TOO_LARGE_CODE,
} from "@gogocash/contracts";

import { answerMockApiInProcess } from "@/lib/inProcessMockApi";
import {
  MOCK_PROBLEM_REPORT_FLOORS,
  MOCK_PROBLEM_REPORT_HEAD_OFFICE_ONLY,
  resetMockProblemReports,
  tryMockProblemReportsRequest,
} from "@/lib/mockProblemReports";

/**
 * #5710 E7: mock mode serves the four Send to Super Admin routes in the API's
 * shape, refusals and words, so Report this problem and the Problem report
 * email card behave locally as on the server. `apps/admin` does not depend on
 * `apps/api`, so the API's routes, role floors and codes are read from its
 * source; the sanity checks make a rename fail here instead of matching
 * nothing. The words come from `@gogocash/contracts` on both sides.
 */
const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);
const source = (path: string) => readFileSync(resolve(REPO_ROOT, path), "utf8");
const CONTROLLER =
  "apps/api/src/problem-report/admin-problem-reports.controller.ts";
const SERVICE = "apps/api/src/problem-report/problem-report.service.ts";

const ID = "0b1f4d1e-6f0a-4a63-9a48-3f1d2c9a7b10";
const REPORT = [
  "## GoGoCash admin problem report",
  "",
  "### The error",
  "- Words shown: Someone changed it since you opened it.",
  `- Request id: ${ID}`,
  "- Time (Bangkok, UTC+7): 2026-11-10 14:03:22",
  "",
].join("\n");
const BODY = {
  report: REPORT,
  route: "/brands/:id",
  error_code: "OFFER_CHANGED",
  request_id: ID,
};

function call(
  method: string,
  tail: string[],
  body?: unknown,
  role = "superadmin",
) {
  return tryMockProblemReportsRequest({
    method,
    path: ["admin", "problem-reports", ...tail],
    searchParams: new URLSearchParams(),
    body,
    role,
  });
}

beforeEach(() => resetMockProblemReports());
afterEach(() => vi.unstubAllEnvs());

describe("the mock reads the same routes and floors as the API", () => {
  it("uses the contract's paths", () => {
    expect(ADMIN_V2_PROBLEM_REPORTS_PATH).toBe("/admin/problem-reports");
    expect(ADMIN_V2_PROBLEM_REPORT_AVAILABILITY_PATH).toBe(
      "/admin/problem-reports/availability",
    );
    expect(ADMIN_V2_PROBLEM_REPORT_EMAIL_PATH).toBe(
      "/admin/problem-reports/email",
    );
    const controller = source(CONTROLLER);
    expect(controller).toContain("@Controller('admin/problem-reports')");
    expect(controller).toMatch(/@Post\(\)/);
    expect(controller).toMatch(/@Get\('availability'\)/);
    expect(controller).toMatch(/@Get\('email'\)/);
    expect(controller).toMatch(/@Put\('email'\)/);
  });

  it("declares each route's floor as the API's @Roles does", () => {
    const controller = source(CONTROLLER);
    for (const [method, floor] of Object.entries(MOCK_PROBLEM_REPORT_FLOORS)) {
      const handler = new RegExp(
        `@Roles\\('${floor}'\\)[\\s\\S]{0,200}?\\b(?:async )?${method}\\(`,
      );
      expect(controller, `${method} should be @Roles('${floor}')`).toMatch(
        handler,
      );
    }
  });

  it("answers with the codes the API throws, each declared once in its source", () => {
    const service = source(SERVICE);
    const codes: Record<string, string> = {
      PROBLEM_REPORT_TOO_LARGE: ADMIN_V2_PROBLEM_REPORT_TOO_LARGE_CODE,
      PROBLEM_REPORT_NOT_REDACTED: ADMIN_V2_PROBLEM_REPORT_NOT_REDACTED_CODE,
      PROBLEM_REPORT_NOT_CONFIGURED:
        ADMIN_V2_PROBLEM_REPORT_NOT_CONFIGURED_CODE,
      PROBLEM_REPORT_DAILY_LIMIT: ADMIN_V2_PROBLEM_REPORT_DAILY_LIMIT_CODE,
      PROBLEM_REPORT_SEND_FAILED: ADMIN_V2_PROBLEM_REPORT_SEND_FAILED_CODE,
      PROBLEM_REPORT_SEND_UNCONFIRMED:
        ADMIN_V2_PROBLEM_REPORT_SEND_UNCONFIRMED_CODE,
    };
    for (const [name, code] of Object.entries(codes)) {
      expect(code).toBe(name);
      expect(service).toContain(`const ${name} = '${name}';`);
    }
  });

  it("says the head-office words the API's global settings say", () => {
    expect(MOCK_PROBLEM_REPORT_HEAD_OFFICE_ONLY).toBe(
      source("apps/api/src/admin/scope/global-setting-write.ts").match(
        /const ONLY_HEAD_OFFICE =\s*'([^']+)'/,
      )![1],
    );
  });

  it("is reached through the mock router, and answers nothing outside its paths", async () => {
    expect(call("GET", ["something-else"])).toBeNull();
    expect(call("DELETE", ["email"])).toBeNull();
    expect(
      tryMockProblemReportsRequest({
        method: "GET",
        path: ["admin", "emails", "catalog"],
        searchParams: new URLSearchParams(),
        body: undefined,
      }),
    ).toBeNull();
    const routed = await answerMockApiInProcess({
      method: "GET",
      path: ["admin", "problem-reports", "availability"],
      searchParams: new URLSearchParams(),
      body: undefined,
    });
    expect(routed.status).toBe(200);
    expect(routed.body).toEqual({ available: false });
  });
});

describe("the address", () => {
  it("starts unset: availability is false, the address reads null", () => {
    expect(call("GET", ["availability"], undefined, "viewer")?.body).toEqual({
      available: false,
    });
    expect(call("GET", ["email"])?.body).toEqual({
      email: null,
      updated_at: null,
    });
  });

  it("is set, trimmed, read back to a Super Admin, and never shown to anyone else", () => {
    const saved = call("PUT", ["email"], { email: "  ops@gogocash.co " });

    expect(saved?.status).toBe(200);
    expect(saved?.body).toEqual({
      email: "ops@gogocash.co",
      updated_at: expect.any(String),
    });
    expect(call("GET", ["email"])?.body).toMatchObject({
      email: "ops@gogocash.co",
    });
    const availability = call("GET", ["availability"], undefined, "viewer");
    expect(availability?.body).toEqual({ available: true });
    expect(JSON.stringify(availability?.body)).not.toContain("@");
  });

  it.each([null, "", "   "])("is cleared by %p", (email) => {
    call("PUT", ["email"], { email: "ops@gogocash.co" });

    expect(call("PUT", ["email"], { email })?.body).toMatchObject({
      email: null,
    });
    expect(call("GET", ["availability"])?.body).toEqual({ available: false });
  });

  it("refuses what is not one address, and stores nothing", () => {
    for (const email of ["nope", "a@b.co, c@d.co", "Somchai <a@b.co>"]) {
      const refused = call("PUT", ["email"], { email });
      expect(refused).toMatchObject({
        status: 400,
        body: {
          statusCode: 400,
          message: ADMIN_V2_PROBLEM_REPORT_MESSAGES.notAnEmail,
          path: "/admin/problem-reports/email",
        },
      });
    }
    expect(call("GET", ["email"])?.body).toMatchObject({ email: null });
  });

  it("refuses a body the API's pipe refuses", () => {
    for (const body of [
      {},
      { email: 5 },
      { email: "a@b.co", extra: 1 },
      undefined,
    ]) {
      expect(call("PUT", ["email"], body)?.status).toBe(400);
    }
  });

  it("gives a Super Admin who is not head office the API's 403 and its code", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "problem-report-email:refused");

    const refused = call("PUT", ["email"], { email: "ops@gogocash.co" });

    expect(refused).toMatchObject({
      status: 403,
      body: {
        code: "GLOBAL_SETTING_COUNTRY_SCOPED",
        message: MOCK_PROBLEM_REPORT_HEAD_OFFICE_ONLY,
      },
    });
    expect(call("GET", ["email"])?.body).toMatchObject({ email: null });
  });

  it.each(["viewer", "support", "approver", "accountant"])(
    "refuses the %s role the read and the write, and lets it ask whether one is set",
    (role) => {
      expect(call("GET", ["email"], undefined, role)?.status).toBe(403);
      expect(call("PUT", ["email"], { email: "a@b.co" }, role)?.status).toBe(
        403,
      );
      expect(call("GET", ["availability"], undefined, role)?.status).toBe(200);
    },
  );
});

describe("sending", () => {
  it("answers 200 with a report id once an address is set", () => {
    call("PUT", ["email"], { email: "ops@gogocash.co" });

    const sent = call("POST", [], BODY, "viewer");

    expect(sent).toEqual({
      status: 200,
      body: { ok: true, report_id: expect.stringMatching(/^[0-9a-f]{24}$/) },
    });
  });

  it("says no address is set (503) before anything else it could refuse for lack of it", () => {
    const refused = call("POST", [], BODY, "viewer");

    expect(refused).toMatchObject({
      status: 503,
      body: {
        code: ADMIN_V2_PROBLEM_REPORT_NOT_CONFIGURED_CODE,
        message: ADMIN_V2_PROBLEM_REPORT_MESSAGES.notConfigured,
        path: "/admin/problem-reports",
      },
    });
  });

  it("refuses, in the API's order and words: size, shape of the facts, then personal data", () => {
    call("PUT", ["email"], { email: "ops@gogocash.co" });
    const filler = "x".repeat(ADMIN_V2_PROBLEM_REPORT_MAX_CHARACTERS + 1);

    expect(call("POST", [], { ...BODY, report: filler })).toMatchObject({
      status: 413,
      body: {
        code: ADMIN_V2_PROBLEM_REPORT_TOO_LARGE_CODE,
        message: ADMIN_V2_PROBLEM_REPORT_MESSAGES.tooLarge,
      },
    });
    expect(call("POST", [], { ...BODY, report: "  " })).toMatchObject({
      status: 400,
      body: { message: ADMIN_V2_PROBLEM_REPORT_MESSAGES.empty },
    });
    expect(call("POST", [], { ...BODY, route: "/a/0812345678" })).toMatchObject(
      {
        status: 400,
        body: { message: ADMIN_V2_PROBLEM_REPORT_MESSAGES.badFacts },
      },
    );
    expect(
      call("POST", [], {
        ...BODY,
        report: `${REPORT}- Words shown: call 081-234-5678`,
      }),
    ).toMatchObject({
      status: 422,
      body: {
        code: ADMIN_V2_PROBLEM_REPORT_NOT_REDACTED_CODE,
        message: ADMIN_V2_PROBLEM_REPORT_MESSAGES.notRedacted,
      },
    });
    expect(call("POST", [], { ...BODY, extra: 1 })?.status).toBe(400);
    expect(call("POST", [], { ...BODY, report: ["a"] })?.status).toBe(400);
  });

  it("allows 50 in 24 hours for everyone, then answers 429 with its code", () => {
    call("PUT", ["email"], { email: "ops@gogocash.co" });
    for (let i = 0; i < ADMIN_V2_PROBLEM_REPORT_PER_DAY; i += 1) {
      expect(call("POST", [], BODY)?.status).toBe(200);
    }

    expect(call("POST", [], BODY)).toMatchObject({
      status: 429,
      body: {
        code: ADMIN_V2_PROBLEM_REPORT_DAILY_LIMIT_CODE,
        message: ADMIN_V2_PROBLEM_REPORT_MESSAGES.dailyLimit,
      },
    });
  });

  it("gives a failed send the API's 503 and code, and counts only a send that may have gone out", () => {
    call("PUT", ["email"], { email: "ops@gogocash.co" });

    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "problem-reports:error");
    expect(call("POST", [], BODY)).toMatchObject({
      status: 503,
      body: {
        code: ADMIN_V2_PROBLEM_REPORT_SEND_FAILED_CODE,
        message: ADMIN_V2_PROBLEM_REPORT_MESSAGES.sendFailed,
      },
    });
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "problem-reports:unconfirmed");
    expect(call("POST", [], BODY)).toMatchObject({
      status: 503,
      body: {
        code: ADMIN_V2_PROBLEM_REPORT_SEND_UNCONFIRMED_CODE,
        message: ADMIN_V2_PROBLEM_REPORT_MESSAGES.sendUnconfirmed,
      },
    });
  });

  it("writes the API's error envelope: statusCode, message, code, timestamp and path", () => {
    const refused = call("POST", [], BODY, "viewer");

    expect(Object.keys(refused!.body as object).sort()).toEqual(
      ["code", "message", "path", "statusCode", "timestamp"].sort(),
    );
  });
});
