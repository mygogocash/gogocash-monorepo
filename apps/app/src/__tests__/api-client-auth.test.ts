import { afterEach, describe, expect, it, vi } from "vitest";
import { createMobileApiClient } from "../api/client";
import type { MobileSessionStore } from "../auth/session";

function makeStore(
  token = "backend-jwt",
  refreshToken?: string,
): MobileSessionStore {
  const session: Record<string, string> = { access_token: token };
  if (refreshToken) {
    session.refresh_token = refreshToken;
  }
  return {
    clearSession: vi.fn(async () => {}),
    getSession: vi.fn(async () => ({ ...session })),
    setSession: vi.fn(async (next) => {
      Object.assign(session, next);
    }),
  };
}

describe("createMobileApiClient auth token selection", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("given a fresh Firebase ID token > then prefers it over the stored backend JWT", async () => {
    const fetchImpl = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit): Promise<Response> =>
        ({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true }),
        }) as Response,
    );
    const getPreferredAuthToken = vi.fn(async () => "firebase-id-token");

    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getPreferredAuthToken,
      sessionStore: makeStore(),
    });

    await client.get("/offer");

    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer firebase-id-token",
    );
  });

  it("given no Firebase token > then falls back to the session access_token", async () => {
    const fetchImpl = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit): Promise<Response> =>
        ({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true }),
        }) as Response,
    );

    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getPreferredAuthToken: async () => null,
      sessionStore: makeStore("stored-jwt"),
    });

    await client.get("/offer");

    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer stored-jwt",
    );
  });

  it("given Firebase token returns 401 > then retries once with the backend JWT", async () => {
    const fetchImpl = vi.fn(
      async (
        _url: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> => {
        const auth = (init?.headers as Record<string, string> | undefined)
          ?.Authorization;

        if (auth === "Bearer firebase-id-token") {
          return {
            ok: false,
            status: 401,
            text: async () =>
              JSON.stringify({ message: "Invalid Firebase token" }),
          } as Response;
        }

        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true }),
        } as Response;
      },
    );
    const sessionStore = makeStore("backend-jwt");

    const client = createMobileApiClient({
      baseUrl: "https://api.dev.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getPreferredAuthToken: async () => "firebase-id-token",
      sessionStore,
    });

    await expect(client.post("/withdraw/check")).resolves.toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sessionStore.clearSession).not.toHaveBeenCalled();
  });

  it("given Firebase token returns 401 on a multipart upload > then retries once with the backend JWT", async () => {
    const fetchImpl = vi.fn(
      async (
        _url: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> => {
        const auth = (init?.headers as Record<string, string> | undefined)
          ?.Authorization;

        if (auth === "Bearer firebase-id-token") {
          return {
            ok: false,
            status: 401,
            text: async () =>
              JSON.stringify({ message: "Invalid Firebase token" }),
          } as Response;
        }

        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true }),
        } as Response;
      },
    );
    const sessionStore = makeStore("backend-jwt");

    const client = createMobileApiClient({
      baseUrl: "https://api.dev.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getPreferredAuthToken: async () => "firebase-id-token",
      sessionStore,
    });

    const formData = { append: () => {} } as unknown as FormData;
    await expect(
      client.postFormData("/user/profile/avatar", formData),
    ).resolves.toEqual({
      ok: true,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const retryInit = fetchImpl.mock.calls[1]?.[1] as RequestInit;
    expect((retryInit.headers as Record<string, string>).Authorization).toBe(
      "Bearer backend-jwt",
    );
    expect(sessionStore.clearSession).not.toHaveBeenCalled();
  });

  it("given a multipart 401 on the backend JWT itself > then the session is cleared once", async () => {
    const fetchImpl = vi.fn(
      async (): Promise<Response> =>
        ({
          ok: false,
          status: 401,
          text: async () => JSON.stringify({ message: "expired" }),
        }) as Response,
    );
    const sessionStore = makeStore("backend-jwt");

    const client = createMobileApiClient({
      baseUrl: "https://api.dev.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getPreferredAuthToken: async () => null,
      sessionStore,
    });

    const formData = { append: () => {} } as unknown as FormData;
    await expect(
      client.postFormData("/user/profile/avatar", formData),
    ).rejects.toMatchObject({ status: 401 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sessionStore.clearSession).toHaveBeenCalledTimes(1);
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
      baseUrl: "https://api.dev.gogocash.co",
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

  it("given an aborted JSON request after an auth retry > then cancels the fetch without clearing the session", async () => {
    const controller = new AbortController();
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ message: "preferred token expired" }, { status: 401 }),
      )
      .mockImplementationOnce(
        (_url: string, init?: { signal?: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(
                new DOMException("The operation was aborted.", "AbortError"),
              );
            });
          }),
      );
    const sessionStore = makeStore("backend-jwt");
    const client = createMobileApiClient({
      baseUrl: "https://api.dev.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getPreferredAuthToken: async () => "preferred-token",
      sessionStore,
    });

    const pending = client.post(
      "/involve/create-affiliate",
      { offer_id: 1 },
      undefined,
      { signal: controller.signal },
    );
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(sessionStore.clearSession).not.toHaveBeenCalled();
    for (const call of fetchImpl.mock.calls) {
      expect((call[1] as RequestInit).signal).toBe(controller.signal);
    }
  });

  it("given an expired backend JWT and a refresh_token > then rotates once and retries the request", async () => {
    const fetchImpl = vi.fn(
      async (
        url: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> => {
        const href = String(url);
        if (href.endsWith("/auth/refresh")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            refresh_token?: string;
          };
          expect(body.refresh_token).toBe("refresh-token");
          expect(
            (init?.headers as Record<string, string> | undefined)?.Authorization,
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
      baseUrl: "https://api.dev.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getPreferredAuthToken: async () => null,
      sessionStore,
    });

    await expect(client.post("/involve/xtra-click", { id: 1 })).resolves.toEqual(
      { ok: true },
    );
    expect(sessionStore.setSession).toHaveBeenCalledWith(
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
      baseUrl: "https://api.dev.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getPreferredAuthToken: async () => null,
      sessionStore,
    });

    await expect(client.get("/point/check")).rejects.toMatchObject({
      status: 401,
    });
    expect(sessionStore.clearSession).toHaveBeenCalledTimes(1);
  });
});
