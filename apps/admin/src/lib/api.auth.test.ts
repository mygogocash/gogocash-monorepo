// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const axiosMock = vi.hoisted(() => ({
  request: vi.fn(),
  isAxiosError: vi.fn(),
}));

const sessionMock = vi.hoisted(() => ({
  getSession: vi.fn(),
}));

vi.mock("axios", () => ({
  default: Object.assign(axiosMock.request, {
    isAxiosError: axiosMock.isAxiosError,
  }),
}));

vi.mock("next-auth/react", () => ({
  getSession: sessionMock.getSession,
}));

describe("apiClient auth headers", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.NEXT_PUBLIC_API_URL = "http://localhost:8080";
    axiosMock.request.mockResolvedValue({ data: { data: [], total: 0 } });
    axiosMock.isAxiosError.mockReturnValue(false);
    sessionMock.getSession.mockResolvedValue({
      user: { email: "admin@gogocash.co" },
    });
  });

  afterEach(() => {
    delete process.env.API_URL;
    delete process.env.NEXT_PUBLIC_API_URL;
    delete process.env.NEXT_PUBLIC_FIREBASE_STATIC;
    vi.clearAllMocks();
  });

  it("given browser real-API mode > then getOffers hits BFF without client Bearer", async () => {
    const { apiClient } = await import("./api");

    await apiClient.getOffers({ limit: 300, page: 1 });

    expect(sessionMock.getSession).not.toHaveBeenCalled();
    expect(axiosMock.request).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "GET",
        url: "/api/backend/offer/admin?limit=300&page=1",
      }),
    );
    const call = axiosMock.request.mock.calls[0]?.[0] as {
      headers?: Record<string, string>;
    };
    const headers = call?.headers ?? {};
    const authKey = Object.keys(headers).find(
      (key) => key.toLowerCase() === "authorization",
    );
    expect(authKey).toBeUndefined();
  });

  it("revokes the BFF bearer through the same-origin proxy", async () => {
    const { apiClient } = await import("./api");
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, status: 200 });

    await apiClient.logoutBffAdminSession(fetchImpl as unknown as typeof fetch);

    expect(fetchImpl).toHaveBeenCalledWith(
      "/api/backend/admin/session/bff/logout",
      expect.objectContaining({
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
      }),
    );
  });

  it("treats a 401 during BFF logout as proof the bearer is already unusable", async () => {
    const { apiClient } = await import("./api");
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: 401 });

    await expect(
      apiClient.logoutBffAdminSession(fetchImpl as unknown as typeof fetch),
    ).resolves.toBeUndefined();
  });

  it("keeps the browser session retryable when BFF revocation is uncertain", async () => {
    const { apiClient } = await import("./api");
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: 503 });

    await expect(
      apiClient.logoutBffAdminSession(fetchImpl as unknown as typeof fetch),
    ).rejects.toMatchObject({ status: 503 });
  });

  it("given a whitespace-only public API URL > then static hosting stays in mock mode", async () => {
    process.env.NEXT_PUBLIC_API_URL = "   ";
    process.env.NEXT_PUBLIC_FIREBASE_STATIC = "1";
    const { apiClient } = await import("./api");

    await apiClient.getOffers({ limit: 10, page: 1 });

    expect(axiosMock.request).not.toHaveBeenCalled();
  });

  it("given a 401 through the BFF > then it redirects to sign-in and throws the session-expired copy", async () => {
    // Session-expiry recovery (beta QA 2026-07-19): a dead NextAuth session
    // previously stranded users on dashboards full of error banners because
    // apiClient — unlike the shared axios client — never redirected on 401.
    const assign = vi
      .spyOn(window.location, "assign")
      .mockImplementation(() => {});
    // Pin the location so the expectation below can be a literal rather than
    // the same computation the implementation performs.
    window.history.pushState({}, "", "/brands?status=pending_review");
    const { apiClient } = await import("./api");
    axiosMock.isAxiosError.mockReturnValue(true);
    axiosMock.request.mockRejectedValue({
      response: { status: 401, data: {} },
    });

    await expect(apiClient.getOffers({ limit: 10, page: 1 })).rejects.toThrow(
      "Your session has expired. Please sign in again.",
    );
    // #2263 — the bounce carries where they were, so an ops-alert deep link
    // survives a session that expires while they are reading it.
    expect(assign).toHaveBeenCalledWith(
      "/signin?callbackUrl=%2Fbrands%3Fstatus%3Dpending_review",
    );
  });

  it("given a 401 while already on the sign-in page > then no redirect (reload-loop guard)", async () => {
    window.history.pushState({}, "", "/signin");
    const assign = vi
      .spyOn(window.location, "assign")
      .mockImplementation(() => {});
    const { apiClient } = await import("./api");
    axiosMock.isAxiosError.mockReturnValue(true);
    axiosMock.request.mockRejectedValue({
      response: { status: 401, data: {} },
    });

    await expect(apiClient.getOffers({ limit: 10, page: 1 })).rejects.toThrow(
      "Your session has expired. Please sign in again.",
    );
    expect(assign).not.toHaveBeenCalled();
    window.history.pushState({}, "", "/");
  });

  it("given a 403 > then NO sign-in redirect (real authorization denials stay on-page)", async () => {
    const assign = vi
      .spyOn(window.location, "assign")
      .mockImplementation(() => {});
    const { apiClient } = await import("./api");
    axiosMock.isAxiosError.mockReturnValue(true);
    axiosMock.request.mockRejectedValue({
      response: { status: 403, data: {} },
    });

    await expect(apiClient.getOffers({ limit: 10, page: 1 })).rejects.toThrow(
      /don't have permission/,
    );
    expect(assign).not.toHaveBeenCalled();
  });

  it("given an HTTP error with no backend message > then throws status-aware copy, never 'HTTP Error 403'", async () => {
    const { apiClient } = await import("./api");
    axiosMock.isAxiosError.mockReturnValue(true);
    axiosMock.request.mockRejectedValue({
      response: { status: 403, data: {} },
    });

    await expect(apiClient.getOffers({ limit: 10, page: 1 })).rejects.toThrow(
      "You don't have permission to do that. Ask an administrator if you need access.",
    );
    await expect(
      apiClient.getOffers({ limit: 10, page: 1 }),
    ).rejects.not.toThrow(/HTTP Error/);
  });

  it("given an HTTP error WITH a backend message > then the real message is preferred", async () => {
    const { apiClient } = await import("./api");
    axiosMock.isAxiosError.mockReturnValue(true);
    axiosMock.request.mockRejectedValue({
      response: {
        status: 403,
        data: { message: "You do not have the manage_offers permission" },
      },
    });

    await expect(apiClient.getOffers({ limit: 10, page: 1 })).rejects.toThrow(
      "You do not have the manage_offers permission",
    );
  });

  it("given no HTTP response reached us > then throws the friendly connection message", async () => {
    const { apiClient } = await import("./api");
    axiosMock.isAxiosError.mockReturnValue(false);
    axiosMock.request.mockRejectedValue(new Error("Network Error"));

    await expect(apiClient.getOffers({ limit: 10, page: 1 })).rejects.toThrow(
      "Couldn't reach the server. Check your connection and try again.",
    );
  });

  it("given server-side login > then authorize still hits Nest directly", async () => {
    const windowDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "window",
    );
    // @ts-expect-error delete window for server-side path
    delete globalThis.window;
    process.env.API_URL = "http://gogocash-api.railway.internal:8080";
    process.env.NEXT_PUBLIC_API_URL = "https://preview-api.example";

    try {
      const { apiClient } = await import("./api");
      axiosMock.request.mockResolvedValue({
        data: {
          _id: "a1",
          username: "admin",
          email: "admin@gogocash.co",
          token: "nest-jwt",
        },
      });

      await apiClient.login({
        email: "admin@gogocash.co",
        password: "secret",
      });

      expect(axiosMock.request).toHaveBeenCalledWith(
        expect.objectContaining({
          method: "POST",
          url: "http://gogocash-api.railway.internal:8080/admin/login",
        }),
      );
    } finally {
      if (windowDescriptor) {
        Object.defineProperty(globalThis, "window", windowDescriptor);
      }
    }
  });

  it("given forwarder headers > then server-side login sends them to Nest", async () => {
    const windowDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "window",
    );
    // @ts-expect-error delete window for the server-side authorize() path
    delete globalThis.window;
    process.env.API_URL = "http://gogocash-api.railway.internal:8080";

    try {
      const { apiClient } = await import("./api");
      axiosMock.request.mockResolvedValue({ data: { token: "nest-jwt" } });

      await apiClient.login(
        { email: "admin@gogocash.co", password: "secret" },
        {
          "x-admin-forwarder": "forwarder-secret",
          "x-admin-client-ip": "203.0.113.7",
        },
      );

      const sent = axiosMock.request.mock.calls.at(-1)?.[0] as {
        headers?: Record<string, string>;
        maxRedirects?: number;
      };
      expect(sent?.headers).toMatchObject({
        "Content-Type": "application/json",
        "x-admin-forwarder": "forwarder-secret",
        "x-admin-client-ip": "203.0.113.7",
      });
      // A redirect would carry the forwarder secret to whatever host it names;
      // the BFF already refuses redirects, and so does this call.
      expect(sent?.maxRedirects).toBe(0);
    } finally {
      if (windowDescriptor) {
        Object.defineProperty(globalThis, "window", windowDescriptor);
      }
    }
  });

  it.each([
    ["true", true],
    ["false", false],
  ])(
    'given "Keep me logged in" is %s > then the login body carries rememberMe',
    async (_label, rememberMe) => {
      const windowDescriptor = Object.getOwnPropertyDescriptor(
        globalThis,
        "window",
      );
      // @ts-expect-error delete window for the server-side authorize() path
      delete globalThis.window;
      process.env.API_URL = "http://gogocash-api.railway.internal:8080";

      try {
        const { apiClient } = await import("./api");
        axiosMock.request.mockResolvedValue({
          data: {
            _id: "a1",
            username: "admin",
            email: "admin@gogocash.co",
            token: "nest-jwt",
          },
        });

        await apiClient.login({
          email: "admin@gogocash.co",
          password: "secret",
          rememberMe,
        });

        // The flag decides a 30-day vs 7-day admin token server-side
        // (user-admin-service.login). JSON.stringify drops `undefined`, so a
        // regression upstream would silently vanish from the payload and every
        // admin would quietly drop to 7 days — assert the body, not just the URL.
        const sent = axiosMock.request.mock.calls.at(-1)?.[0] as {
          data?: Record<string, unknown>;
        };
        expect(sent?.data).toMatchObject({
          email: "admin@gogocash.co",
          rememberMe,
        });
      } finally {
        if (windowDescriptor) {
          Object.defineProperty(globalThis, "window", windowDescriptor);
        }
      }
    },
  );
});
