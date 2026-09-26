import { describe, expect, it, vi } from "vitest";

import { ApiError, createMobileApiClient } from "@mobile/api/client";
import type { MobileSessionStore } from "@mobile/auth/session";

function createSessionStore(token: string | null): MobileSessionStore {
  return {
    clearSessionIfAccessTokenMatches: vi.fn(async (expected) => {
      if (token !== expected) return false;
      token = null;
      return true;
    }),
    getSession: vi.fn(async () =>
      token
        ? {
            access_token: token,
            email: "tester@gogocash.co",
            username: "tester",
          }
        : null,
    ),
    setSession: vi.fn(),
    clearSession: vi.fn(async () => {
      token = null;
    }),
    updateSessionIfAccessTokenMatches: vi.fn(async (expected, updates) => {
      if (token !== expected) return false;
      token =
        typeof updates.access_token === "string" ? updates.access_token : token;
      return true;
    }),
  };
}

describe("GoGoCash mobile API client", () => {
  it("mobile api client > given session token > then sends bearer token to staging api", async () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true }));
    const sessionStore = createSessionStore("mobile-token");
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchMock,
      sessionStore,
    });

    await expect(client.get("/offers")).resolves.toEqual({ ok: true });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api-staging.gogocash.co/offers",
      {
        headers: {
          Accept: "application/json",
          Authorization: "Bearer mobile-token",
          "Content-Type": "application/json",
        },
        method: "GET",
      },
    );
  });

  it("mobile api client > given expired session > then clears secure session and reports unauthorized", async () => {
    const invalidateSession = vi.fn(async () => {});
    const sessionStore = createSessionStore("expired-token");
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: vi.fn(async () =>
        Response.json({ message: "expired" }, { status: 401 }),
      ),
      invalidateSession,
      sessionStore,
    });

    await expect(client.get("/profile")).rejects.toMatchObject({
      status: 401,
      message: "expired",
    });

    expect(sessionStore.clearSession).not.toHaveBeenCalled();
    expect(invalidateSession).toHaveBeenCalledOnce();
    expect(invalidateSession).toHaveBeenCalledWith("expired-token");
  });

  it("mobile api client > given 401 on a request that sent no bearer > then the session is NOT cleared", async () => {
    const invalidateSession = vi.fn(async () => {});
    const sessionStore = createSessionStore(null);
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: vi.fn(async () =>
        Response.json({ message: "unauthorized" }, { status: 401 }),
      ),
      invalidateSession,
      sessionStore,
    });

    await expect(client.get("/offer")).rejects.toMatchObject({ status: 401 });

    // A public/unauthenticated request 401-ing must never force-logout a user
    // whose stored session was never even presented.
    expect(sessionStore.clearSession).not.toHaveBeenCalled();
    expect(invalidateSession).not.toHaveBeenCalled();
  });

  it("mobile api client > given full teardown fails after an authenticated 401 > then returns a typed fail-closed error", async () => {
    const sessionStore = createSessionStore("expired-token");
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: vi.fn(async () =>
        Response.json({ message: "expired" }, { status: 401 }),
      ),
      invalidateSession: vi.fn(async () => {
        throw new Error("secure teardown failed");
      }),
      sessionStore,
    });

    await expect(client.get("/profile")).rejects.toMatchObject({
      code: "SESSION_TEARDOWN_FAILED",
      message: "Could not clear the expired session.",
      status: 401,
    });
  });

  it("mobile api client > given post body > then serializes json and preserves custom headers", async () => {
    const fetchMock = vi.fn(async () => Response.json({ created: true }));
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co/",
      fetchImpl: fetchMock,
      sessionStore: createSessionStore(null),
    });

    await expect(
      client.post(
        "/auth/log-in",
        { provider: "firebase" },
        { "X-PostHog-Distinct-Id": "abc" },
      ),
    ).resolves.toEqual({ created: true });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api-staging.gogocash.co/auth/log-in",
      {
        body: JSON.stringify({ provider: "firebase" }),
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "X-PostHog-Distinct-Id": "abc",
        },
        method: "POST",
      },
    );
  });

  it("mobile api client > given a durable consent id > then sends it with API requests", async () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true }));
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchMock,
      getConsentId: async () => "consent-install-123",
      sessionStore: createSessionStore("mobile-token"),
    });

    await client.get("/withdraw/check");

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api-staging.gogocash.co/withdraw/check",
      expect.objectContaining({
        headers: expect.objectContaining({
          "X-PDPA-Consent-ID": "consent-install-123",
        }),
      }),
    );
  });

  it("mobile api client > given a PUT > then sends the JSON body with the bearer token", async () => {
    // PUT /user/profile is the API's self-service profile update verb (the age gate persists the
    // verified birthdate through it), so the client has to be able to speak PUT at all.
    const fetchMock = vi.fn(async () => Response.json({ ok: true }));
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchMock,
      sessionStore: createSessionStore("mobile-token"),
    });

    await expect(
      client.put("/user/profile", { birthdate: "1990-01-01" }),
    ).resolves.toEqual({
      ok: true,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api-staging.gogocash.co/user/profile",
      {
        body: JSON.stringify({ birthdate: "1990-01-01" }),
        headers: {
          Accept: "application/json",
          Authorization: "Bearer mobile-token",
          "Content-Type": "application/json",
        },
        method: "PUT",
      },
    );
  });

  it("mobile api client > given fetch rejects > then the NETWORK_ERROR keeps the original cause", async () => {
    const transportFailure = new TypeError("Load failed");
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: vi.fn(async () => {
        throw transportFailure;
      }),
      sessionStore: createSessionStore(null),
    });

    // Without the cause these reports are undiagnosable: "ApiError: Network
    // request failed" reaches error tracking with nothing saying whether the
    // device was offline, DNS failed, or the request was malformed (GH #1374).
    await expect(client.get("/offers")).rejects.toMatchObject({
      code: "NETWORK_ERROR",
      status: 0,
      cause: transportFailure,
    });
  });

  it("mobile api client > given a form-data upload whose fetch rejects > then the NETWORK_ERROR keeps the original cause", async () => {
    const transportFailure = new TypeError("Load failed");
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: vi.fn(async () => {
        throw transportFailure;
      }),
      sessionStore: createSessionStore(null),
    });

    await expect(
      client.postFormData("/receipts", new FormData()),
    ).rejects.toMatchObject({
      code: "NETWORK_ERROR",
      status: 0,
      cause: transportFailure,
    });
  });

  it("mobile api client > given server failure > then throws typed ApiError", async () => {
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: vi.fn(async () =>
        Response.json({ message: "bad gateway" }, { status: 502 }),
      ),
      sessionStore: createSessionStore(null),
    });

    await expect(client.get("/wallet")).rejects.toBeInstanceOf(ApiError);
  });

  it("mobile api client > given a safe server error code > then preserves it on ApiError", async () => {
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: vi.fn(async () =>
        Response.json(
          {
            code: "WITHDRAW_METHOD_DUPLICATE",
            message: "Account number already exists",
          },
          { status: 409 },
        ),
      ),
      sessionStore: createSessionStore("mobile-token"),
    });

    await expect(client.post("/withdraw/method")).rejects.toMatchObject({
      code: "WITHDRAW_METHOD_DUPLICATE",
      message: "Account number already exists",
      status: 409,
    });
  });

  it("mobile api client > given a Play Integrity refusal > then exposes the remediation dialog name on ApiError", async () => {
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: vi.fn(async () =>
        Response.json(
          {
            code: "PLAY_INTEGRITY_FAILED",
            message:
              "We couldn't verify this device. Update Google Play and try again.",
            remediation: "GET_INTEGRITY",
            statusCode: 403,
          },
          { status: 403 },
        ),
      ),
      sessionStore: createSessionStore("mobile-token"),
    });

    await expect(
      client.post("/withdraw/bank-transfer"),
    ).rejects.toMatchObject({
      code: "PLAY_INTEGRITY_FAILED",
      remediation: "GET_INTEGRITY",
      status: 403,
    });
  });

  it("mobile api client > given an unsafe or missing remediation > then leaves it undefined", async () => {
    const respond = (remediation: unknown) =>
      createMobileApiClient({
        baseUrl: "https://api-staging.gogocash.co",
        fetchImpl: vi.fn(async () =>
          Response.json(
            { code: "PLAY_INTEGRITY_FAILED", message: "refused", remediation },
            { status: 403 },
          ),
        ),
        sessionStore: createSessionStore("mobile-token"),
      }).post("/withdraw/methods");

    for (const remediation of [
      undefined,
      42,
      "<img src=x>",
      "get_integrity",
      "X".repeat(65),
    ]) {
      const error = await respond(remediation).catch((caught) => caught);
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).remediation).toBeUndefined();
    }
  });

  it("ApiError > given the legacy positional constructor > then remediation stays optional", () => {
    const error = new ApiError("Network request failed", 0, "NETWORK_ERROR");

    expect(error.remediation).toBeUndefined();
    expect(
      new ApiError("refused", 403, "PLAY_INTEGRITY_FAILED", undefined, undefined, {
        remediation: "GET_LICENSED",
      }).remediation,
    ).toBe("GET_LICENSED");
  });

  it("mobile api client > given an unsafe server error code > then does not expose it", async () => {
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: vi.fn(async () =>
        Response.json(
          {
            code: "<script>alert('unsafe')</script>",
            message: "Request rejected",
          },
          { status: 400 },
        ),
      ),
      sessionStore: createSessionStore("mobile-token"),
    });

    await expect(client.post("/withdraw/method")).rejects.toMatchObject({
      code: undefined,
      message: "Request rejected",
      status: 400,
    });
  });
});
