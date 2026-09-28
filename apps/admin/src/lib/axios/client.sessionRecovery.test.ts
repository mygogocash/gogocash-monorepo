// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The shared axios client (lib/axios/client.ts) and ApiClient (lib/api.ts)
 * send every request through one core (lib/axios/requestCore.ts). These tests
 * pin what callers of the shared client gain from that: in direct-API mode an
 * expired access token is refreshed ONCE and the request retried, parallel
 * 401s share one refresh, and a failed refresh still bounces to sign-in.
 *
 * Direct mode is hard-disabled in production (`isAdminDirectApiEnabled`), so
 * the tests switch it on explicitly; the BFF path is covered at the end.
 */

type FakeConfig = {
  headers?: {
    get?: (name: string) => unknown;
    Authorization?: unknown;
  };
  withCredentials?: boolean;
  url?: string;
};

const { xhrAdapter, directApi } = vi.hoisted(() => ({
  xhrAdapter: vi.fn(),
  directApi: { enabled: true },
}));

vi.mock("axios/lib/adapters/xhr.js", () => ({ default: xhrAdapter }));
vi.mock("@/lib/adminDirectApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/adminDirectApi")>()),
  isAdminDirectApiEnabled: () => directApi.enabled,
}));

const API = "https://api.example.test";

function authOf(config: FakeConfig): unknown {
  const headers = config.headers;
  if (!headers) return undefined;
  if (typeof headers.get === "function") return headers.get("Authorization");
  return headers.Authorization;
}

function ok(config: FakeConfig, data: unknown = { ok: true }) {
  return {
    data,
    status: 200,
    statusText: "OK",
    headers: {},
    config,
    request: {},
  };
}

function unauthorized(config: FakeConfig) {
  return Object.assign(new Error("Request failed with status code 401"), {
    isAxiosError: true,
    config,
    response: {
      status: 401,
      data: { message: "Unauthorized" },
      headers: {},
      config,
    },
  });
}

/** Upstream that accepts only the renewed token. */
function acceptOnly(token: string) {
  xhrAdapter.mockImplementation(async (config: FakeConfig) => {
    if (authOf(config) === `Bearer ${token}`) return ok(config);
    throw unauthorized(config);
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function loadClient() {
  const session = await import("@/lib/adminSession");
  session.__resetAdminSessionForTests();
  const { default: client } = await import("./client");
  return { client, session };
}

describe("shared axios client — session recovery through the request core", () => {
  let assign: ReturnType<typeof vi.spyOn>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetModules();
    xhrAdapter.mockReset();
    directApi.enabled = true;
    vi.stubEnv("NEXT_PUBLIC_API_URL", API);
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    window.history.pushState({}, "", "/brands?status=pending_review");
    assign = vi.spyOn(window.location, "assign").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    assign.mockRestore();
    window.history.pushState({}, "", "/");
  });

  it("given an expired access token > then refreshes once and retries the request", async () => {
    const { client, session } = await loadClient();
    session.setAccessToken("expired", 900);
    fetchMock.mockImplementation(async () =>
      jsonResponse({ token: "renewed", expires_in: 900 }),
    );
    acceptOnly("renewed");

    const res = await client.get("/admin/offers");

    expect(res.data).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${API}/admin/session/refresh`);
    expect(xhrAdapter).toHaveBeenCalledTimes(2);
    expect(authOf(xhrAdapter.mock.calls[0]?.[0])).toBe("Bearer expired");
    expect(authOf(xhrAdapter.mock.calls[1]?.[0])).toBe("Bearer renewed");
    // Cross-origin refresh cookie only travels with credentials.
    expect(
      (xhrAdapter.mock.calls[0]?.[0] as FakeConfig | undefined)
        ?.withCredentials,
    ).toBe(true);
    expect(assign).not.toHaveBeenCalled();
  });

  it("given parallel 401s > then they share a single refresh", async () => {
    const { client, session } = await loadClient();
    session.setAccessToken("expired", 900);
    fetchMock.mockImplementation(async () =>
      jsonResponse({ token: "renewed", expires_in: 900 }),
    );
    acceptOnly("renewed");

    const results = await Promise.all([
      client.get("/admin/offers"),
      client.get("/admin/users"),
      client.post("/admin/fee", { a: 1 }),
      client.get("/admin/conversions"),
    ]);

    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(xhrAdapter).toHaveBeenCalledTimes(8);
    expect(assign).not.toHaveBeenCalled();
  });

  it("given a 401 that lands after another request already renewed > then retries without a second refresh", async () => {
    const { client, session } = await loadClient();
    session.setAccessToken("expired", 900);
    fetchMock.mockImplementation(async () =>
      jsonResponse({ token: "renewed", expires_in: 900 }),
    );

    let releaseSlow: () => void = () => {};
    xhrAdapter.mockImplementation((config: FakeConfig) => {
      if (authOf(config) === "Bearer renewed")
        return Promise.resolve(ok(config));
      if (config.url === "/admin/slow") {
        // Sent with the old token; its 401 arrives only after another request
        // has already renewed the session.
        return new Promise((_, reject) => {
          releaseSlow = () => reject(unauthorized(config));
        });
      }
      return Promise.reject(unauthorized(config));
    });

    const slow = client.get("/admin/slow");
    await vi.waitFor(() => expect(xhrAdapter).toHaveBeenCalledTimes(1));

    await client.get("/admin/fast");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    releaseSlow();
    const res = await slow;

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(assign).not.toHaveBeenCalled();
  });

  it("given the refresh fails > then redirects to sign-in and rejects with the response, as before", async () => {
    const { client, session } = await loadClient();
    session.setAccessToken("expired", 900);
    fetchMock.mockImplementation(async () => jsonResponse({}, 401));
    acceptOnly("never");

    await expect(client.get("/admin/offers")).rejects.toMatchObject({
      status: 401,
      data: { message: "Unauthorized" },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Exactly one retry budget: no retry without a renewed token.
    expect(xhrAdapter).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith(
      "/signin?callbackUrl=%2Fbrands%3Fstatus%3Dpending_review",
    );
  });

  it("given the retried request also 401s > then redirects once and does not refresh again", async () => {
    const { client, session } = await loadClient();
    session.setAccessToken("expired", 900);
    fetchMock.mockImplementation(async () =>
      jsonResponse({ token: "renewed", expires_in: 900 }),
    );
    acceptOnly("never");

    await expect(client.get("/admin/offers")).rejects.toMatchObject({
      status: 401,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(xhrAdapter).toHaveBeenCalledTimes(2);
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it("given BFF mode (direct API off) > then a 401 redirects with no refresh and no credentials flag", async () => {
    directApi.enabled = false;
    const { client } = await loadClient();
    xhrAdapter.mockImplementation(async (config: FakeConfig) => {
      throw unauthorized(config);
    });

    await expect(client.get("/admin/offers")).rejects.toMatchObject({
      status: 401,
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(xhrAdapter).toHaveBeenCalledTimes(1);
    const sent = xhrAdapter.mock.calls[0]?.[0] as FakeConfig;
    expect(authOf(sent)).toBeUndefined();
    expect(sent.withCredentials).toBeUndefined();
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it("given BFF mode > then a successful response is returned untouched", async () => {
    directApi.enabled = false;
    const { client } = await loadClient();
    xhrAdapter.mockImplementation(async (config: FakeConfig) =>
      ok(config, { data: [1, 2], total: 2 }),
    );

    const res = await client.get("/admin/offers");

    expect(res.data).toEqual({ data: [1, 2], total: 2 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
  });
});
