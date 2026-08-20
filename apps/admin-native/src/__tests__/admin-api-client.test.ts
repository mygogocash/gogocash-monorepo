import { describe, expect, it, vi } from "vitest";

import { AdminApiError, createAdminApiClient } from "@admin/api/client";
import {
  type AdminSession,
  type SecureStoreLike,
  createSecureAdminSessionStore,
} from "@admin/auth/adminSessionStore";

const BASE = "https://api.example";

function fakeSecureStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItemAsync: vi.fn(async (k: string) => data.get(k) ?? null),
    setItemAsync: vi.fn(async (k: string, v: string) => {
      data.set(k, v);
    }),
    deleteItemAsync: vi.fn(async (k: string) => {
      data.delete(k);
    }),
  } satisfies SecureStoreLike;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const live: AdminSession = {
  access_token: "access-1",
  refresh_token: "refresh-1",
  access_expires_at: 9_999_999_999_999,
  _id: "admin-1",
  role: "support",
  writes_enabled: true,
};

async function storeWith(session?: AdminSession) {
  const store = createSecureAdminSessionStore(fakeSecureStore());
  if (session) await store.write(session);
  return store;
}

describe("login", () => {
  it("stores the session and never sends credentials as cookies", async () => {
    const store = await storeWith();
    const fetchImpl = vi.fn().mockResolvedValue(
      json({
        token: "a",
        refresh_token: "r",
        expires_in: 900,
        admin: { _id: "admin-1", role: "support" },
      }),
    );
    const client = createAdminApiClient({
      baseUrl: BASE,
      store,
      fetchImpl,
      now: () => 0,
    });

    await client.login("ops@gogocash.co", "pw");

    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${BASE}/admin/session/native/login`);
    expect(init.credentials).toBe("omit");
    const stored = await store.read();
    expect(stored).toMatchObject({
      access_token: "a",
      refresh_token: "r",
      _id: "admin-1",
    });
    expect(stored).not.toHaveProperty("scope");
    expect(stored).not.toHaveProperty("countrySet");
  });

  it("applies the renewal skew so a token is stale before it truly expires", async () => {
    const store = await storeWith();
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        json({ token: "a", refresh_token: "r", expires_in: 900 }),
      );
    const client = createAdminApiClient({
      baseUrl: BASE,
      store,
      fetchImpl,
      now: () => 0,
    });

    await client.login("ops@gogocash.co", "pw");
    // 900s TTL minus the 60s skew.
    await expect(store.read()).resolves.toMatchObject({
      access_expires_at: 840_000,
    });
  });

  it("explains a 404 as the feature flag being off", async () => {
    const store = await storeWith();
    const fetchImpl = vi.fn().mockResolvedValue(json({}, 404));
    const client = createAdminApiClient({ baseUrl: BASE, store, fetchImpl });

    await expect(client.login("a@b.co", "pw")).rejects.toThrow(/not enabled/i);
  });

  it("publishes identity only after login", async () => {
    const store = await storeWith();
    const notifyIdentity = vi.fn();
    const fetchImpl = vi.fn().mockResolvedValue(
      json({
        token: "secret-access",
        refresh_token: "secret-refresh",
        expires_in: 900,
        writes_enabled: true,
        admin: { _id: "admin-1", role: "support" },
      }),
    );
    const client = createAdminApiClient({
      baseUrl: BASE,
      store,
      fetchImpl,
      notifyIdentity,
    });

    await client.login("ops@gogocash.co", "pw");

    expect(notifyIdentity).toHaveBeenCalledWith({
      _id: "admin-1",
      role: "support",
      writesEnabled: true,
      scope: { kind: "hq" },
      countrySet: "all",
    });
    expect(JSON.stringify(notifyIdentity.mock.calls)).not.toContain(
      "secret-access",
    );
    expect(JSON.stringify(notifyIdentity.mock.calls)).not.toContain(
      "secret-refresh",
    );
  });

  it("keeps login geo scope in memory across refresh", async () => {
    const store = await storeWith();
    const notifyIdentity = vi.fn();
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        json({
          token: "access-1",
          refresh_token: "refresh-1",
          expires_in: 900,
          writes_enabled: true,
          admin: {
            _id: "admin-1",
            role: "support",
            scope: { kind: "country", countryCodes: ["TH"] },
            countrySet: ["TH"],
          },
        }),
      )
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(
        json({
          token: "access-2",
          refresh_token: "refresh-2",
          expires_in: 900,
          writes_enabled: true,
        }),
      )
      .mockResolvedValueOnce(json({ ok: true }));
    const client = createAdminApiClient({
      baseUrl: BASE,
      store,
      fetchImpl,
      notifyIdentity,
      now: () => 0,
    });

    await client.login("th@gogocash.co", "pw");
    expect(notifyIdentity).toHaveBeenLastCalledWith({
      _id: "admin-1",
      role: "support",
      writesEnabled: true,
      scope: { kind: "country", countryCodes: ["TH"] },
      countrySet: ["TH"],
    });
    await expect(store.read()).resolves.not.toHaveProperty("scope");

    await client.request("/admin/partners");
    expect(notifyIdentity).toHaveBeenLastCalledWith({
      _id: "admin-1",
      role: "support",
      writesEnabled: true,
      scope: { kind: "country", countryCodes: ["TH"] },
      countrySet: ["TH"],
    });
  });
});

describe("request auth", () => {
  it("sends Bearer from the store", async () => {
    const store = await storeWith(live);
    const fetchImpl = vi.fn().mockResolvedValue(json({ ok: true }));
    const client = createAdminApiClient({ baseUrl: BASE, store, fetchImpl });

    await client.request("/admin/partners");

    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer access-1",
    );
    expect(init.credentials).toBe("omit");
  });

  it("fails closed with NO request when there is no session", async () => {
    const store = await storeWith();
    const fetchImpl = vi.fn();
    const client = createAdminApiClient({ baseUrl: BASE, store, fetchImpl });

    await expect(client.request("/admin/partners")).rejects.toBeInstanceOf(
      AdminApiError,
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("sends nothing when the selected bearer belongs to a different reviewed admin", async () => {
    const store = await storeWith({ ...live, _id: "admin-b" });
    const fetchImpl = vi.fn();
    const client = createAdminApiClient({ baseUrl: BASE, store, fetchImpl });

    const error = await client
      .request(
        "/withdraw/create-conversion-reward",
        { method: "POST" },
        "admin-a",
      )
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AdminApiError);
    expect((error as AdminApiError).code).toBe(
      "ADMIN_SESSION_IDENTITY_CHANGED",
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("refresh behaviour", () => {
  it("refreshes on 401 and retries the original request once", async () => {
    const store = await storeWith(live);
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(
        json({
          token: "access-2",
          refresh_token: "refresh-2",
          expires_in: 900,
        }),
      )
      .mockResolvedValueOnce(json({ data: "ok" }));
    const client = createAdminApiClient({
      baseUrl: BASE,
      store,
      fetchImpl,
      now: () => 0,
    });

    await expect(client.request("/admin/partners")).resolves.toEqual({
      data: "ok",
    });

    const refreshCall = fetchImpl.mock.calls[1] as [string, RequestInit];
    expect(refreshCall[0]).toBe(`${BASE}/admin/session/native/refresh`);
    // camelCase — AdminNativeRefreshDto, NOT the customer client's refresh_token
    expect(JSON.parse(refreshCall[1].body as string)).toEqual({
      refreshToken: "refresh-1",
    });
    const retry = fetchImpl.mock.calls[2] as [string, RequestInit];
    expect((retry[1].headers as Record<string, string>).Authorization).toBe(
      "Bearer access-2",
    );
  });

  it("preserves identity across a refresh", async () => {
    const store = await storeWith(live);
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(
        json({
          token: "access-2",
          refresh_token: "refresh-2",
          expires_in: 900,
        }),
      )
      .mockResolvedValueOnce(json({}));
    const client = createAdminApiClient({
      baseUrl: BASE,
      store,
      fetchImpl,
      now: () => 0,
    });

    await client.request("/admin/partners");
    // The refresh response carries no admin block; identity must survive.
    await expect(store.read()).resolves.toMatchObject({
      _id: "admin-1",
      role: "support",
    });
  });

  it("publishes a live writes-enabled revocation from refresh", async () => {
    const store = await storeWith(live);
    const notifyIdentity = vi.fn();
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(
        json({
          token: "access-2",
          refresh_token: "refresh-2",
          expires_in: 900,
          writes_enabled: false,
        }),
      )
      .mockResolvedValueOnce(json({ ok: true }));
    const client = createAdminApiClient({
      baseUrl: BASE,
      store,
      fetchImpl,
      notifyIdentity,
      now: () => 0,
    });

    await client.request("/admin/partners");

    expect(notifyIdentity).toHaveBeenLastCalledWith({
      _id: "admin-1",
      role: "support",
      writesEnabled: false,
    });
    expect(JSON.stringify(notifyIdentity.mock.calls)).not.toContain("access-2");
    await expect(store.read()).resolves.toMatchObject({
      writes_enabled: false,
    });
  });

  it("clears the session when refresh returns 401", async () => {
    const store = await storeWith(live);
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(json({ ok: true }));
    const client = createAdminApiClient({ baseUrl: BASE, store, fetchImpl });

    await expect(client.request("/admin/partners")).rejects.toThrow(/expired/i);
    await expect(store.read()).resolves.toBeNull();
    expect(fetchImpl.mock.calls[2][0]).toBe(
      `${BASE}/admin/session/native/logout`,
    );
  });

  it("clears on 404 — the kill switch was thrown under a live fleet", async () => {
    const store = await storeWith(live);
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(json({}, 404))
      .mockResolvedValueOnce(json({ ok: true }));
    const client = createAdminApiClient({ baseUrl: BASE, store, fetchImpl });

    await expect(client.request("/admin/partners")).rejects.toThrow();
    // A client that only special-cases 401 would retry a 404 forever.
    await expect(store.read()).resolves.toBeNull();
  });

  it("retains a disabled session when server-chain revocation is uncertain", async () => {
    const store = await storeWith(live);
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(json({}, 404))
      .mockResolvedValueOnce(json({}, 503));
    const client = createAdminApiClient({ baseUrl: BASE, store, fetchImpl });

    const error = await client
      .request("/admin/partners")
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AdminApiError);
    expect((error as AdminApiError).code).toBe(
      "ADMIN_SESSION_REFRESH_UNAVAILABLE",
    );
    await expect(store.read()).resolves.toMatchObject({
      refresh_token: "refresh-1",
      writes_enabled: false,
    });
  });

  it.each([
    ["503", () => Promise.resolve(json({}, 503))],
    ["network error", () => Promise.reject(new Error("offline"))],
  ])(
    "preserves the credential but denies writes after a %s during refresh",
    async (_label, failRefresh) => {
      const store = await storeWith(live);
      const notifyIdentity = vi.fn();
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(json({}, 401))
        .mockImplementationOnce(failRefresh);
      const client = createAdminApiClient({
        baseUrl: BASE,
        store,
        fetchImpl,
        notifyIdentity,
      });

      const error = await client
        .request("/admin/partners")
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AdminApiError);
      expect((error as AdminApiError).status).toBe(503);
      expect((error as AdminApiError).code).toBe(
        "ADMIN_SESSION_REFRESH_UNAVAILABLE",
      );
      await expect(store.read()).resolves.toMatchObject({
        access_token: "access-1",
        refresh_token: "refresh-1",
        writes_enabled: false,
      });
      expect(notifyIdentity).toHaveBeenLastCalledWith({
        _id: "admin-1",
        role: "support",
        writesEnabled: false,
      });
    },
  );

  it("does not collapse refreshes for different failed access tokens", async () => {
    const store = await storeWith({ ...live, access_expires_at: 0 });
    const firstRefresh = deferred<Response>();
    let refreshCalls = 0;
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith("/native/login")) {
        return json({
          token: "access-new",
          refresh_token: "refresh-new",
          expires_in: 0,
          writes_enabled: true,
          admin: { _id: "admin-new", role: "superadmin" },
        });
      }
      if (url.endsWith("/native/refresh")) {
        refreshCalls += 1;
        if (refreshCalls === 1) return firstRefresh.promise;
        return json({
          token: "access-newer",
          refresh_token: "refresh-newer",
          expires_in: 900,
          writes_enabled: true,
        });
      }
      return json({ ok: true });
    });
    const notifyIdentity = vi.fn();
    const client = createAdminApiClient({
      baseUrl: BASE,
      store,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      notifyIdentity,
      now: () => 1,
    });

    const staleRequest = client.request("/admin/stale");
    await vi.waitFor(() => expect(refreshCalls).toBe(1));
    await client.login("new@gogocash.co", "pw");

    const newRequest = client.request("/admin/new");
    await vi.waitFor(() => expect(refreshCalls).toBe(2));
    await expect(newRequest).resolves.toEqual({ ok: true });

    // The old token is now rejected after the newer login and rotation won.
    firstRefresh.resolve(json({}, 401));
    await expect(staleRequest).resolves.toEqual({ ok: true });

    await expect(store.read()).resolves.toMatchObject({
      access_token: "access-newer",
      refresh_token: "refresh-newer",
      _id: "admin-new",
    });
    expect(notifyIdentity).not.toHaveBeenLastCalledWith(null);
  });

  it("reports a refresh-store failure as transient, not expired auth", async () => {
    const backing = await storeWith({ ...live, access_expires_at: 0 });
    const store = {
      ...backing,
      replaceIfAccessTokenMatches: vi
        .fn()
        .mockRejectedValue(new Error("secure store unavailable")),
    };
    const fetchImpl = vi.fn().mockRejectedValue(new Error("offline"));
    const client = createAdminApiClient({
      baseUrl: BASE,
      store,
      fetchImpl,
      now: () => 1,
    });

    const error = await client
      .request("/admin/partners")
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AdminApiError);
    expect((error as AdminApiError).status).toBe(503);
    expect((error as AdminApiError).message).not.toMatch(/expired|not signed/i);
    await expect(backing.read()).resolves.toMatchObject({
      access_token: "access-1",
      refresh_token: "refresh-1",
    });
  });

  it("collapses concurrent 401s into ONE refresh", async () => {
    const store = await storeWith(live);
    let refreshCalls = 0;
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith("/native/refresh")) {
        refreshCalls += 1;
        return json({
          token: "access-2",
          refresh_token: "refresh-2",
          expires_in: 900,
        });
      }
      return json({}, 401);
    });
    const client = createAdminApiClient({
      baseUrl: BASE,
      store,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => 0,
    });

    await Promise.allSettled([
      client.request("/admin/partners"),
      client.request("/admin/activity"),
      client.request("/admin/users"),
    ]);

    expect(refreshCalls).toBe(1);
  });

  it("refreshes proactively once inside the skew window", async () => {
    const store = await storeWith({ ...live, access_expires_at: 500 });
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        json({
          token: "access-2",
          refresh_token: "refresh-2",
          expires_in: 900,
        }),
      )
      .mockResolvedValueOnce(json({ ok: true }));
    const client = createAdminApiClient({
      baseUrl: BASE,
      store,
      fetchImpl,
      now: () => 1_000,
    });

    await client.request("/admin/partners");
    // Refresh happened FIRST, without waiting for a 401.
    expect((fetchImpl.mock.calls[0] as [string])[0]).toContain(
      "/native/refresh",
    );
  });
});

describe("logout", () => {
  it("revokes the native refresh chain before clearing locally", async () => {
    const store = await storeWith(live);
    const fetchImpl = vi.fn().mockResolvedValue(json({ ok: true }));
    const client = createAdminApiClient({ baseUrl: BASE, store, fetchImpl });

    await client.logout();
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${BASE}/admin/session/native/logout`);
    expect(init.credentials).toBe("omit");
    expect(JSON.parse(init.body as string)).toEqual({
      refreshToken: "refresh-1",
    });
    await expect(store.read()).resolves.toBeNull();
  });

  it("publishes signed-out without exposing the cleared credential", async () => {
    const store = await storeWith(live);
    const notifyIdentity = vi.fn();
    const client = createAdminApiClient({
      baseUrl: BASE,
      store,
      fetchImpl: vi.fn().mockResolvedValue(json({ ok: true })),
      notifyIdentity,
    });

    await client.logout();

    expect(notifyIdentity).toHaveBeenCalledWith(null);
    expect(JSON.stringify(notifyIdentity.mock.calls)).not.toContain("access-1");
    expect(JSON.stringify(notifyIdentity.mock.calls)).not.toContain(
      "refresh-1",
    );
  });

  it("keeps the persisted session and does not publish signed-out when clear fails", async () => {
    const secure = fakeSecureStore();
    const store = createSecureAdminSessionStore(secure);
    await store.write(live);
    secure.deleteItemAsync.mockRejectedValueOnce(
      new Error("secure store unavailable"),
    );
    const notifyIdentity = vi.fn();
    const client = createAdminApiClient({
      baseUrl: BASE,
      store,
      fetchImpl: vi.fn().mockResolvedValue(json({ ok: true })),
      notifyIdentity,
    });

    await expect(client.logout()).rejects.toThrow(/store unavailable/i);

    await expect(store.read()).resolves.toEqual(live);
    expect(notifyIdentity).not.toHaveBeenCalled();
  });

  it.each([
    ["network failure", () => Promise.reject(new Error("offline"))],
    ["server refusal", () => Promise.resolve(json({}, 503))],
  ])(
    "keeps the session when %s leaves revocation uncertain",
    async (_label, reply) => {
      const store = await storeWith(live);
      const notifyIdentity = vi.fn();
      const client = createAdminApiClient({
        baseUrl: BASE,
        store,
        fetchImpl: vi.fn().mockImplementation(reply),
        notifyIdentity,
      });

      await expect(client.logout()).rejects.toThrow(/could not revoke/i);
      await expect(store.read()).resolves.toEqual(live);
      expect(notifyIdentity).not.toHaveBeenCalled();
    },
  );

  it("does not clear or claim success over a newer login", async () => {
    const store = await storeWith(live);
    const response = deferred<Response>();
    const notifyIdentity = vi.fn();
    const fetchImpl = vi.fn().mockReturnValue(response.promise);
    const client = createAdminApiClient({
      baseUrl: BASE,
      store,
      fetchImpl,
      notifyIdentity,
    });

    const logout = client.logout();
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    await store.write({
      ...live,
      access_token: "access-new",
      refresh_token: "refresh-new",
      _id: "admin-new",
    });
    response.resolve(json({ ok: true }));
    await expect(logout).rejects.toThrow(/newer admin session/i);

    await expect(store.read()).resolves.toMatchObject({
      access_token: "access-new",
      refresh_token: "refresh-new",
      _id: "admin-new",
    });
    expect(notifyIdentity).not.toHaveBeenCalled();
  });

  it("waits for an in-flight refresh, then revokes and clears the rotated session", async () => {
    const expired = { ...live, access_expires_at: 0 };
    const store = await storeWith(expired);
    const refreshResponse = deferred<Response>();
    const fetchImpl = vi.fn((url: string) => {
      if (url.endsWith("/native/refresh")) return refreshResponse.promise;
      if (url.endsWith("/native/logout"))
        return Promise.resolve(json({ ok: true }));
      return Promise.resolve(json({ ok: true }));
    });
    const client = createAdminApiClient({
      baseUrl: BASE,
      store,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => 1,
    });

    const request = client.request("/admin/partners");
    await vi.waitFor(() =>
      expect(
        fetchImpl.mock.calls.some(([url]) =>
          String(url).endsWith("/native/refresh"),
        ),
      ).toBe(true),
    );
    const logout = client.logout();
    refreshResponse.resolve(
      json({
        token: "access-2",
        refresh_token: "refresh-2",
        expires_in: 900,
        writes_enabled: true,
      }),
    );

    await request.catch(() => undefined);
    await logout;

    const logoutCall = fetchImpl.mock.calls.find(([url]) =>
      String(url).endsWith("/native/logout"),
    ) as [string, RequestInit] | undefined;
    expect(JSON.parse(String(logoutCall?.[1].body))).toEqual({
      refreshToken: "refresh-2",
    });
    await expect(store.read()).resolves.toBeNull();
  });
});

describe("structured API errors", () => {
  it("preserves the authoritative native-write refusal code", async () => {
    const store = await storeWith(live);
    const notifyIdentity = vi.fn();
    const fetchImpl = vi.fn().mockResolvedValue(
      json(
        {
          statusCode: 403,
          code: "ADMIN_NATIVE_WRITES_DISABLED",
          message: "Native admin writes are disabled.",
        },
        403,
      ),
    );
    const client = createAdminApiClient({
      baseUrl: BASE,
      store,
      fetchImpl,
      notifyIdentity,
    });

    const error = await client
      .request("/admin/point")
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AdminApiError);
    expect((error as AdminApiError).status).toBe(403);
    expect((error as AdminApiError).code).toBe("ADMIN_NATIVE_WRITES_DISABLED");
    await expect(store.read()).resolves.toMatchObject({
      access_token: "access-1",
      refresh_token: "refresh-1",
      writes_enabled: false,
    });
    expect(notifyIdentity).toHaveBeenLastCalledWith({
      _id: "admin-1",
      role: "support",
      writesEnabled: false,
    });
  });

  it("does not apply an old write-refusal response to a newer session", async () => {
    const store = await storeWith(live);
    const response = deferred<Response>();
    const notifyIdentity = vi.fn();
    const fetchImpl = vi.fn().mockImplementation(() => response.promise);
    const client = createAdminApiClient({
      baseUrl: BASE,
      store,
      fetchImpl,
      notifyIdentity,
    });

    const oldRequest = client
      .request("/admin/point")
      .catch((caught: unknown) => caught);
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    await store.write({
      ...live,
      access_token: "access-new",
      refresh_token: "refresh-new",
      _id: "admin-new",
      writes_enabled: true,
    });

    response.resolve(json({ code: "ADMIN_NATIVE_WRITES_DISABLED" }, 403));
    const error = await oldRequest;

    expect(error).toBeInstanceOf(AdminApiError);
    await expect(store.read()).resolves.toMatchObject({
      access_token: "access-new",
      writes_enabled: true,
    });
    expect(notifyIdentity).not.toHaveBeenCalled();
  });

  it("applies a write refusal to the refreshed session that sent the retry", async () => {
    const store = await storeWith(live);
    const notifyIdentity = vi.fn();
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(
        json({
          token: "access-2",
          refresh_token: "refresh-2",
          expires_in: 900,
          writes_enabled: true,
        }),
      )
      .mockResolvedValueOnce(
        json({ code: "ADMIN_NATIVE_WRITES_DISABLED" }, 403),
      );
    const client = createAdminApiClient({
      baseUrl: BASE,
      store,
      fetchImpl,
      notifyIdentity,
      now: () => 0,
    });

    const error = await client
      .request("/admin/point")
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AdminApiError);
    expect((error as AdminApiError).code).toBe("ADMIN_NATIVE_WRITES_DISABLED");
    await expect(store.read()).resolves.toMatchObject({
      access_token: "access-2",
      refresh_token: "refresh-2",
      writes_enabled: false,
    });
    expect(notifyIdentity).toHaveBeenLastCalledWith({
      _id: "admin-1",
      role: "support",
      writesEnabled: false,
    });
  });
});
