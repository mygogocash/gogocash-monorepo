/**
 * The "Copy for AI" report builder (#5710 E3), exported from the kit so E7's
 * Send to Super Admin reuses it. Pure: the browser facts come in as `env`.
 */
import { AxiosError, AxiosHeaders } from "axios";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EmptyAnswerError, errorFacts, describeError } from "./errorCases";
import {
  browserLabel,
  buildProblemReport,
  designMixLabel,
  knownBuildSha,
  loadBuildSha,
  readReportEnvironment,
  resetBuildShaForTests,
  type ReportEnvironment,
} from "./problemReport";

/** 7 Nov 2026, 15:04:05 in Bangkok (08:04:05Z): the same wall time in every zone's test run. */
const NOW = Date.UTC(2026, 10, 7, 8, 4, 5);

function env(overrides: Partial<ReportEnvironment> = {}): ReportEnvironment {
  return {
    now: NOW,
    pageUrl: "/brands/66f1c2a9e4b07d3a1c5e8f20?tab=links&q=somchai",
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
        route: "/admin/brands/:id",
        status: 200,
        outcome: null,
        durationMs: 120,
      },
      {
        at: NOW - 1000,
        method: "PATCH",
        route: "/admin/brands/:id",
        status: 409,
        outcome: null,
        durationMs: 240,
      },
      {
        at: NOW - 500,
        method: "GET",
        route: "/admin/brands",
        status: null,
        outcome: "timed out",
        durationMs: 30000,
      },
    ],
    consoleErrors: [
      { at: NOW - 3000, message: "TypeError: x is undefined", count: 2 },
    ],
    personal: [],
    failingCall: null,
    ...overrides,
  };
}

const conflict = {
  status: 409,
  data: {
    statusCode: 409,
    message: "Someone else saved this brand.",
    code: "OFFER_CHANGED",
  },
  headers: { "x-request-id": "req_hzx3k7q2mnbv4wtp" },
};

afterEach(() => {
  resetBuildShaForTests();
  vi.unstubAllGlobals();
});

describe("buildProblemReport", () => {
  it("writes every field the card lists, in Markdown, and says nothing was sent", () => {
    const report = buildProblemReport(
      { error: conflict, op: "write", subject: "Brand save" },
      env({
        failingCall: {
          at: NOW - 1000,
          method: "PATCH",
          route: "/admin/brands/:id",
          status: 409,
          outcome: null,
          durationMs: 240,
        },
      }),
    );
    expect(report.text).toBe(
      [
        "## GoGoCash admin problem report",
        "",
        "Personal data is removed (names the admin pages mark, emails, phones, member and user ids, tokens, cookies, amounts and query values). This report was only copied: nothing was sent.",
        "",
        "### The error",
        "- What failed: Brand save",
        "- Action: write",
        "- Case: conflict",
        "- Words shown: Someone changed it since you opened it.",
        "- Details shown: Someone else saved this brand.",
        "- Support code: HTTP 409 · OFFER_CHANGED",
        "- HTTP status: 409",
        "- API error code: OFFER_CHANGED",
        "- Request id: req_hzx3k7q2mnbv4wtp",
        "- The failing call: 15:04:04 PATCH /admin/brands/:id → 409 in 240 ms",
        "",
        "### Where and when",
        "- Page: /brands/:id?tab=…&q=…",
        "- Time (Bangkok, UTC+7): 2026-11-07 15:04:05",
        "- Admin build: 54454f3e1afd",
        "- Admin role: superadmin",
        "- Scope kind: country",
        "- Design mix: all",
        "- API: real, through the admin proxy",
        "- Browser: Chrome 142 on macOS",
        "- Viewport: 1440 × 900",
        "- Theme: dark",
        "",
        "### Last 3 API calls (oldest first)",
        "1. 15:03:59 GET /admin/brands/:id → 200 in 120 ms",
        "2. 15:04:04 PATCH /admin/brands/:id → 409 in 240 ms",
        "3. 15:04:04 GET /admin/brands → no answer (timed out) after 30000 ms",
        "",
        "### Recent console errors (oldest first)",
        "1. 15:04:02 TypeError: x is undefined (2 times)",
        "",
      ].join("\n"),
    );
    expect(report.summary).toEqual({
      caseKind: "conflict",
      route: "/brands/:id?tab=…&q=…",
      status: 409,
      errorCode: "OFFER_CHANGED",
      requestId: "req_hzx3k7q2mnbv4wtp",
    });
  });

  it("says plainly what is missing: no answer, no request id, no build, no calls, no console errors", () => {
    const report = buildProblemReport(
      { error: new AxiosError("timeout of 30000ms exceeded", "ECONNABORTED") },
      env({
        buildSha: null,
        role: null,
        scopeKind: null,
        userAgent: null,
        viewport: null,
        calls: [],
        consoleErrors: [],
        apiMode: "mock",
        designMix: "none",
      }),
    );
    expect(report.text).toContain("- Case: noAnswer");
    expect(report.text).toContain("- Support code: No answer · timed out");
    expect(report.text).toContain("- HTTP status: none (no answer came back)");
    expect(report.text).toContain("- API error code: none");
    expect(report.text).toContain(
      "- Request id: none (the answer carried no x-request-id)",
    );
    expect(report.text).toContain("- Admin build: not known");
    expect(report.text).toContain("- Admin role: not known");
    expect(report.text).toContain("- Scope kind: not known");
    expect(report.text).toContain("- API: mock (no NEXT_PUBLIC_API_URL)");
    expect(report.text).toContain("- Design mix: none");
    expect(report.text).toContain("- Browser: not known");
    expect(report.text).toContain("- Viewport: not known");
    expect(report.text).toContain("### Last API calls\n- None recorded.");
    expect(report.text).toContain(
      "### Recent console errors\n- None recorded.",
    );
    expect(report.text).not.toContain("What failed");
  });

  it("uses the case the line or toast already showed, when it is given", () => {
    const shown = describeError(new Error("x"), { online: false });
    const report = buildProblemReport({ error: new Error("x"), shown }, env());
    expect(report.text).toContain("- Case: offline");
    expect(report.text).toContain("- Words shown: You are offline.");
    expect(report.summary.caseKind).toBe("offline");
  });

  it("passes every free-text value through the redaction, page values included", () => {
    const refusal = {
      status: 403,
      data: {
        statusCode: 403,
        message:
          "Somchai Jaidee (somchai@example.com, 0812345678) is outside your markets",
      },
      headers: {},
    };
    const report = buildProblemReport(
      { error: refusal, subject: "Payout for Somchai Jaidee" },
      env({
        pageUrl: "/members/somchai/66f1c2a9e4b07d3a1c5e8f20?phone=0812345678",
        role: "Somchai's team",
        calls: [
          {
            at: NOW,
            method: "GET",
            route: "/admin/lookup/somchai",
            status: 404,
            outcome: null,
            durationMs: 5,
          },
        ],
        consoleErrors: [
          {
            at: NOW,
            message: "Could not load Somchai Jaidee with token=abc123",
            count: 1,
          },
        ],
        personal: ["Somchai Jaidee", "Somchai", "Jaidee"],
      }),
    );
    for (const planted of [
      /somchai/i,
      /jaidee/i,
      /example\.com/,
      /0812345678/,
      /66f1c2a9e4b07d3a1c5e8f20/,
      /abc123/,
    ]) {
      expect(report.text).not.toMatch(planted);
    }
    expect(report.text).toContain(
      "- Words shown: [personal] ([email], [number]) is outside your markets",
    );
    expect(report.text).toContain("- Page: /members/[personal]/:id?phone=…");
  });

  it("lists only the last 5 API calls and the last 5 console errors", () => {
    const calls = Array.from({ length: 7 }, (_, i) => ({
      at: NOW - (7 - i) * 1000,
      method: "GET",
      route: `/admin/page-${String.fromCharCode(97 + i)}`,
      status: 200,
      outcome: null,
      durationMs: 10,
    }));
    const consoleErrors = Array.from({ length: 7 }, (_, i) => ({
      at: NOW - (7 - i) * 1000,
      message: `Error ${String.fromCharCode(97 + i)}`,
      count: 1,
    }));
    const { text } = buildProblemReport(
      { error: conflict },
      env({ calls, consoleErrors }),
    );
    expect(text).toContain("### Last 5 API calls (oldest first)");
    expect(text).not.toContain("/admin/page-a ");
    expect(text).not.toContain("/admin/page-b ");
    expect(text).toContain("1. 15:04:00 GET /admin/page-c → 200 in 10 ms");
    expect(text).toContain("5. 15:04:04 GET /admin/page-g → 200 in 10 ms");
    expect(text).not.toContain("Error a");
    expect(text).not.toContain("Error b");
    expect(text).toContain("1. 15:04:00 Error c");
    expect(text).toContain("5. 15:04:04 Error g");
  });

  it("names the server's words the line showed under its title", () => {
    const { text } = buildProblemReport(
      {
        error: {
          status: 400,
          data: {
            statusCode: 400,
            message: ["email must be an email", "somchai@example.com is taken"],
          },
          headers: {},
        },
      },
      env(),
    );
    expect(text).toContain(
      "- Words shown: Not done: the server did not accept what was sent.",
    );
    expect(text).toMatch(/- Details shown: email must be an email.*\[email\]/);
    expect(text).not.toContain("somchai");
    // A case with no details writes no line for them.
    const refused = buildProblemReport(
      {
        error: {
          status: 403,
          data: { message: "Only head office." },
          headers: {},
        },
      },
      env(),
    );
    expect(refused.text).not.toContain("- Details shown:");
  });

  it("writes the failing call only when the log tagged one, redacted", () => {
    const tagged = buildProblemReport(
      { error: conflict },
      env({
        failingCall: {
          at: NOW,
          method: "GET",
          route: "/admin/lookup/somchai?phone=0812345678",
          status: null,
          outcome: "timed out",
          durationMs: 30000,
        },
        personal: ["Somchai"],
      }),
    );
    expect(tagged.text).toContain(
      "- The failing call: 15:04:05 GET /admin/lookup/[personal]?phone=… → no answer (timed out) after 30000 ms",
    );
    expect(buildProblemReport({ error: conflict }, env()).text).not.toContain(
      "- The failing call:",
    );
  });

  it("keeps a request id only when it has the shape of one", () => {
    const report = buildProblemReport(
      {
        error: {
          status: 500,
          data: { statusCode: 500, message: "Internal server error" },
          headers: { "x-request-id": "somchai@example.com <script>" },
        },
      },
      env(),
    );
    expect(report.text).toContain(
      "- Request id: none (the answer carried no x-request-id)",
    );
    expect(report.text).not.toContain("somchai");
  });

  it("refuses a request id that could be a phone, an ObjectId or a name: a UUID or req_ and base32 only", () => {
    const idOf = (value: string) =>
      errorFacts({ status: 500, data: {}, headers: { "x-request-id": value } })
        .requestId;
    for (const refused of [
      "0812345678",
      "66f1c2a9e4b07d3a1c5e8f20",
      "somchai.jaidee",
      "req_0812345678",
      "req_01HZX3K9Q2",
      "edge-7f3a9c21",
    ]) {
      expect(idOf(refused)).toBeNull();
    }
    for (const kept of [
      "3f9c2a1e-7b4d-4e8a-9c6f-1d2e3b4a5c6d",
      "req_hzx3k7q2mnbv4wtp",
    ]) {
      expect(idOf(kept)).toBe(kept);
    }
  });
});

describe("readReportEnvironment", () => {
  it("removes the admin's own name word by word, but never a role or route word", () => {
    const environment = readReportEnvironment({
      role: "superadmin",
      scopeKind: "hq",
      ownValues: [
        "Kunanon Admin",
        "kunanon@gogocash.co",
        "665f0c0ffee0000000000c01",
      ],
    });
    const { text } = buildProblemReport(
      { error: conflict },
      {
        ...environment,
        now: NOW,
        calls: [],
        consoleErrors: [
          {
            at: NOW,
            message: "Hello Kunanon, save failed on /admin/brands as Admin",
            count: 1,
          },
        ],
      },
    );
    expect(text).toContain(
      "1. 15:04:05 Hello [personal], save failed on /admin/brands as Admin",
    );
  });
});

describe("errorFacts", () => {
  it("reads status, API code and request id from the admin client's rejection", () => {
    expect(errorFacts(conflict)).toEqual({
      status: 409,
      code: "OFFER_CHANGED",
      requestId: "req_hzx3k7q2mnbv4wtp",
    });
  });

  it("reads them from a raw axios error, whose headers are AxiosHeaders", () => {
    const error = new AxiosError("Request failed with status code 502");
    error.response = {
      status: 502,
      statusText: "",
      data: "<html>Bad gateway</html>",
      headers: new AxiosHeaders({
        "X-Request-Id": "3F9C2A1E-7B4D-4E8A-9C6F-1D2E3B4A5C6D",
      }),
      config: { headers: new AxiosHeaders() },
    };
    expect(errorFacts(error)).toEqual({
      status: 502,
      code: null,
      requestId: "3F9C2A1E-7B4D-4E8A-9C6F-1D2E3B4A5C6D",
    });
  });

  it("reads apiClient's Error and anything with no answer", () => {
    const thrown = Object.assign(new Error("Only Super Admins can do this."), {
      status: 403,
      code: "ROLE_REQUIRED",
    });
    expect(errorFacts(thrown)).toEqual({
      status: 403,
      code: "ROLE_REQUIRED",
      requestId: null,
    });
    expect(errorFacts(new Error("Network Error"))).toEqual({
      status: null,
      code: null,
      requestId: null,
    });
  });

  it("reads the id apiClient's Error and EmptyAnswerError keep once the headers are gone (#5710 E2), so the report carries the Ref the line shows", () => {
    const id = "3f9c2a1e-7b4d-4e8a-9c6f-1d2e3b4a5c6d";
    const thrown = Object.assign(new Error("Something went wrong."), {
      status: 500,
      requestId: id,
    });
    expect(describeError(thrown).requestId).toBe(id);
    expect(errorFacts(thrown)).toEqual({
      status: 500,
      code: null,
      requestId: id,
    });
    const fromClient = buildProblemReport({ error: thrown }, env());
    expect(fromClient.text).toContain(`- Request id: ${id}`);
    expect(fromClient.summary.requestId).toBe(id);

    const empty = new EmptyAnswerError({
      headers: new AxiosHeaders({ "X-Request-Id": id.toUpperCase() }),
    });
    expect(describeError(empty).requestId).toBe(id);
    expect(errorFacts(empty)).toEqual({
      status: null,
      code: null,
      requestId: id,
    });
    expect(buildProblemReport({ error: empty }, env()).text).toContain(
      `- Request id: ${id}`,
    );
  });

  it("still refuses a kept id that is not a UUID or req_ and base32", () => {
    for (const refused of ["somchai@example.com", "0812345678", 42]) {
      const thrown = Object.assign(new Error("Something went wrong."), {
        status: 500,
        requestId: refused,
      });
      expect(errorFacts(thrown).requestId).toBeNull();
    }
  });
});

describe("browserLabel", () => {
  it.each([
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0",
      "Edge 142 on Windows",
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
      "Safari 18 on iOS",
    ],
    [
      "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36",
      "Chrome 142 on Android",
    ],
    [
      "Mozilla/5.0 (X11; Linux x86_64; rv:144.0) Gecko/20100101 Firefox/144.0",
      "Firefox 144 on Linux",
    ],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/146.0.0.0 Safari/537.36",
      "Chrome 146 on macOS",
    ],
  ])("%s > %s", (ua, label) => {
    expect(browserLabel(ua)).toBe(label);
  });
});

describe("designMixLabel", () => {
  it("names all, none, or the pieces that are on", () => {
    expect(designMixLabel("all")).toBe("all");
    expect(designMixLabel(undefined)).toBe("none");
    expect(designMixLabel("brands, frame,unknown")).toBe("brands, frame");
  });
});

describe("loadBuildSha", () => {
  it("reads the build's commit from the admin's own env manifest, once", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ commit: "54454f3e1afd" }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    expect(knownBuildSha()).toBeNull();
    await expect(loadBuildSha()).resolves.toBe("54454f3e1afd");
    await loadBuildSha();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/env-manifest.json", {
      method: "GET",
      credentials: "same-origin",
    });
    expect(knownBuildSha()).toBe("54454f3e1afd");
  });

  it("is null when the manifest is missing or holds no commit, and tries again later", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ commit: null }),
      });
    vi.stubGlobal("fetch", fetchMock);
    await expect(loadBuildSha()).resolves.toBeNull();
    await expect(loadBuildSha()).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
