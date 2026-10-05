import { describe, expect, it, vi } from "vitest";

import { createMobileApiClient } from "@mobile/api/client";
import type { MobileSessionStore } from "@mobile/auth/session";
import { isExpectedClientException } from "@mobile/observability/exceptionIdentity";

/**
 * #3041 — a refresh refused for maintenance is not a verdict on the session.
 *
 * Access tokens live a day, so members' tokens expire inside any maintenance
 * window. The expired request 401s, the client rotates through
 * `POST /auth/refresh`, and before this a refused refresh returned null and let
 * the pending 401 clear the session: every such member was signed out by a
 * window that ends in minutes. The server exempts the refresh route (#3040);
 * this is the app's second line of defence.
 */

const BASE_URL = "https://api-staging.gogocash.co";

function createSessionStore(): MobileSessionStore {
  let session: Record<string, string> | null = {
    access_token: "expired-access",
    refresh_token: "refresh-1",
  };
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
    setSession: vi.fn(),
    updateSessionIfAccessTokenMatches: vi.fn(async (expected, updates) => {
      if (session?.access_token !== expected) return false;
      session = { ...session, ...updates } as Record<string, string>;
      return true;
    }),
  };
}

const MAINTENANCE_REFRESH = () =>
  Response.json(
    {
      code: "MAINTENANCE",
      message: "Service is under maintenance.",
      retry_after_seconds: 120,
      statusCode: 503,
    },
    { status: 503 },
  );

function fetchAnswering(refresh: () => Response) {
  return vi.fn(async (url: RequestInfo | URL) =>
    String(url).endsWith("/auth/refresh")
      ? refresh()
      : Response.json({ message: "expired" }, { status: 401 }),
  );
}

describe("createMobileApiClient refresh during maintenance (#3041)", () => {
  it("keeps the session and surfaces the maintenance error on a JSON request", async () => {
    const invalidateSession = vi.fn(async () => {});
    const sessionStore = createSessionStore();
    const fetchImpl = fetchAnswering(MAINTENANCE_REFRESH);
    const client = createMobileApiClient({
      baseUrl: BASE_URL,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      invalidateSession,
      sessionStore,
    });

    await expect(client.get("/profile")).rejects.toMatchObject({
      code: "MAINTENANCE",
      retryAfterSeconds: 120,
      status: 503,
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      `${BASE_URL}/auth/refresh`,
      expect.objectContaining({ method: "POST" }),
    );
    expect(invalidateSession).not.toHaveBeenCalled();
    expect(
      sessionStore.clearSessionIfAccessTokenMatches,
    ).not.toHaveBeenCalled();
    await expect(sessionStore.getSession()).resolves.toMatchObject({
      access_token: "expired-access",
      refresh_token: "refresh-1",
    });
  });

  it("keeps the session for every request that shared the refused refresh", async () => {
    const invalidateSession = vi.fn(async () => {});
    const fetchImpl = fetchAnswering(MAINTENANCE_REFRESH);
    const client = createMobileApiClient({
      baseUrl: BASE_URL,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      invalidateSession,
      sessionStore: createSessionStore(),
    });

    const results = await Promise.allSettled([
      client.get("/profile"),
      client.get("/withdraw/check"),
    ]);

    for (const result of results) {
      expect(result).toMatchObject({
        reason: { code: "MAINTENANCE", status: 503 },
        status: "rejected",
      });
    }
    expect(invalidateSession).not.toHaveBeenCalled();
  });

  // Before #3041 this path threw a 401, which poll sites treat as expected.
  // The maintenance refusal it throws now must stay off Error Tracking too, or
  // the legal gate's 60 s poll reports every member whose token expired in
  // the window.
  it("throws a refusal that poll and loader sites keep off Error Tracking", async () => {
    const client = createMobileApiClient({
      baseUrl: BASE_URL,
      fetchImpl: fetchAnswering(MAINTENANCE_REFRESH) as unknown as typeof fetch,
      invalidateSession: vi.fn(async () => {}),
      sessionStore: createSessionStore(),
    });

    const error = await client
      .get("/legal-documents/terms/acceptance-status")
      .catch((rejection: unknown) => rejection);

    expect(error).toMatchObject({ code: "MAINTENANCE", status: 503 });
    expect(isExpectedClientException(error)).toBe(true);
  });

  it("keeps the session on a multipart request", async () => {
    const invalidateSession = vi.fn(async () => {});
    const client = createMobileApiClient({
      baseUrl: BASE_URL,
      fetchImpl: fetchAnswering(MAINTENANCE_REFRESH) as unknown as typeof fetch,
      invalidateSession,
      sessionStore: createSessionStore(),
    });

    await expect(
      client.postFormData("/offer/saveMissingOrder", new FormData()),
    ).rejects.toMatchObject({ code: "MAINTENANCE", status: 503 });
    expect(invalidateSession).not.toHaveBeenCalled();
  });

  // The guard against widening this: a refresh the API refuses as
  // unauthorized is the real "this session is over", and must still end it.
  it("still invalidates the session when the refresh itself is refused as unauthorized", async () => {
    const invalidateSession = vi.fn(async () => {});
    const client = createMobileApiClient({
      baseUrl: BASE_URL,
      fetchImpl: fetchAnswering(() =>
        Response.json({ message: "invalid refresh" }, { status: 401 }),
      ) as unknown as typeof fetch,
      invalidateSession,
      sessionStore: createSessionStore(),
    });

    await expect(client.get("/profile")).rejects.toMatchObject({
      status: 401,
    });
    expect(invalidateSession).toHaveBeenCalledWith("expired-access");
  });

  // The contract counts any 5xx carrying the code, so the client stays correct
  // whichever status the edge rule in front of the API ends up emitting.
  it("keeps the session when the refusal arrives as another 5xx", async () => {
    const invalidateSession = vi.fn(async () => {});
    const client = createMobileApiClient({
      baseUrl: BASE_URL,
      fetchImpl: fetchAnswering(() =>
        Response.json(
          { code: "MAINTENANCE", retry_after_seconds: 60 },
          { status: 504 },
        ),
      ) as unknown as typeof fetch,
      invalidateSession,
      sessionStore: createSessionStore(),
    });

    await expect(client.get("/profile")).rejects.toMatchObject({
      code: "MAINTENANCE",
      retryAfterSeconds: 60,
      status: 504,
    });
    expect(invalidateSession).not.toHaveBeenCalled();
  });

  // The code alone is not the contract. A refresh refused as unauthorized
  // still ends the session, whatever code rides along with it.
  it("still invalidates the session when an unauthorized refresh carries the code", async () => {
    const invalidateSession = vi.fn(async () => {});
    const client = createMobileApiClient({
      baseUrl: BASE_URL,
      fetchImpl: fetchAnswering(() =>
        Response.json(
          { code: "MAINTENANCE", message: "invalid refresh" },
          { status: 401 },
        ),
      ) as unknown as typeof fetch,
      invalidateSession,
      sessionStore: createSessionStore(),
    });

    await expect(client.get("/profile")).rejects.toMatchObject({
      status: 401,
    });
    expect(invalidateSession).toHaveBeenCalledWith("expired-access");
  });

  // The window ends in minutes. The refusal must not be remembered, or the
  // member stays stuck on "try again" after the API is back.
  it("refreshes again on the next request once the window is over", async () => {
    let refreshCalls = 0;
    const fetchImpl = vi.fn(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        if (String(url).endsWith("/auth/refresh")) {
          refreshCalls += 1;
          return refreshCalls === 1
            ? MAINTENANCE_REFRESH()
            : Response.json(
                { refresh_token: "refresh-2", token: "fresh-access" },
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
    const invalidateSession = vi.fn(async () => {});
    const client = createMobileApiClient({
      baseUrl: BASE_URL,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      invalidateSession,
      sessionStore: createSessionStore(),
    });

    await expect(client.get("/profile")).rejects.toMatchObject({
      code: "MAINTENANCE",
    });
    await expect(client.get("/profile")).resolves.toEqual({ ok: true });
    expect(refreshCalls).toBe(2);
    expect(invalidateSession).not.toHaveBeenCalled();
  });
});
