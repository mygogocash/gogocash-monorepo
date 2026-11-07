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
