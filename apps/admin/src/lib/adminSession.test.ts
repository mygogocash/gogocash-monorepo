import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  __resetAdminSessionForTests,
  clearAccessToken,
  getAccessToken,
  hasFreshAccessToken,
  logoutAdminSession,
  onAdminSessionChange,
  refreshAccessToken,
  setAccessToken,
  withAccessToken,
} from "./adminSession";

const API = "https://api.example";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => __resetAdminSessionForTests());
afterEach(() => {
  __resetAdminSessionForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("token freshness", () => {
  it("treats a token as stale inside the 60s renewal skew", () => {
    setAccessToken("t", 900); // 15 min
    expect(hasFreshAccessToken()).toBe(true);
    // 14m01s later: inside the skew window, so no longer fresh.
    expect(hasFreshAccessToken(Date.now() + (900 - 59) * 1000)).toBe(false);
  });

  it("is never fresh with no token", () => {
    expect(hasFreshAccessToken()).toBe(false);
    setAccessToken("t", 900);
    clearAccessToken();
    expect(hasFreshAccessToken()).toBe(false);
  });

  it("treats a zero/negative TTL as immediately stale", () => {
    setAccessToken("t", 0);
    expect(hasFreshAccessToken()).toBe(false);
  });
});

describe("refreshAccessToken", () => {
  it("sends credentials so the httpOnly cookie is attached", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(jsonResponse({ token: "a", expires_in: 900 }));
    await refreshAccessToken(API, fetchImpl as unknown as typeof fetch);

    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${API}/admin/session/refresh`);
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("include");
  });

  it("stores the token on success", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(jsonResponse({ token: "abc", expires_in: 900 }));
    await expect(
      refreshAccessToken(API, fetchImpl as unknown as typeof fetch),
    ).resolves.toBe("abc");
    expect(hasFreshAccessToken()).toBe(true);
  });

  it("clears the session on 401 — the cookie is spent", async () => {
    setAccessToken("old", 900);
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({}, 401));
    await expect(
      refreshAccessToken(API, fetchImpl as unknown as typeof fetch),
    ).resolves.toBeNull();
    expect(hasFreshAccessToken()).toBe(false);
  });

  it("does NOT clear on 500 — a database blip must not force re-login", async () => {
    setAccessToken("old", 900);
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({}, 500));
    await expect(
      refreshAccessToken(API, fetchImpl as unknown as typeof fetch),
    ).resolves.toBeNull();
    expect(hasFreshAccessToken()).toBe(true);
  });

  it("does NOT clear on a network error", async () => {
    setAccessToken("old", 900);
    const fetchImpl = vi.fn().mockRejectedValue(new Error("offline"));
    await expect(
      refreshAccessToken(API, fetchImpl as unknown as typeof fetch),
    ).resolves.toBeNull();
    expect(hasFreshAccessToken()).toBe(true);
  });

  it("rejects a malformed body rather than storing a non-token", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(jsonResponse({ token: 42, expires_in: 900 }));
    await expect(
      refreshAccessToken(API, fetchImpl as unknown as typeof fetch),
    ).resolves.toBeNull();
    expect(hasFreshAccessToken()).toBe(false);
  });

  it("collapses concurrent refreshes into ONE network call", async () => {
    let release: (r: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const fetchImpl = vi.fn().mockReturnValue(pending);

    const calls = [
      refreshAccessToken(API, fetchImpl as unknown as typeof fetch),
      refreshAccessToken(API, fetchImpl as unknown as typeof fetch),
      refreshAccessToken(API, fetchImpl as unknown as typeof fetch),
    ];
    release(jsonResponse({ token: "shared", expires_in: 900 }));
    await expect(Promise.all(calls)).resolves.toEqual([
      "shared",
      "shared",
      "shared",
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("serializes refresh-cookie rotation with a browser-wide Web Lock", async () => {
    const request = vi.fn(
      async (
        _name: string,
        _options: LockOptions,
        callback: () => Promise<string | null>,
      ) => callback(),
    );
    vi.stubGlobal("navigator", { locks: { request } });
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(jsonResponse({ token: "locked", expires_in: 900 }));

    await expect(
      refreshAccessToken(API, fetchImpl as unknown as typeof fetch),
    ).resolves.toBe("locked");

    expect(request).toHaveBeenCalledWith(
      "gogocash.admin.refresh-cookie.v1",
      { mode: "exclusive" },
      expect.any(Function),
    );
  });
});

describe("getAccessToken", () => {
  it("returns the cached token without a network call when fresh", async () => {
    setAccessToken("cached", 900);
    const fetchImpl = vi.fn();
    await expect(
      getAccessToken(API, fetchImpl as unknown as typeof fetch),
    ).resolves.toBe("cached");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refreshes when the token is missing", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(jsonResponse({ token: "new", expires_in: 900 }));
    await expect(
      getAccessToken(API, fetchImpl as unknown as typeof fetch),
    ).resolves.toBe("new");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("withAccessToken", () => {
  it("attaches Bearer when a token resolves", async () => {
    setAccessToken("tok", 900);
    await expect(
      withAccessToken({ Accept: "application/json" }, API, vi.fn() as never),
    ).resolves.toEqual({
      Accept: "application/json",
      Authorization: "Bearer tok",
    });
  });

  it("leaves headers untouched when signed out", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({}, 401));
    await expect(
      withAccessToken(
        { Accept: "application/json" },
        API,
        fetchImpl as unknown as typeof fetch,
      ),
    ).resolves.toEqual({ Accept: "application/json" });
  });
});

describe("logoutAdminSession", () => {
  it("calls logout with credentials and clears local state", async () => {
    setAccessToken("tok", 900);
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    await logoutAdminSession(API, fetchImpl as unknown as typeof fetch);

    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${API}/admin/session/logout`);
    expect(init.credentials).toBe("include");
    expect(hasFreshAccessToken()).toBe(false);
  });

  it("keeps local state when revocation is uncertain", async () => {
    setAccessToken("tok", 900);
    const fetchImpl = vi.fn().mockRejectedValue(new Error("offline"));
    await expect(
      logoutAdminSession(API, fetchImpl as unknown as typeof fetch),
    ).rejects.toThrow("offline");
    expect(hasFreshAccessToken()).toBe(true);
  });

  it("keeps local state when the server cannot confirm revocation", async () => {
    setAccessToken("tok", 900);
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({}, 503));
    await expect(
      logoutAdminSession(API, fetchImpl as unknown as typeof fetch),
    ).rejects.toThrow(/could not revoke/i);
    expect(hasFreshAccessToken()).toBe(true);
  });
});

describe("subscribers", () => {
  it("notifies on sign-in and sign-out, and unsubscribes cleanly", () => {
    const seen: boolean[] = [];
    const off = onAdminSessionChange((v) => seen.push(v));
    setAccessToken("t", 900);
    clearAccessToken();
    off();
    setAccessToken("t2", 900);
    expect(seen).toEqual([true, false]);
  });

  it("survives a throwing subscriber", () => {
    onAdminSessionChange(() => {
      throw new Error("bad subscriber");
    });
    expect(() => setAccessToken("t", 900)).not.toThrow();
  });
});
