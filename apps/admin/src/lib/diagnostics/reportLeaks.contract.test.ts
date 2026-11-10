/**
 * The API refuses a report that still holds personal data (#5710 E7), with
 * `findProblemReportLeaks` from `@gogocash/contracts`. That check shares the
 * redaction's patterns (`redact.ts`, E3) but not its code, so this file keeps
 * them honest against each other from the admin's side, where both are
 * importable:
 *
 * 1. A report the real builder wrote, from a page, a network log, a console
 *    and a server answer that all carry personal data, is accepted. If the
 *    builder ever writes a line the API would refuse, Send would fail for
 *    every admin; this goes red first.
 * 2. For every kind of personal data, what the redaction leaves is accepted,
 *    and the raw value is refused. A pattern added to one side only, or
 *    loosened on the redaction side, fails here.
 */
import { AxiosError, AxiosHeaders } from "axios";
import { describe, expect, it } from "vitest";
import {
  findProblemReportLeaks,
  isProblemReportErrorCode,
  isProblemReportRouteTemplate,
  normalizeProblemReportRequestId,
  type AdminV2ProblemReportLeak,
} from "@gogocash/contracts";

import {
  buildProblemReport,
  type ReportEnvironment,
} from "@/redesign/ui/problemReport";

import { personalValues, redactForReport } from "./redact";

const REQUEST_ID = "0b1f4d1e-6f0a-4a63-9a48-3f1d2c9a7b10";
const NOW = Date.UTC(2026, 10, 10, 7, 3, 22);
const MEMBER_ID = "66f1c2a9e4b07d3a1c5e8f20";
const JWT = [
  btoa(JSON.stringify({ alg: "HS256" })).replace(/=+$/, ""),
  btoa(JSON.stringify({ sub: MEMBER_ID })).replace(/=+$/, ""),
  btoa("signature-value-123").replace(/=+$/, ""),
].join(".");

const PLANTED_WORDS = [
  "Somchai Jaidee",
  "somchai.j@example.com",
  "081-234-5678",
  MEMBER_ID,
  `Bearer ${JWT}`,
  "7c9e6679-7425-40de-944b-e07fc1f90ae7",
].join(" ");

function env(overrides: Partial<ReportEnvironment> = {}): ReportEnvironment {
  const personal = personalValues(["Somchai Jaidee"]);
  return {
    now: NOW,
    pageUrl: `/members/${MEMBER_ID}/conversions?phone=0812345678&q=somchai`,
    buildSha: "54454f3e1afdf73f87259bb47179f262cedf43bd",
    role: "superadmin",
    scopeKind: "country",
    designMix: "all",
    apiMode: "real",
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
    viewport: { width: 1440, height: 900 },
    theme: "dark",
    calls: [
      {
        at: NOW - 6000,
        method: "GET",
        route: `/admin/members/${MEMBER_ID}?phone=0812345678`,
        status: 200,
        outcome: null,
        durationMs: 95,
      },
      {
        at: NOW - 1000,
        method: "PATCH",
        route: `/admin/withdraw/${MEMBER_ID}/approve`,
        status: 409,
        outcome: null,
        durationMs: 182,
      },
    ],
    failingCall: {
      at: NOW - 1000,
      method: "PATCH",
      route: `/admin/withdraw/${MEMBER_ID}/approve`,
      status: 409,
      outcome: null,
      durationMs: 182,
    },
    consoleErrors: [
      {
        at: NOW - 500,
        message: `Failed for ${PLANTED_WORDS}`,
        count: 2,
      },
    ],
    personal,
    ...overrides,
  };
}

function conflict() {
  return new AxiosError(
    "Request failed with status code 409",
    AxiosError.ERR_BAD_REQUEST,
    undefined,
    undefined,
    {
      status: 409,
      statusText: "",
      data: {
        statusCode: 409,
        message: `Somchai Jaidee (somchai.j@example.com, 081-234-5678) changed it. ${PLANTED_WORDS}`,
        code: "OFFER_CHANGED",
        timestamp: "2026-11-10T07:03:22.000Z",
        path: "/admin/withdraw/x/approve",
      },
      headers: new AxiosHeaders({ "x-request-id": REQUEST_ID }),
      config: { headers: new AxiosHeaders() },
    },
  );
}

describe("a report the builder wrote is never refused by the API", () => {
  for (const delivery of ["copy", "send"] as const) {
    it(`accepts the ${delivery} report of an error whose page, logs and answer carry personal data`, () => {
      const report = buildProblemReport(
        {
          error: conflict(),
          op: "write",
          subject: `Approve for ${PLANTED_WORDS}`,
          delivery,
        },
        env(),
      );

      // The planted values are gone, so the API has nothing to refuse...
      expect(report.text).not.toMatch(/somchai|jaidee|0812345678|81-234/i);
      expect(report.text).not.toContain(MEMBER_ID);
      expect(report.text).not.toContain("example.com");
      expect(findProblemReportLeaks(report.text)).toEqual([]);
      // ...the request id and the Bangkok time stay, in the lines the API exempts.
      expect(report.text).toContain(`- Request id: ${REQUEST_ID}`);
      expect(report.text).toContain(
        "- Time (Bangkok, UTC+7): 2026-11-10 14:03:22",
      );
      // ...and the facts the API keeps pass the shapes it checks.
      expect(isProblemReportRouteTemplate(report.summary.route)).toBe(true);
      expect(isProblemReportErrorCode(report.summary.errorCode)).toBe(true);
      expect(normalizeProblemReportRequestId(report.summary.requestId)).toBe(
        REQUEST_ID,
      );
    });
  }

  it("accepts a report with no answer, no id and no calls", () => {
    const report = buildProblemReport(
      { error: new Error("Network Error"), op: "write", delivery: "send" },
      env({ calls: [], failingCall: null, consoleErrors: [], buildSha: null }),
    );

    expect(findProblemReportLeaks(report.text)).toEqual([]);
  });

  it("says in its own sentence how it left the browser, and never both", () => {
    const copied = buildProblemReport({ error: conflict() }, env());
    const sent = buildProblemReport(
      { error: conflict(), delivery: "send" },
      env(),
    );

    expect(copied.text).toContain(
      "This report was only copied: nothing was sent.",
    );
    expect(copied.text).not.toContain("Send to Super Admin");
    expect(sent.text).toContain(
      "It was sent by the admin who pressed Send to Super Admin.",
    );
    expect(sent.text).not.toContain("only copied");
  });
});

/** Raw values of each kind, as an admin's page, log or server could hold them. */
const SAMPLES: Array<[AdminV2ProblemReportLeak, string]> = [
  ["email", "somchai.j@example.com"],
  ["email", "Somchai.J+test@Mail.Example.co.th"],
  ["phone", "0812345678"],
  ["phone", "081-234-5678"],
  ["phone", "081 234 5678"],
  ["phone", "+66 81 234 5678"],
  ["phone", "(081) 234-5678"],
  ["phone", "+84 90 123 4567"],
  ["phone", "66812345678"],
  ["phone", "user_0812345678"],
  ["token", JWT],
  ["token", `Bearer ${JWT}`],
  ["token", "Bearer abc123def456"],
  ["token", "token=abc123xyz"],
  ["token", "access_token: abc123xyz"],
  ["token", 'password="hunter2"'],
  ["token", "api_key=sk_live_51Habcdef1234567890abcdefgh"],
  ["token", "Authorization: Basic dXNlcjpwYXNz"],
  ["token", "Cookie: session=abc123"],
  ["token", "sk_live_51Habcdef1234567890abcdefgh"],
  ["member_id", MEMBER_ID],
  ["member_id", "7c9e6679-7425-40de-944b-e07fc1f90ae7"],
  ["member_id", "0123456789abcdef0123456789abcdef"],
  ["member_id", "a1b2c3d4e5f6a7b8c9d0e1f2a3b4"],
];

describe("the API and the redaction agree on what personal data is", () => {
  it.each(SAMPLES)(
    "%s %j: the raw value is refused and what the redaction leaves is not",
    (kind, sample) => {
      const line = (value: string) => `- Words shown: ${value}`;

      expect(findProblemReportLeaks(line(sample))).toContain(kind);
      expect(sample).not.toBe(redactForReport(sample));
      expect(findProblemReportLeaks(line(redactForReport(sample)))).toEqual([]);
    },
  );

  it("accepts what the redaction leaves of every sample at once", () => {
    const all = SAMPLES.map(([, sample]) => sample).join("\n- Words shown: ");

    expect(findProblemReportLeaks(`- Words shown: ${all}`)).not.toEqual([]);
    expect(
      findProblemReportLeaks(
        `- Words shown: ${redactForReport(all.split("\n- Words shown: ").join(" | "))}`,
      ),
    ).toEqual([]);
  });
});
