// @vitest-environment happy-dom
/**
 * The two short logs "Copy for AI" reads (#5710 E3): the last API calls
 * (method, route template, status and duration only) and the last console
 * errors, both redacted as they are kept.
 */
import axios, { AxiosError, type AxiosAdapter } from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  attachCallLog,
  clearProblemLog,
  installConsoleErrorLog,
  loggedCallFor,
  recentCalls,
  recentConsoleErrors,
} from "./problemLog";
import { PERSONAL_DATA_ATTRIBUTE } from "./redact";

/** An axios instance whose adapter answers with `status`, or fails with no answer. */
function instanceAnswering(answer: number | "timeout" | "network") {
  const adapter: AxiosAdapter = async (config) => {
    if (answer === "timeout") {
      throw new AxiosError("timeout of 1ms exceeded", "ECONNABORTED", config);
    }
    if (answer === "network") {
      throw new AxiosError("Network Error", "ERR_NETWORK", config);
    }
    const response = {
      data: { ok: answer < 400 },
      status: answer,
      statusText: "",
      headers: {},
      config,
      request: {},
    };
    if (answer >= 400) {
      throw new AxiosError(
        `Request failed with status code ${answer}`,
        "ERR_BAD_REQUEST",
        config,
        {},
        response,
      );
    }
    return response;
  };
  return axios.create({ baseURL: "/api/backend", adapter });
}

let uninstall: (() => void) | null = null;

beforeEach(() => {
  clearProblemLog();
});

afterEach(() => {
  uninstall?.();
  uninstall = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("attachCallLog", () => {
  it("keeps method, route template, status and duration, nothing else", async () => {
    const api = instanceAnswering(200);
    attachCallLog(api);
    await api.post(
      "/admin/members/66f1c2a9e4b07d3a1c5e8f20/notes",
      { note: "Somchai called from 0812345678" },
      {
        params: { phone: "0812345678" },
        headers: { Authorization: "Bearer secret-token-123" },
      },
    );
    const [call] = recentCalls();
    expect(call).toEqual({
      at: expect.any(Number),
      method: "POST",
      route: "/admin/members/:id/notes?phone=…",
      status: 200,
      outcome: null,
      durationMs: expect.any(Number),
    });
    expect(JSON.stringify(recentCalls())).not.toMatch(
      /0812345678|Somchai|secret-token|66f1c2a9/,
    );
  });

  it("keeps a failed call's status, and a call with no answer as why", async () => {
    const refused = instanceAnswering(409);
    attachCallLog(refused);
    await expect(
      refused.get("/admin/brands/66f1c2a9e4b07d3a1c5e8f20"),
    ).rejects.toBeTruthy();
    const timedOut = instanceAnswering("timeout");
    attachCallLog(timedOut);
    await expect(timedOut.get("/admin/brands")).rejects.toBeTruthy();
    const offline = instanceAnswering("network");
    attachCallLog(offline);
    await expect(offline.get("/admin/brands")).rejects.toBeTruthy();

    expect(
      recentCalls().map(({ method, route, status, outcome }) => ({
        method,
        route,
        status,
        outcome,
      })),
    ).toEqual([
      {
        method: "GET",
        route: "/admin/brands/:id",
        status: 409,
        outcome: null,
      },
      {
        method: "GET",
        route: "/admin/brands",
        status: null,
        outcome: "timed out",
      },
      {
        method: "GET",
        route: "/admin/brands",
        status: null,
        outcome: "no connection",
      },
    ]);
  });

  it("hands the error on unchanged, so the client's own handling still runs", async () => {
    const api = instanceAnswering(500);
    attachCallLog(api);
    const seen = vi.fn();
    api.interceptors.response.use(undefined, (error) => {
      seen(error);
      return Promise.reject(error);
    });
    await expect(api.get("/admin/brands")).rejects.toBeInstanceOf(AxiosError);
    expect(seen.mock.calls[0][0]).toBeInstanceOf(AxiosError);
    expect(seen.mock.calls[0][0].response.status).toBe(500);
  });

  it("attaches once per instance, and keeps only the last calls", async () => {
    const api = instanceAnswering(200);
    attachCallLog(api);
    attachCallLog(api);
    for (let i = 0; i < 25; i += 1) await api.get(`/admin/page-${i}`);
    const calls = recentCalls(50);
    expect(calls).toHaveLength(20);
    expect(calls.at(-1)?.route).toBe("/admin/page-24");
    expect(recentCalls()).toHaveLength(5);
  });

  it("removes a name the page marks as personal even from a route word", async () => {
    document.body.innerHTML = `<span ${PERSONAL_DATA_ATTRIBUTE}>somchai</span>`;
    const api = instanceAnswering(200);
    attachCallLog(api);
    await api.get("/admin/lookup/somchai");
    expect(recentCalls()[0].route).toBe("/admin/lookup/[personal]");
  });

  it("tags the failing call by its config, so a report can name it after later calls push it out of the last 5", async () => {
    const api = instanceAnswering(409);
    attachCallLog(api);
    const failure = await api
      .patch("/admin/brands/66f1c2a9e4b07d3a1c5e8f20")
      .catch((e: unknown) => e);
    const ok = instanceAnswering(200);
    attachCallLog(ok);
    for (let i = 0; i < 6; i += 1) await ok.get("/admin/brands");
    expect(recentCalls().some((call) => call.status === 409)).toBe(false);
    const expected = {
      method: "PATCH",
      route: "/admin/brands/:id",
      status: 409,
      outcome: null,
    };
    // A raw axios error, and the AxiosResponse the shared client rejects with.
    expect(loggedCallFor(failure)).toMatchObject(expected);
    expect(loggedCallFor((failure as AxiosError).response)).toMatchObject(
      expected,
    );
    expect(loggedCallFor(new Error("Request timed out."))).toBeNull();
    expect(loggedCallFor(null)).toBeNull();
    clearProblemLog();
    expect(loggedCallFor(failure)).toBeNull();
  });

  it("keeps axios's synchronous dispatch, so axios's default instance sends as it did before the log", async () => {
    const adapter = vi.fn<AxiosAdapter>(async (config) => ({
      data: {},
      status: 200,
      statusText: "",
      headers: {},
      config,
      request: {},
    }));
    const api = axios.create({ adapter });
    attachCallLog(api);
    const pending = api.get("/admin/brands");
    // No microtask has run yet: the request already left.
    expect(adapter).toHaveBeenCalledTimes(1);
    await pending;
    expect(recentCalls()[0].status).toBe(200);
  });
});

describe("installConsoleErrorLog", () => {
  it("keeps console errors redacted, still prints them, and counts repeats", () => {
    const printed = vi.spyOn(console, "error").mockImplementation(() => {});
    uninstall = installConsoleErrorLog();
    document.body.innerHTML = `<b ${PERSONAL_DATA_ATTRIBUTE}>Somchai Jaidee</b>`;

    console.error(
      "Load failed for Somchai Jaidee somchai@example.com 0812345678",
    );
    console.error(new TypeError("x is undefined\n    at Page (page.tsx:1)"));
    console.error(new TypeError("x is undefined\n    at Page (page.tsx:1)"));
    console.error("member", { name: "Somchai", phone: "0812345678" });

    expect(printed).toHaveBeenCalledTimes(4);
    expect(
      recentConsoleErrors().map(({ message, count }) => ({ message, count })),
    ).toEqual([
      { message: "Load failed for [personal] [email] [number]", count: 1 },
      { message: "TypeError: x is undefined", count: 2 },
      { message: "member [object]", count: 1 },
    ]);
  });

  it("redacts the whole line before it cuts it to 200 characters: no part of an email, phone or id at the cut stays", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    uninstall = installConsoleErrorLog();
    const lead = (n: number) => `Save failed: ${"x".repeat(n - 14)} `;
    console.error(
      `${lead(183)}somchai.jaidee@example.com could not be reached`,
    );
    console.error(`${lead(192)}0812345678 is frozen`);
    console.error(`${lead(185)}66f1c2a9e4b07d3a1c5e8f20 frozen`);
    const kept = recentConsoleErrors().map((entry) => entry.message);
    expect(kept).toHaveLength(3);
    for (const message of kept) {
      expect(message.length).toBeLessThanOrEqual(200);
      expect(message).not.toMatch(/somchai|jaidee|081234|66f1c2a9/i);
    }
    // The values are removed, not merely cut off; the phone's placeholder
    // crosses the cut, so it goes as a part word.
    expect(kept[0]).toContain("[email]");
    expect(kept[1]).not.toMatch(/\d/);
    expect(kept[1].endsWith("…")).toBe(true);
    expect(kept[2]).toContain("[id]");
  });

  it("never keeps part of a value at the end of a very long line, even when the redaction shrinks what comes before it", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    uninstall = installConsoleErrorLog();
    // 12 long emails shrink to "[email]" each, which would bring the phone
    // cut at character 1,000 ("081234") inside the kept 200.
    const emails = Array.from(
      { length: 12 },
      (_, i) =>
        `member${String.fromCharCode(97 + i)}.${"a".repeat(60)}@example.com`,
    ).join(" ");
    const line = `${emails} ${"0812345678 ".repeat(20)}`;
    expect(line.slice(994, 1000)).toBe("081234");
    expect(line.length).toBeGreaterThan(1000);
    console.error(line);
    const [entry] = recentConsoleErrors();
    expect(entry.message.length).toBeLessThanOrEqual(200);
    expect(entry.message).not.toMatch(/\d{3}/);
    expect(entry.message).toContain("[email]");
  });

  it("drops a spaced phone cut at character 1,000 too, where dropping the last word alone would keep '081 234'", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    uninstall = installConsoleErrorLog();
    const emails = Array.from(
      { length: 12 },
      (_, i) =>
        `member${String.fromCharCode(97 + i)}.${"a".repeat(60)}@example.com`,
    ).join(" ");
    const line = `${emails} ${"y".repeat(12)} Phone 081 234 5678 is taken ${"x".repeat(300)}`;
    // Seven digits at the cut: too few for a phone, so no pattern removes them.
    expect(line.slice(991, 1000)).toBe("081 234 5");
    console.error(line);
    const [entry] = recentConsoleErrors();
    expect(entry.message.length).toBeLessThanOrEqual(200);
    expect(entry.message).not.toMatch(/\d/);
  });

  it("cuts a long redacted line at a word, so a name marked later is still removed whole", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    uninstall = installConsoleErrorLog();
    console.error(`Oops ${"Load failed ".repeat(16)}Somchai Jaidee`);
    const [entry] = recentConsoleErrors();
    // The cut falls inside "Somchai": the part word ("So") is dropped, never kept.
    expect(entry.message).toBe(`Oops ${"Load failed ".repeat(16).trimEnd()}…`);
    expect(entry.message.length).toBeLessThanOrEqual(200);
  });

  it("installs once per tab: a second install (a hot reload) keeps each message once", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    uninstall = installConsoleErrorLog();
    const second = installConsoleErrorLog();
    console.error("Load failed");
    window.dispatchEvent(new ErrorEvent("error", { message: "boom" }));
    second();
    expect(
      recentConsoleErrors().map(({ message, count }) => ({ message, count })),
    ).toEqual([
      { message: "Load failed", count: 1 },
      { message: "boom", count: 1 },
    ]);
  });

  it("keeps uncaught errors and unhandled rejections", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    uninstall = installConsoleErrorLog();
    window.dispatchEvent(
      new ErrorEvent("error", {
        message: "boom",
        error: new Error("token=abc123 leaked"),
      }),
    );
    const rejection = new Event("unhandledrejection") as Event & {
      reason?: unknown;
    };
    rejection.reason = new Error("no answer for 66f1c2a9e4b07d3a1c5e8f20");
    window.dispatchEvent(rejection);
    expect(recentConsoleErrors().map((entry) => entry.message)).toEqual([
      "Error: token=[redacted] leaked",
      "Unhandled rejection: Error: no answer for [id]",
    ]);
  });

  it("never breaks console.error when keeping a message fails", () => {
    const printed = vi.spyOn(console, "error").mockImplementation(() => {});
    uninstall = installConsoleErrorLog();
    // Reading it at all throws: `instanceof` asks for its prototype.
    const hostile = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error("trap");
        },
      },
    );
    expect(() => console.error(hostile)).not.toThrow();
    // `toBe`: a deep compare would read the prototype and throw.
    expect(printed.mock.calls[0][0] === hostile).toBe(true);
    expect(recentConsoleErrors()).toEqual([]);
  });

  it("puts console.error back when uninstalled", () => {
    const original = console.error;
    uninstall = installConsoleErrorLog();
    expect(console.error).not.toBe(original);
    uninstall();
    uninstall = null;
    expect(console.error).toBe(original);
  });
});
