/**
 * The four Send to Super Admin requests (#5710 E7): the paths and bodies the
 * API's routes expect, and what the client makes of an answer. The setup file
 * stubs this module for every other test, so this one un-mocks it and puts its
 * own stand-in under the axios client.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const http = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  post: vi.fn(),
}));
vi.mock("@/lib/axios/client", () => ({ default: http }));
vi.unmock("@/lib/problemReportsApi");

import { EmptyAnswerError } from "@/redesign/ui/errorCases";

import {
  fetchProblemReportAvailability,
  fetchProblemReportEmail,
  postProblemReport,
  saveProblemReportEmail,
} from "./problemReportsApi";

const REF = "0b1f4d1e-6f0a-4a63-9a48-3f1d2c9a7b10";
const BODY = {
  report: "## GoGoCash admin problem report\n",
  route: "/brands/:id",
  error_code: "OFFER_CHANGED",
  request_id: REF,
};

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.clearAllMocks());

describe("fetchProblemReportAvailability", () => {
  it("is a GET of the availability path with no body, and answers true only for true", async () => {
    http.get.mockResolvedValueOnce({ data: { available: true } });

    await expect(fetchProblemReportAvailability()).resolves.toEqual({
      available: true,
    });

    expect(http.get).toHaveBeenCalledTimes(1);
    expect(http.get).toHaveBeenCalledWith(
      "/admin/problem-reports/availability",
    );
    expect(http.post).not.toHaveBeenCalled();
    expect(http.put).not.toHaveBeenCalled();
  });

  it.each([{ available: "yes" }, { available: 1 }, {}, null, undefined])(
    "reads %j as not set",
    async (data) => {
      http.get.mockResolvedValueOnce({ data });

      await expect(fetchProblemReportAvailability()).resolves.toEqual({
        available: false,
      });
    },
  );
});

describe("the address", () => {
  it("is read with a GET of the email path", async () => {
    http.get.mockResolvedValueOnce({
      data: {
        email: "ops@gogocash.co",
        updated_at: "2026-11-09T03:00:00.000Z",
      },
    });

    await expect(fetchProblemReportEmail()).resolves.toEqual({
      email: "ops@gogocash.co",
      updated_at: "2026-11-09T03:00:00.000Z",
    });
    expect(http.get).toHaveBeenCalledWith("/admin/problem-reports/email");
  });

  it("reads anything that is not text as no address", async () => {
    http.get.mockResolvedValueOnce({ data: { email: 5, updated_at: {} } });

    await expect(fetchProblemReportEmail()).resolves.toEqual({
      email: null,
      updated_at: null,
    });
  });

  it("is saved with a PUT of { email }, and cleared with null", async () => {
    http.put.mockResolvedValue({
      data: {
        email: "ops@gogocash.co",
        updated_at: "2026-11-10T04:00:00.000Z",
      },
    });

    await saveProblemReportEmail("ops@gogocash.co");
    await saveProblemReportEmail(null);

    expect(http.put.mock.calls).toEqual([
      ["/admin/problem-reports/email", { email: "ops@gogocash.co" }],
      ["/admin/problem-reports/email", { email: null }],
    ]);
  });
});

describe("postProblemReport", () => {
  it("is a POST of exactly the report and its three facts, and returns the report id", async () => {
    http.post.mockResolvedValueOnce({ data: { ok: true, report_id: "r1" } });

    await expect(postProblemReport(BODY)).resolves.toEqual({
      ok: true,
      report_id: "r1",
    });

    expect(http.post).toHaveBeenCalledTimes(1);
    expect(http.post).toHaveBeenCalledWith("/admin/problem-reports", BODY);
  });

  it.each([
    ["an empty answer", undefined],
    ["no body", null],
    ["a body without ok", {}],
    ["ok without a report id", { ok: true }],
    ["ok:false", { ok: false, report_id: "r1" }],
  ])(
    "throws the kit's no answer for %s, keeping the Ref the answer carried",
    async (_name, data) => {
      http.post.mockResolvedValueOnce({
        data,
        headers: { "x-request-id": REF },
      });

      const error = await postProblemReport(BODY).then(
        () => null,
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(EmptyAnswerError);
      expect((error as EmptyAnswerError).requestId).toBe(REF);
    },
  );
});
