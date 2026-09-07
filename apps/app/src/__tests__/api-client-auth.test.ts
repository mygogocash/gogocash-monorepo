import { afterEach, describe, expect, it, vi } from "vitest";
import { createMobileApiClient } from "../api/client";
import type { MobileSessionStore } from "../auth/session";
import { subscribeLegalAcceptanceRecheck } from "../legal/legalAcceptanceRecheck";

function makeStore(
  token = "backend-jwt",
  refreshToken?: string,
): MobileSessionStore {
  let session: Record<string, string> | null = { access_token: token };
  if (refreshToken) {
    session.refresh_token = refreshToken;
  }
  return {
    clearSession: vi.fn(async () => {
      session = null;
    }),
    clearSessionIfAccessTokenMatches: vi.fn(async (expected) => {
      if (session?.access_token !== expected) return false;
      session = null;
      return true;
    }),
    getSession: vi.fn(async () => (session ? { ...session } : null)),
    setSession: vi.fn(async (next) => {
      session = { ...(session ?? {}), ...next } as Record<string, string>;
    }),
    updateSessionIfAccessTokenMatches: vi.fn(async (expected, updates) => {
      if (session?.access_token !== expected) return false;
      session = { ...session, ...updates } as Record<string, string>;
      return true;
    }),
  };
}

describe("createMobileApiClient auth token selection", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("given user A's provider credential survives before user B signs in > then sends only user B's backend JWT", async () => {
    const fetchImpl = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit): Promise<Response> =>
        ({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true }),
        }) as Response,
    );
    const lingeringUserAFirebaseToken = "firebase-user-a";

    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sessionStore: makeStore("backend-user-b"),
    });

    await client.get("/offer");

    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer backend-user-b",
    );
    expect(JSON.stringify(fetchImpl.mock.calls)).not.toContain(
      lingeringUserAFirebaseToken,
    );
  });

  it("given B replaces A before an identity-bound JSON request > then sends nothing", async () => {
    const fetchImpl = vi.fn();
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sessionStore: {
        ...makeStore("backend-user-b"),
        getSession: vi.fn(async () => ({
          _id: "user-b",
          access_token: "backend-user-b",
        })),
      },
    });

    await expect(
      client.get("/user/profile", {
        expectedSessionIdentity: {
          accessToken: "backend-user-a",
          accountId: "user-a",
        },
      }),
    ).rejects.toMatchObject({ code: "SESSION_CHANGED", status: 0 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("given B replaces A before an identity-bound multipart request > then sends nothing", async () => {
    const fetchImpl = vi.fn();
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sessionStore: {
        ...makeStore("backend-user-b"),
        getSession: vi.fn(async () => ({
          _id: "user-b",
          access_token: "backend-user-b",
        })),
      },
    });

    await expect(
      client.postFormData(
        "/user/profile/avatar",
        new FormData(),
        {
          expectedSessionIdentity: {
            accessToken: "backend-user-a",
            accountId: "user-a",
          },
        },
      ),
    ).rejects.toMatchObject({ code: "SESSION_CHANGED", status: 0 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("given consent blocks while A becomes B > then an identity-bound JSON request re-reads and sends nothing", async () => {
    let currentSession = {
      _id: "user-a",
      access_token: "backend-user-a",
    };
    let releaseConsent: ((value: string | null) => void) | undefined;
    const consentGate = new Promise<string | null>((resolve) => {
      releaseConsent = resolve;
    });
    const fetchImpl = vi.fn();
    const getConsentId = vi.fn(() => consentGate);
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getConsentId,
      sessionStore: {
        ...makeStore("backend-user-a"),
        getSession: vi.fn(async () => ({ ...currentSession })),
      },
    });

    const pending = client.get("/user/profile", {
      expectedSessionIdentity: {
        accessToken: "backend-user-a",
        accountId: "user-a",
      },
    });
    await vi.waitFor(() => expect(getConsentId).toHaveBeenCalledOnce());
    currentSession = {
      _id: "user-b",
      access_token: "backend-user-b",
    };
    releaseConsent?.("consent-id");

    await expect(pending).rejects.toMatchObject({
      code: "SESSION_CHANGED",
      status: 0,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("given consent blocks while A becomes B > then an identity-bound multipart request re-reads and sends nothing", async () => {
    let currentSession = {
      _id: "user-a",
      access_token: "backend-user-a",
    };
    let releaseConsent: ((value: string | null) => void) | undefined;
    const consentGate = new Promise<string | null>((resolve) => {
      releaseConsent = resolve;
    });
    const fetchImpl = vi.fn();
    const getConsentId = vi.fn(() => consentGate);
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getConsentId,
      sessionStore: {
        ...makeStore("backend-user-a"),
        getSession: vi.fn(async () => ({ ...currentSession })),
      },
    });

    const pending = client.postFormData(
      "/user/profile/avatar",
      new FormData(),
      {
        expectedSessionIdentity: {
          accessToken: "backend-user-a",
          accountId: "user-a",
        },
      },
    );
    await vi.waitFor(() => expect(getConsentId).toHaveBeenCalledOnce());
    currentSession = {
      _id: "user-b",
      access_token: "backend-user-b",
    };
    releaseConsent?.("consent-id");

    await expect(pending).rejects.toMatchObject({
      code: "SESSION_CHANGED",
      status: 0,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("given A refreshes its token before a bound request > then sends A's current token", async () => {
    const fetchImpl = vi.fn(async () => Response.json({ ok: true }));
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl,
      sessionStore: {
        ...makeStore("refreshed-user-a"),
        getSession: vi.fn(async () => ({
          _id: "user-a",
          access_token: "refreshed-user-a",
        })),
      },
    });

    await client.get("/user/profile", {
      expectedSessionIdentity: {
        accessToken: "old-user-a",
        accountId: "user-a",
      },
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api-staging.gogocash.co/user/profile",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer refreshed-user-a",
        }),
      }),
    );
  });

  it("given a multipart 401 on the backend JWT itself > then full session invalidation runs once", async () => {
    const fetchImpl = vi.fn(
      async (): Promise<Response> =>
        ({
          ok: false,
          status: 401,
          text: async () => JSON.stringify({ message: "expired" }),
        }) as Response,
    );
    const sessionStore = makeStore("backend-jwt");
    const invalidateSession = vi.fn(async () => {});

    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      invalidateSession,
      sessionStore,
    });

    const formData = { append: () => {} } as unknown as FormData;
    await expect(
      client.postFormData("/user/profile/avatar", formData),
    ).rejects.toMatchObject({ status: 401 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(invalidateSession).toHaveBeenCalledTimes(1);
    expect(invalidateSession).toHaveBeenCalledWith("backend-jwt");
    expect(sessionStore.clearSession).not.toHaveBeenCalled();
  });

  it("given a multipart domain conflict > then preserves the safe server error code", async () => {
    const fetchImpl = vi.fn(
      async (): Promise<Response> =>
        ({
          ok: false,
          status: 409,
          text: async () =>
            JSON.stringify({
              code: "WITHDRAW_METHOD_DUPLICATE",
              message: "Account number already exists",
            }),
        }) as Response,
    );
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sessionStore: makeStore(),
    });

    const formData = { append: () => {} } as unknown as FormData;
    await expect(
      client.postFormData("/withdraw/method", formData),
    ).rejects.toMatchObject({
      code: "WITHDRAW_METHOD_DUPLICATE",
      message: "Account number already exists",
      status: 409,
    });
  });

  it("given an aborted JSON request after backend refresh > then cancels the retry without clearing the session", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(
      async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        if (String(url).endsWith("/auth/refresh")) {
          return Response.json({ token: "fresh-access" }, { status: 201 });
        }
        const authorization = (init?.headers as Record<string, string>)
          .Authorization;
        if (authorization === "Bearer backend-jwt") {
          return Response.json({ message: "expired" }, { status: 401 });
        }
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(
              new DOMException("The operation was aborted.", "AbortError"),
            );
          });
        });
      },
    );
    const sessionStore = makeStore("backend-jwt", "refresh-token");
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sessionStore,
    });

    const pending = client.post(
      "/involve/create-affiliate",
      { offer_id: 1 },
      undefined,
      { signal: controller.signal },
    );
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(3));
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(sessionStore.clearSession).not.toHaveBeenCalled();
    expect((fetchImpl.mock.calls[0]?.[1] as RequestInit).signal).toBe(
      controller.signal,
    );
    expect(
      (fetchImpl.mock.calls[1]?.[1] as RequestInit).signal,
    ).toBeUndefined();
    expect((fetchImpl.mock.calls[2]?.[1] as RequestInit).signal).toBe(
      controller.signal,
    );
  });

  it("given a late 401 from user A after user B signs in > then does not refresh or clear user B", async () => {
    let currentSession = {
      access_token: "backend-user-a",
      refresh_token: "refresh-user-a",
    };
    let resolveRequest: ((value: Response) => void) | undefined;
    const responseGate = new Promise<Response>((resolve) => {
      resolveRequest = resolve;
    });
    const sessionStore: MobileSessionStore = {
      clearSession: vi.fn(async () => {}),
      getSession: vi.fn(async () => ({ ...currentSession })),
      setSession: vi.fn(async () => {}),
    };
    const invalidateSession = vi.fn(async () => {});
    const fetchImpl = vi.fn(async () => responseGate);
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      invalidateSession,
      sessionStore,
    });

    const pending = client.get("/profile");
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    currentSession = {
      access_token: "backend-user-b",
      refresh_token: "refresh-user-b",
    };
    resolveRequest?.(Response.json({ message: "expired A" }, { status: 401 }));

    await expect(pending).rejects.toMatchObject({ status: 401 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(invalidateSession).not.toHaveBeenCalled();
    expect(sessionStore.clearSession).not.toHaveBeenCalled();
  });

  it("given user B signs in while user A refresh is in flight > then the A response cannot overwrite B", async () => {
    let currentSession = {
      access_token: "backend-user-a",
      refresh_token: "refresh-user-a",
    };
    let announceRefreshStarted: (() => void) | undefined;
    let resolveRefresh: ((value: Response) => void) | undefined;
    const refreshStarted = new Promise<void>((resolve) => {
      announceRefreshStarted = resolve;
    });
    const refreshGate = new Promise<Response>((resolve) => {
      resolveRefresh = resolve;
    });
    const sessionStore: MobileSessionStore = {
      clearSession: vi.fn(async () => {
        currentSession = { access_token: "", refresh_token: "" };
      }),
      clearSessionIfAccessTokenMatches: vi.fn(async (expected) => {
        if (currentSession.access_token !== expected) return false;
        currentSession = { access_token: "", refresh_token: "" };
        return true;
      }),
      getSession: vi.fn(async () => ({ ...currentSession })),
      setSession: vi.fn(async (next) => {
        currentSession = {
          access_token: String(next.access_token ?? ""),
          refresh_token: String(next.refresh_token ?? ""),
        };
      }),
      updateSessionIfAccessTokenMatches: vi.fn(async (expected, updates) => {
        if (currentSession.access_token !== expected) return false;
        currentSession = {
          ...currentSession,
          access_token: String(updates.access_token ?? ""),
          refresh_token: String(updates.refresh_token ?? ""),
        };
        return true;
      }),
    };
    const fetchImpl = vi.fn(
      async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        if (String(url).endsWith("/auth/refresh")) {
          announceRefreshStarted?.();
          return refreshGate;
        }
        const auth = (init?.headers as Record<string, string> | undefined)
          ?.Authorization;
        return auth === "Bearer refreshed-user-a"
          ? Response.json({ shouldNotRun: true })
          : Response.json({ message: "expired A" }, { status: 401 });
      },
    );
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sessionStore,
    });

    const pending = client.get("/profile");
    await refreshStarted;
    await sessionStore.setSession({
      access_token: "backend-user-b",
      refresh_token: "refresh-user-b",
    });
    resolveRefresh?.(
      Response.json(
        { token: "refreshed-user-a", refresh_token: "new-refresh-user-a" },
        { status: 201 },
      ),
    );

    await expect(pending).rejects.toMatchObject({ status: 401 });
    await expect(sessionStore.getSession()).resolves.toMatchObject({
      access_token: "backend-user-b",
      refresh_token: "refresh-user-b",
    });
    expect(sessionStore.updateSessionIfAccessTokenMatches).toHaveBeenCalledWith(
      "backend-user-a",
      {
        access_token: "refreshed-user-a",
        refresh_token: "new-refresh-user-a",
      },
    );
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("given user B signs in after user A invalidation starts > then conditional teardown preserves B", async () => {
    let currentSession = { access_token: "backend-user-a" };
    let announceInvalidationStarted: (() => void) | undefined;
    let releaseInvalidation: (() => void) | undefined;
    const invalidationStarted = new Promise<void>((resolve) => {
      announceInvalidationStarted = resolve;
    });
    const invalidationGate = new Promise<void>((resolve) => {
      releaseInvalidation = resolve;
    });
    const clearIfMatching = vi.fn(async (expected: string) => {
      if (currentSession.access_token !== expected) return false;
      currentSession = { access_token: "" };
      return true;
    });
    const sessionStore: MobileSessionStore = {
      clearSession: vi.fn(async () => {
        currentSession = { access_token: "" };
      }),
      clearSessionIfAccessTokenMatches: clearIfMatching,
      getSession: vi.fn(async () => ({ ...currentSession })),
      setSession: vi.fn(async (next) => {
        currentSession = { access_token: String(next.access_token ?? "") };
      }),
      updateSessionIfAccessTokenMatches: vi.fn(async () => false),
    };
    const invalidateSession = vi.fn(async (failedToken: string) => {
      announceInvalidationStarted?.();
      await invalidationGate;
      await clearIfMatching(failedToken);
    });
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: vi.fn(async () =>
        Response.json({ message: "expired A" }, { status: 401 }),
      ),
      invalidateSession,
      sessionStore,
    });

    const pending = client.get("/profile");
    await invalidationStarted;
    await sessionStore.setSession({ access_token: "backend-user-b" });
    releaseInvalidation?.();

    await expect(pending).rejects.toMatchObject({ status: 401 });
    await expect(sessionStore.getSession()).resolves.toMatchObject({
      access_token: "backend-user-b",
    });
    expect(clearIfMatching).toHaveBeenCalledWith("backend-user-a");
    expect(sessionStore.clearSession).not.toHaveBeenCalled();
  });

  it("given automatic invalidation fails transiently > then the same token can retry teardown", async () => {
    const invalidateSession = vi
      .fn<(failedToken: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("Keychain temporarily unavailable"))
      .mockResolvedValueOnce(undefined);
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: vi.fn(async () =>
        Response.json({ message: "expired" }, { status: 401 }),
      ),
      invalidateSession,
      sessionStore: makeStore("backend-jwt"),
    });

    await expect(client.get("/profile")).rejects.toMatchObject({
      code: "SESSION_TEARDOWN_FAILED",
    });
    await expect(client.get("/profile")).rejects.toMatchObject({
      code: undefined,
      status: 401,
    });
    expect(invalidateSession).toHaveBeenCalledTimes(2);
  });

  it("given refresh fails transiently > then a later request retries refresh instead of memoizing failure", async () => {
    let refreshCalls = 0;
    const fetchImpl = vi.fn(
      async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        if (String(url).endsWith("/auth/refresh")) {
          refreshCalls += 1;
          return refreshCalls === 1
            ? Response.json({ message: "temporary" }, { status: 503 })
            : Response.json(
                { token: "fresh-access", refresh_token: "fresh-refresh" },
                { status: 201 },
              );
        }
        const auth = (init?.headers as Record<string, string> | undefined)
          ?.Authorization;
        return auth === "Bearer fresh-access"
          ? Response.json({ ok: true })
          : Response.json({ message: "expired" }, { status: 401 });
      },
    );
    const invalidateSession = vi.fn(async () => {
      throw new Error("teardown temporarily unavailable");
    });
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      invalidateSession,
      sessionStore: makeStore("backend-jwt", "refresh-token"),
    });

    await expect(client.get("/profile")).rejects.toMatchObject({
      code: "SESSION_TEARDOWN_FAILED",
    });
    await expect(client.get("/profile")).resolves.toEqual({ ok: true });
    expect(refreshCalls).toBe(2);
    expect(invalidateSession).toHaveBeenCalledTimes(1);
  });

  it("given an expired backend JWT and a refresh_token > then rotates once and retries the request", async () => {
    const fetchImpl = vi.fn(
      async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const href = String(url);
        if (href.endsWith("/auth/refresh")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            refresh_token?: string;
          };
          expect(body.refresh_token).toBe("refresh-token");
          expect(
            (init?.headers as Record<string, string> | undefined)
              ?.Authorization,
          ).toBeUndefined();
          return {
            ok: true,
            status: 201,
            text: async () =>
              JSON.stringify({
                token: "fresh-access",
                refresh_token: "fresh-refresh",
              }),
          } as Response;
        }

        const auth = (init?.headers as Record<string, string> | undefined)
          ?.Authorization;
        if (auth === "Bearer backend-jwt") {
          return {
            ok: false,
            status: 401,
            text: async () => JSON.stringify({ message: "jwt expired" }),
          } as Response;
        }
        if (auth === "Bearer fresh-access") {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ ok: true }),
          } as Response;
        }
        return {
          ok: false,
          status: 500,
          text: async () => JSON.stringify({ message: "unexpected" }),
        } as Response;
      },
    );
    const sessionStore = makeStore("backend-jwt", "refresh-token");

    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sessionStore,
    });

    await expect(
      client.post("/involve/xtra-click", { id: 1 }),
    ).resolves.toEqual({ ok: true });
    expect(sessionStore.updateSessionIfAccessTokenMatches).toHaveBeenCalledWith(
      "backend-jwt",
      expect.objectContaining({
        access_token: "fresh-access",
        refresh_token: "fresh-refresh",
      }),
    );
    expect(sessionStore.clearSession).not.toHaveBeenCalled();
  });

  it("given refresh also fails > then clears the session once", async () => {
    const fetchImpl = vi.fn(
      async (url: RequestInfo | URL): Promise<Response> => {
        if (String(url).endsWith("/auth/refresh")) {
          return {
            ok: false,
            status: 401,
            text: async () => JSON.stringify({ message: "refresh expired" }),
          } as Response;
        }
        return {
          ok: false,
          status: 401,
          text: async () => JSON.stringify({ message: "jwt expired" }),
        } as Response;
      },
    );
    const sessionStore = makeStore("backend-jwt", "stale-refresh");

    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sessionStore,
    });

    await expect(client.get("/point/check")).rejects.toMatchObject({
      status: 401,
    });
    expect(sessionStore.clearSessionIfAccessTokenMatches).toHaveBeenCalledWith(
      "backend-jwt",
    );
    expect(sessionStore.clearSession).not.toHaveBeenCalled();
  });

  it("given two parallel 401s with refresh_token > then calls /auth/refresh once and both retries succeed", async () => {
    let refreshCalls = 0;
    let resolveRefresh: ((value: Response) => void) | undefined;
    const refreshGate = new Promise<Response>((resolve) => {
      resolveRefresh = resolve;
    });

    const fetchImpl = vi.fn(
      async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const href = String(url);
        if (href.endsWith("/auth/refresh")) {
          refreshCalls += 1;
          return refreshGate;
        }

        const auth = (init?.headers as Record<string, string> | undefined)
          ?.Authorization;
        if (auth === "Bearer backend-jwt") {
          return {
            ok: false,
            status: 401,
            text: async () => JSON.stringify({ message: "jwt expired" }),
          } as Response;
        }
        if (auth === "Bearer fresh-access") {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                path: href.includes("/point/check") ? "point" : "withdraw",
              }),
          } as Response;
        }
        return {
          ok: false,
          status: 500,
          text: async () => JSON.stringify({ message: "unexpected" }),
        } as Response;
      },
    );
    const sessionStore = makeStore("backend-jwt", "refresh-token");
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sessionStore,
    });

    const pendingA = client.get("/point/check");
    const pendingB = client.post("/withdraw/check");

    await vi.waitFor(() => expect(refreshCalls).toBe(1));
    resolveRefresh?.({
      ok: true,
      status: 201,
      text: async () =>
        JSON.stringify({
          token: "fresh-access",
          refresh_token: "fresh-refresh",
        }),
    } as Response);

    await expect(Promise.all([pendingA, pendingB])).resolves.toEqual([
      { path: "point" },
      { path: "withdraw" },
    ]);
    expect(refreshCalls).toBe(1);
    expect(sessionStore.clearSession).not.toHaveBeenCalled();
  });

  it("given a slow old-token 401 arrives after refresh completes > then it reuses the verified successful rotation", async () => {
    let refreshCalls = 0;
    let announceSlowStarted: (() => void) | undefined;
    let resolveSlowResponse: ((response: Response) => void) | undefined;
    const slowStarted = new Promise<void>((resolve) => {
      announceSlowStarted = resolve;
    });
    const slowResponse = new Promise<Response>((resolve) => {
      resolveSlowResponse = resolve;
    });
    const fetchImpl = vi.fn(
      async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const href = String(url);
        if (href.endsWith("/auth/refresh")) {
          refreshCalls += 1;
          return Response.json(
            { token: "fresh-access", refresh_token: "fresh-refresh" },
            { status: 201 },
          );
        }
        const auth = (init?.headers as Record<string, string> | undefined)
          ?.Authorization;
        if (href.endsWith("/slow") && auth === "Bearer backend-jwt") {
          announceSlowStarted?.();
          return slowResponse;
        }
        if (auth === "Bearer backend-jwt") {
          return Response.json({ message: "expired" }, { status: 401 });
        }
        return Response.json({
          path: href.endsWith("/slow") ? "slow" : "fast",
        });
      },
    );
    const sessionStore = makeStore("backend-jwt", "refresh-token");
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sessionStore,
    });

    const slow = client.get("/slow");
    await slowStarted;
    await expect(client.get("/fast")).resolves.toEqual({ path: "fast" });
    resolveSlowResponse?.(
      Response.json({ message: "late expired response" }, { status: 401 }),
    );

    await expect(slow).resolves.toEqual({ path: "slow" });
    expect(refreshCalls).toBe(1);
  });

  it("given B replaces A after A refresh completes > then a late A 401 cannot reuse A's rotation", async () => {
    let refreshCalls = 0;
    let announceSlowStarted: (() => void) | undefined;
    let resolveSlowResponse: ((response: Response) => void) | undefined;
    const slowStarted = new Promise<void>((resolve) => {
      announceSlowStarted = resolve;
    });
    const slowResponse = new Promise<Response>((resolve) => {
      resolveSlowResponse = resolve;
    });
    const fetchImpl = vi.fn(
      async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const href = String(url);
        if (href.endsWith("/auth/refresh")) {
          refreshCalls += 1;
          return Response.json(
            { token: "fresh-access", refresh_token: "fresh-refresh" },
            { status: 201 },
          );
        }
        const auth = (init?.headers as Record<string, string> | undefined)
          ?.Authorization;
        if (href.endsWith("/slow") && auth === "Bearer backend-jwt") {
          announceSlowStarted?.();
          return slowResponse;
        }
        if (auth === "Bearer backend-jwt") {
          return Response.json({ message: "expired" }, { status: 401 });
        }
        return Response.json({ ok: true });
      },
    );
    const sessionStore = makeStore("backend-jwt", "refresh-token");
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sessionStore,
    });

    const slow = client.get("/slow");
    await slowStarted;
    await expect(client.get("/fast")).resolves.toEqual({ ok: true });
    await sessionStore.setSession({
      access_token: "backend-user-b",
      refresh_token: "refresh-user-b",
    });
    resolveSlowResponse?.(
      Response.json({ message: "late expired response" }, { status: 401 }),
    );

    await expect(slow).rejects.toMatchObject({ status: 401 });
    await expect(sessionStore.getSession()).resolves.toMatchObject({
      access_token: "backend-user-b",
      refresh_token: "refresh-user-b",
    });
    expect(refreshCalls).toBe(1);
  });

  it("given parallel 401s and refresh fails > then clears the session and rejects both waiters", async () => {
    let refreshCalls = 0;
    let resolveRefresh: ((value: Response) => void) | undefined;
    const refreshGate = new Promise<Response>((resolve) => {
      resolveRefresh = resolve;
    });

    const fetchImpl = vi.fn(
      async (url: RequestInfo | URL): Promise<Response> => {
        if (String(url).endsWith("/auth/refresh")) {
          refreshCalls += 1;
          return refreshGate;
        }
        return {
          ok: false,
          status: 401,
          text: async () => JSON.stringify({ message: "jwt expired" }),
        } as Response;
      },
    );
    const sessionStore = makeStore("backend-jwt", "stale-refresh");
    const invalidateSession = vi.fn(async () => {});
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      invalidateSession,
      sessionStore,
    });

    const pendingA = client.get("/point/check");
    const pendingB = client.get("/offer");
    await vi.waitFor(() => expect(refreshCalls).toBe(1));
    resolveRefresh?.({
      ok: false,
      status: 401,
      text: async () => JSON.stringify({ message: "refresh expired" }),
    } as Response);

    await expect(pendingA).rejects.toMatchObject({ status: 401 });
    await expect(pendingB).rejects.toMatchObject({ status: 401 });
    // Both the refresh and the process-wide provider teardown are single-flight.
    expect(refreshCalls).toBe(1);
    expect(invalidateSession).toHaveBeenCalledTimes(1);
    expect(invalidateSession).toHaveBeenCalledWith("backend-jwt");
    expect(sessionStore.clearSession).not.toHaveBeenCalled();
  });
});

/**
 * #1359 — `TermsAcceptanceGuard` answers 428 `TERMS_REACCEPTANCE_REQUIRED` on
 * every guarded endpoint, while `LegalReacceptanceGate` only learns about a new
 * Terms version from a 60s poll. Handling that per screen does not scale and
 * did not hold: the affiliate mint on Shop Detail showed a wall no retry could
 * clear, and the GoGoLink path (`useGoLinkResolution`) silently fell back to an
 * untracked link, costing the member their cashback with nothing reported.
 *
 * The shared client already reacts to one status centrally — a 401 on an
 * authenticated request invalidates the session — and 428 is the same shape of
 * cross-cutting fact. Handling it here covers every guarded endpoint at once
 * instead of one call site at a time.
 */
describe("428 terms re-acceptance", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("given an authenticated 428 > asks the legal gate to re-check", async () => {
    const onRecheck = vi.fn();
    const unsubscribe = subscribeLegalAcceptanceRecheck(onRecheck);
    const fetchImpl = vi.fn(
      async (): Promise<Response> =>
        ({
          ok: false,
          status: 428,
          text: async () =>
            JSON.stringify({
              message: "Review and accept the current Terms to continue.",
              code: "TERMS_REACCEPTANCE_REQUIRED",
            }),
        }) as Response,
    );
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      invalidateSession: vi.fn(async () => {}),
      sessionStore: makeStore("backend-jwt"),
    });

    await expect(client.get("/offer/list")).rejects.toMatchObject({
      status: 428,
    });

    expect(onRecheck).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  // The session stays valid: a 428 says "accept the Terms", not "sign in
  // again". Clearing it here would log the member out mid-purchase.
  it("given an authenticated 428 > does not invalidate the session", async () => {
    const unsubscribe = subscribeLegalAcceptanceRecheck(vi.fn());
    const invalidateSession = vi.fn(async () => {});
    const fetchImpl = vi.fn(
      async (): Promise<Response> =>
        ({
          ok: false,
          status: 428,
          text: async () => JSON.stringify({ code: "TERMS_REACCEPTANCE_REQUIRED" }),
        }) as Response,
    );
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      invalidateSession,
      sessionStore: makeStore("backend-jwt"),
    });

    await expect(client.get("/offer/list")).rejects.toMatchObject({
      status: 428,
    });

    expect(invalidateSession).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("given an unauthenticated 428 > stays quiet, since there is no member to gate", async () => {
    const onRecheck = vi.fn();
    const unsubscribe = subscribeLegalAcceptanceRecheck(onRecheck);
    const fetchImpl = vi.fn(
      async (): Promise<Response> =>
        ({
          ok: false,
          status: 428,
          text: async () => JSON.stringify({ code: "TERMS_REACCEPTANCE_REQUIRED" }),
        }) as Response,
    );
    const store = makeStore("backend-jwt");
    await store.clearSession();
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      invalidateSession: vi.fn(async () => {}),
      sessionStore: store,
    });

    await expect(client.get("/offer/list")).rejects.toMatchObject({
      status: 428,
    });

    expect(onRecheck).not.toHaveBeenCalled();
    unsubscribe();
  });
});

/**
 * #1496 — the client half of the consent-heal pair.
 *
 * /auth/refresh was the ONE request that did not attach X-PDPA-Consent-ID:
 * the normal request paths read the consent id and set the header, but the
 * refresh POST built its own minimal header set. The API now links the consent
 * id to the token's owner on refresh — the self-healing path for members stuck
 * at deny_reason=missing_row — which only works if the client actually sends
 * the header there.
 */
describe("createMobileApiClient consent header on refresh (#1496)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function refreshCapturingFetch() {
    let refreshHeaders: Record<string, string> | undefined;
    const fetchImpl = vi.fn(
      async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        if (String(url).endsWith("/auth/refresh")) {
          refreshHeaders = init?.headers as Record<string, string>;
          return Response.json(
            { token: "fresh-access", refresh_token: "fresh-refresh" },
            { status: 201 },
          );
        }
        const auth = (init?.headers as Record<string, string> | undefined)
          ?.Authorization;
        if (auth === "Bearer fresh-access") {
          return Response.json({ ok: true }, { status: 200 });
        }
        return Response.json({ message: "expired" }, { status: 401 });
      },
    );
    return { fetchImpl, headers: () => refreshHeaders };
  }

  it("given a consent id > then the refresh request carries X-PDPA-Consent-ID", async () => {
    const { fetchImpl, headers } = refreshCapturingFetch();
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getConsentId: async () => "install-heal",
      sessionStore: makeStore("stale-access", "old-refresh"),
    });

    await client.get("/offer");

    expect(headers()).toBeDefined();
    expect(headers()?.["X-PDPA-Consent-ID"]).toBe("install-heal");
  });

  it("given no consent reader is wired > then refresh proceeds without the header", async () => {
    // The heal is a bonus. The production reader is fail-closed and never
    // throws (readPdpaConsentHeaders), so the absent-reader case is the
    // realistic degraded path; the refresh code additionally guards a throwing
    // reader with its own catch.
    const { fetchImpl, headers } = refreshCapturingFetch();
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sessionStore: makeStore("stale-access", "old-refresh"),
    });

    const result = await client.get<{ ok: boolean }>("/offer");

    expect(result.ok).toBe(true);
    expect(headers()).toBeDefined();
    expect(headers()?.["X-PDPA-Consent-ID"]).toBeUndefined();
  });

  /*
   * The refresh path always had a try/catch, so a THROWING reader was handled —
   * but it had no time bound, and a hung SecureStore is the realistic failure,
   * not a throwing one. An unbounded read here stalls the token rotation that
   * every 401'd request is queued behind, so one stuck consent read froze the
   * session instead of merely skipping the heal.
   */
  it("given a consent reader that never settles > then refresh still rotates the token", async () => {
    const { fetchImpl, headers } = refreshCapturingFetch();
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getConsentId: () => new Promise(() => undefined),
      sessionStore: makeStore("stale-access", "old-refresh"),
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      client.get<{ ok: boolean }>("/offer"),
      new Promise<"DEADLINE">((resolve) => {
        timer = setTimeout(resolve, 3_000, "DEADLINE");
      }),
    ]);
    if (timer) clearTimeout(timer);

    expect(outcome).not.toBe("DEADLINE");
    expect(outcome).toMatchObject({ ok: true });
    expect(headers()?.["X-PDPA-Consent-ID"]).toBeUndefined();
  });
});

/*
 * The consent read on the REQUEST path had none of the rails the shared helper
 * applies (#1496 follow-up).
 *
 * `readPdpaConsentHeaders` deliberately bounds the read to 500ms, validates the
 * id against a header-safe charset and a 200-character cap, and catches — its
 * documented promise is that corrupted or unavailable consent storage can never
 * break authentication. The client hand-rolled its own read instead and got none
 * of that: no timeout, no validation, and (on the request path) no catch. So a
 * hung SecureStore hung every authenticated request, and a rejecting reader
 * rejected it — the exact opposite of the fail-open guarantee.
 *
 * Each case races the request against a deadline rather than relying on the
 * suite timeout, so a regression fails fast and says why.
 */
describe("consent read cannot break a request (#1496)", () => {
  const DEADLINE_MS = 3_000;

  function okFetch() {
    const calls: Array<Record<string, string>> = [];
    const fetchImpl = vi.fn(
      async (_url: RequestInfo | URL, init?: RequestInit) => {
        calls.push((init?.headers ?? {}) as Record<string, string>);
        return Response.json({ ok: true }, { status: 200 });
      },
    );
    return { calls, fetchImpl: fetchImpl as unknown as typeof fetch };
  }

  async function withDeadline<T>(work: Promise<T>): Promise<T | "DEADLINE"> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<"DEADLINE">((resolve) => {
          timer = setTimeout(resolve, DEADLINE_MS, "DEADLINE");
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  it("given a consent reader that never settles > then the request still completes without the header", async () => {
    const { calls, fetchImpl } = okFetch();
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl,
      getConsentId: () => new Promise(() => undefined),
      sessionStore: makeStore(),
    });

    const outcome = await withDeadline(client.get<{ ok: boolean }>("/offer"));

    expect(outcome).not.toBe("DEADLINE");
    expect(calls[0]?.["X-PDPA-Consent-ID"]).toBeUndefined();
    expect(calls[0]?.Authorization).toBe("Bearer backend-jwt");
  });

  it("given a consent reader that rejects > then the request still completes without the header", async () => {
    const { calls, fetchImpl } = okFetch();
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl,
      getConsentId: async () => {
        throw new Error("secure store unavailable");
      },
      sessionStore: makeStore(),
    });

    const outcome = await withDeadline(client.get<{ ok: boolean }>("/offer"));

    expect(outcome).toMatchObject({ ok: true });
    expect(calls[0]?.["X-PDPA-Consent-ID"]).toBeUndefined();
  });

  // Header injection: the API validates the same charset before Mongo, so a
  // stored id carrying CRLF must be dropped rather than spliced into the request.
  it("given a corrupted consent id > then it is dropped instead of sent", async () => {
    const { calls, fetchImpl } = okFetch();
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl,
      getConsentId: async () => "c_bad\r\nX-Injected: yes",
      sessionStore: makeStore(),
    });

    await client.get("/offer");

    expect(calls[0]?.["X-PDPA-Consent-ID"]).toBeUndefined();
  });

  it("given an over-long consent id > then it is dropped instead of sent", async () => {
    const { calls, fetchImpl } = okFetch();
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl,
      getConsentId: async () => `c${"a".repeat(200)}`,
      sessionStore: makeStore(),
    });

    await client.get("/offer");

    expect(calls[0]?.["X-PDPA-Consent-ID"]).toBeUndefined();
  });

  it("given a healthy reader > then the header is still sent", async () => {
    // The guard against over-correcting: dropping every id would also make the
    // four cases above pass.
    const { calls, fetchImpl } = okFetch();
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl,
      getConsentId: async () => "c_install_ok",
      sessionStore: makeStore(),
    });

    await client.get("/offer");

    expect(calls[0]?.["X-PDPA-Consent-ID"]).toBe("c_install_ok");
  });

  // The identity-bound path reads consent BEFORE the authoritative session read
  // (client.ts:306-312) precisely so an A snapshot cannot be sent after B signs
  // in. That ordering is what makes an unbounded read here block the request.
  it("given an identity-bound request and a hanging reader > then it still completes", async () => {
    const { calls, fetchImpl } = okFetch();
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl,
      getConsentId: () => new Promise(() => undefined),
      sessionStore: makeStore(),
    });

    const outcome = await withDeadline(
      client.get<{ ok: boolean }>("/offer", {
        expectedSessionIdentity: { accessToken: "backend-jwt", accountId: null },
      }),
    );

    expect(outcome).not.toBe("DEADLINE");
    expect(calls[0]?.["X-PDPA-Consent-ID"]).toBeUndefined();
  });
});
