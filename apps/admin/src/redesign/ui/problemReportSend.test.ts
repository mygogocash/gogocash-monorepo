/**
 * Send to Super Admin, the browser's half (#5710 E7): whether Send is offered,
 * the request the report becomes, and the words for a send that failed.
 */
import { AxiosError, AxiosHeaders } from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  fetchProblemReportAvailability: vi.fn(),
  postProblemReport: vi.fn(),
}));
vi.mock("@/lib/problemReportsApi", () => api);

import { EmptyAnswerError } from "./errorCases";
import type { ProblemReport } from "./problemReport";
import {
  describeSendFailure,
  forgetProblemReportAvailability,
  knownProblemReportAvailability,
  loadProblemReportAvailability,
  resetProblemReportSendForTests,
  sendProblemReport,
} from "./problemReportSend";

const REQUEST_ID = "0b1f4d1e-6f0a-4a63-9a48-3f1d2c9a7b10";

function report(
  summary: Partial<ProblemReport["summary"]> = {},
): ProblemReport {
  return {
    text: "## GoGoCash admin problem report\n",
    summary: {
      caseKind: "conflict",
      route: "/brands/:id",
      status: 409,
      errorCode: "OFFER_CHANGED",
      requestId: REQUEST_ID,
      ...summary,
    },
  };
}

function answer(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return new AxiosError(
    `Request failed with status code ${status}`,
    status < 500 ? AxiosError.ERR_BAD_REQUEST : AxiosError.ERR_BAD_RESPONSE,
    undefined,
    undefined,
    {
      status,
      statusText: "",
      data: body,
      headers: new AxiosHeaders(headers),
      config: { headers: new AxiosHeaders() },
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  resetProblemReportSendForTests();
});
afterEach(() => resetProblemReportSendForTests());

describe("whether Send to Super Admin is offered", () => {
  it("is not known before the first answer", () => {
    expect(knownProblemReportAvailability()).toBeNull();
  });

  it("keeps the server's answer, true or false", async () => {
    api.fetchProblemReportAvailability.mockResolvedValueOnce({
      available: true,
    });
    await expect(loadProblemReportAvailability()).resolves.toBe(true);
    expect(knownProblemReportAvailability()).toBe(true);

    api.fetchProblemReportAvailability.mockResolvedValueOnce({
      available: false,
    });
    await expect(loadProblemReportAvailability()).resolves.toBe(false);
    expect(knownProblemReportAvailability()).toBe(false);
  });

  it("reads any failure as not set, so Send stays hidden and Copy for AI is left", async () => {
    api.fetchProblemReportAvailability.mockResolvedValueOnce({
      available: true,
    });
    await loadProblemReportAvailability();
    api.fetchProblemReportAvailability.mockRejectedValueOnce(
      answer(403, { message: "No." }),
    );

    await expect(loadProblemReportAvailability()).resolves.toBe(false);
    expect(knownProblemReportAvailability()).toBe(false);
  });

  it("asks again on every open, but shares one request among opens that overlap", async () => {
    let finish: (value: { available: boolean }) => void = () => {};
    api.fetchProblemReportAvailability.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const first = loadProblemReportAvailability();
    const second = loadProblemReportAvailability();
    expect(api.fetchProblemReportAvailability).toHaveBeenCalledTimes(1);
    finish({ available: true });
    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);

    api.fetchProblemReportAvailability.mockResolvedValueOnce({
      available: false,
    });
    await loadProblemReportAvailability();
    expect(api.fetchProblemReportAvailability).toHaveBeenCalledTimes(2);
  });

  it("never lets a request from before a reset clear the newer one that replaced it", async () => {
    let finishFirst: (value: { available: boolean }) => void = () => {};
    let finishSecond: (value: { available: boolean }) => void = () => {};
    api.fetchProblemReportAvailability
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishFirst = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishSecond = resolve;
        }),
      );
    const first = loadProblemReportAvailability();
    resetProblemReportSendForTests();
    const second = loadProblemReportAvailability();
    expect(api.fetchProblemReportAvailability).toHaveBeenCalledTimes(2);

    finishFirst({ available: false });
    await first;
    // The second request is still the shared one: no third request starts.
    const third = loadProblemReportAvailability();
    expect(api.fetchProblemReportAvailability).toHaveBeenCalledTimes(2);

    finishSecond({ available: true });
    await expect(Promise.all([second, third])).resolves.toEqual([true, true]);
  });

  it("forgets the answer when the address changes", async () => {
    api.fetchProblemReportAvailability.mockResolvedValueOnce({
      available: true,
    });
    await loadProblemReportAvailability();

    forgetProblemReportAvailability();

    expect(knownProblemReportAvailability()).toBeNull();
  });
});

describe("sendProblemReport", () => {
  it("posts the report text and the three facts", async () => {
    api.postProblemReport.mockResolvedValueOnce({ ok: true, report_id: "r1" });

    await sendProblemReport(report());

    expect(api.postProblemReport).toHaveBeenCalledWith({
      report: "## GoGoCash admin problem report\n",
      route: "/brands/:id",
      error_code: "OFFER_CHANGED",
      request_id: REQUEST_ID,
    });
  });

  it("sends a fact only in the shape the API checks, else as not known", async () => {
    api.postProblemReport.mockResolvedValue({ ok: true, report_id: "r1" });

    await sendProblemReport(
      report({
        route: "/brands/[id]/x?page=1",
        errorCode: "offer_changed",
        requestId: "not-an-id",
      }),
    );
    await sendProblemReport(
      report({ route: "/", errorCode: null, requestId: null }),
    );
    await sendProblemReport(report({ requestId: REQUEST_ID.toUpperCase() }));

    expect(api.postProblemReport.mock.calls.map(([body]) => body)).toEqual([
      expect.objectContaining({
        route: "[route]",
        error_code: null,
        request_id: null,
      }),
      expect.objectContaining({
        route: "/",
        error_code: null,
        request_id: null,
      }),
      expect.objectContaining({ request_id: REQUEST_ID }),
    ]);
  });

  it("lets a failure through for the panel to read", async () => {
    api.postProblemReport.mockRejectedValueOnce(answer(503, {}));

    await expect(sendProblemReport(report())).rejects.toBeInstanceOf(
      AxiosError,
    );
  });
});

describe("describeSendFailure: honest about what the server confirmed", () => {
  it.each([
    [
      "the report was over the size cap",
      answer(413, {
        statusCode: 413,
        code: "PROBLEM_REPORT_TOO_LARGE",
        message: "The report is too large to send. Nothing was sent.",
      }),
      "The report is too large to send. Nothing was sent.",
    ],
    [
      "the API found personal data again",
      answer(422, {
        statusCode: 422,
        code: "PROBLEM_REPORT_NOT_REDACTED",
        message:
          "The report still looks like it holds personal data. Nothing was sent.",
      }),
      "The report still looks like it holds personal data. Nothing was sent.",
    ],
    [
      "50 went out today (a 429 the kit would give no words)",
      answer(429, {
        statusCode: 429,
        code: "PROBLEM_REPORT_DAILY_LIMIT",
        message: "50 problem reports were already sent. Nothing was sent.",
      }),
      "50 problem reports were already sent. Nothing was sent.",
    ],
    [
      "no address is set",
      answer(503, {
        statusCode: 503,
        code: "PROBLEM_REPORT_NOT_CONFIGURED",
        message: "No problem report email is set. Nothing was sent.",
      }),
      "No problem report email is set. Nothing was sent.",
    ],
    [
      "the email may have been delivered",
      answer(503, {
        statusCode: 503,
        code: "PROBLEM_REPORT_SEND_UNCONFIRMED",
        message: "The report may have been sent.",
      }),
      "The report may have been sent.",
    ],
  ])("says what the API said when %s", (_name, error, words) => {
    expect(describeSendFailure(error).words).toBe(words);
  });

  it("does not show the words of a 503 that carries no code of this route, and says the report may have been sent", () => {
    // A real envelope of the API's own (statusCode, message, timestamp, path).
    // A write's 5xx with no code that says it was refused before the write
    // may have gone through (the kit's rule), so the report may have been sent.
    const shown = describeSendFailure(
      answer(503, {
        statusCode: 503,
        message: "Cannot connect to mongo://x",
        timestamp: "2026-11-10T14:03:22.000Z",
        path: "/admin/problem-reports",
      }),
    );

    expect(shown.words).toContain("may have been sent");
    expect(shown.words).not.toContain("mongo");
    expect(shown.words).not.toContain("Nothing was sent");
  });

  it("never says nothing was sent when no answer came back", () => {
    for (const error of [
      new AxiosError("timeout of 10000ms exceeded", "ECONNABORTED"),
      new EmptyAnswerError({ headers: {} }),
      answer(502, "<html>Bad gateway</html>"),
      answer(504, ""),
    ]) {
      const shown = describeSendFailure(error);
      expect(shown.words).toContain("may have been sent");
      expect(shown.words).not.toContain("Nothing was sent");
    }
  });

  it("keeps a refusal's own words and the support code and Ref of the failed call", () => {
    const shown = describeSendFailure(
      answer(
        403,
        {
          statusCode: 403,
          message: "You don't have permission for this action.",
        },
        { "x-request-id": REQUEST_ID },
      ),
    );

    expect(shown.words).toBe("You don't have permission for this action.");
    expect(shown.code).toBe("HTTP 403");
    expect(shown.requestId).toBe(REQUEST_ID);
  });

  it("carries the code for support and no Ref when the answer had none", () => {
    const shown = describeSendFailure(
      answer(503, {
        statusCode: 503,
        code: "PROBLEM_REPORT_SEND_FAILED",
        message: "Nothing was sent.",
      }),
    );

    expect(shown.code).toBe("HTTP 503 · PROBLEM_REPORT_SEND_FAILED");
    expect(shown.requestId).toBeNull();
  });
});
