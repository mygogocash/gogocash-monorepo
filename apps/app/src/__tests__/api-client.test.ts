import { describe, expect, it, vi } from "vitest";

import { ApiError, createMobileApiClient } from "@mobile/api/client";
import type { MobileSessionStore } from "@mobile/auth/session";
import { createWithdrawApi } from "@mobile/withdraw/api";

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

  // #2760 — a GET against an API that accepts the connection but never answers
  // used to hang forever, leaving the screen on its loading state with no retry.
  it("mobile api client > given a GET that never answers > then it fails as a NETWORK_ERROR after the request timeout", async () => {
    const fetchImpl = vi.fn(() => new Promise<Response>(() => {}));
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      requestTimeoutMs: 20,
      sessionStore: createSessionStore(null),
    });

    const error = await client.get("/user/profile").catch((caught) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: "NETWORK_ERROR", status: 0 });
    expect((error as ApiError).cause).toMatchObject({ name: "TimeoutError" });
    // The caller's init is untouched: no signal is injected into the request.
    expect((fetchImpl.mock.calls[0] as unknown[])[1]).not.toHaveProperty(
      "signal",
    );
  });

  it("mobile api client > given a GET whose body never finishes > then it also times out", async () => {
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: vi.fn(async () => ({
        ok: true,
        status: 200,
        text: () => new Promise<string>(() => {}),
      })) as unknown as typeof fetch,
      requestTimeoutMs: 20,
      sessionStore: createSessionStore(null),
    });

    await expect(client.get("/user/profile")).rejects.toMatchObject({
      code: "NETWORK_ERROR",
      status: 0,
    });
  });

  it("mobile api client > given a slow POST > then it is never cut off by the read timeout", async () => {
    // A client-side timeout cannot tell whether a mutation landed, so writes
    // keep waiting for the server instead of inviting a duplicate submit.
    const client = createMobileApiClient({
      baseUrl: "https://api-staging.gogocash.co",
      fetchImpl: vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            setTimeout(() => resolve(Response.json({ ok: true })), 60);
          }),
      ) as unknown as typeof fetch,
      requestTimeoutMs: 20,
      sessionStore: createSessionStore(null),
    });

    await expect(client.post("/withdraw", { amount: 1 })).resolves.toEqual({
      ok: true,
    });
  });

  it("mobile api client > given slow money writes > then none is cut off or sent twice by the read timeout", async () => {
    // #2760 — withdraw and payout-method create/update are not idempotent on the
    // client's side of a timeout: a cut-off request may still have landed, and a
    // re-send would double it. They must wait for the server, once each.
    const fetchImpl = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          setTimeout(() => resolve(Response.json({ ok: true })), 60);
        }),
    );
    const api = createWithdrawApi(
      createMobileApiClient({
        baseUrl: "https://api-staging.gogocash.co",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        requestTimeoutMs: 20,
        sessionStore: createSessionStore("mobile-token"),
      }),
    );

    await expect(
      api.createMethod({
        account_name: "Member",
        account_no: "1234567890",
        bank_code: "014",
        bank_name: "SCB",
        is_default: true,
      }),
    ).resolves.toEqual({ ok: true });
    await expect(
      api.updateMethod("method-1", { account_name: "Member" }),
    ).resolves.toEqual({ ok: true });
    await expect(
      api.submitBankTransfer(
        {
          accountName: "Member",
          accountNumber: "1234567890",
          amountNet: 100,
          bankName: "SCB",
        },
        "idempotency-bank",
      ),
    ).resolves.toEqual({ ok: true });
    await expect(
      api.requestManual(
        { address: `0x${"a".repeat(40)}`, amount: 10, currency: "USDT" },
        "idempotency-manual",
      ),
    ).resolves.toEqual({ ok: true });

    const calls = fetchImpl.mock.calls as unknown as [string, RequestInit][];
    expect(calls.map(([url, init]) => `${init.method} ${url}`)).toEqual([
      "POST https://api-staging.gogocash.co/withdraw/methods",
      "PATCH https://api-staging.gogocash.co/withdraw/methods/method-1",
      "POST https://api-staging.gogocash.co/withdraw/bank-transfer",
      "POST https://api-staging.gogocash.co/withdraw/request-manual",
    ]);
    for (const [, init] of calls) {
      expect(init).not.toHaveProperty("signal");
    }

    // The same slow answer on a read does time out, so the bound above is real.
    await expect(api.listMethods()).rejects.toMatchObject({
      code: "NETWORK_ERROR",
    });
  });

  it("mobile api client > given a GET that answers inside the timeout > then no timer is left behind", async () => {
    vi.useFakeTimers();
    try {
      const client = createMobileApiClient({
        baseUrl: "https://api-staging.gogocash.co",
        fetchImpl: vi.fn(async () => Response.json({ ok: true })),
        requestTimeoutMs: 20,
        sessionStore: createSessionStore(null),
      });

      await expect(client.get("/offers")).resolves.toEqual({ ok: true });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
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
