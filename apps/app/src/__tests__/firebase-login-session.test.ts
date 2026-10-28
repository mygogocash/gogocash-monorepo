import { describe, expect, it, vi } from "vitest";

import {
  exchangeFirebaseIdToken,
  FirebaseLoginExchangeError,
  getFirebaseLoginExchangeErrorKind,
  isPhoneLinkRequiredError,
  mapLoginResponseToMobileSession,
  signOutRefusedFirebaseSignIn,
} from "@mobile/auth/firebaseLogin";
import { mobileSessionFields } from "@mobile/config/mobileAppConfig";

const signOutFirebaseClient = vi.hoisted(() => vi.fn());
vi.mock("@mobile/auth/firebaseClient", () => ({
  signOutFirebaseClient: (...args: unknown[]) => signOutFirebaseClient(...args),
}));

// Maps the backend POST /auth/log-in envelope into the persisted mobile session.
// The session schema is pinned to mobileSessionFields (incl. refresh_token for
// native JWT rotation — #1104), so the mapper must only ever emit keys from that list.
const fullResponse = {
  message: "Login success",
  token: "backend-jwt-abc123",
  refresh_token: "backend-refresh-xyz",
  is_new_user: false,
  auth_flow: "login" as const,
  user: {
    _id: "665f1c2e9b3a7d0012345678",
    email: "user@example.com",
    username: "gogo_user",
    country: "TH",
    mobile: "+66812345678",
    wallet: "0xabc123",
    birthdate: "01-01-1990",
    gender: "female",
    id_telegram: "tg-991",
    avatar_url: "https://cdn.example.com/a.png",
    membership_tier: "starter",
  },
};

describe("firebase login > mapLoginResponseToMobileSession", () => {
  it("given a full login response > then maps the backend JWT and user fields into the session", () => {
    const session = mapLoginResponseToMobileSession(fullResponse);
    expect(session).toMatchObject({
      access_token: "backend-jwt-abc123",
      refresh_token: "backend-refresh-xyz",
      _id: "665f1c2e9b3a7d0012345678",
      email: "user@example.com",
      username: "gogo_user",
      region: "TH",
      mobile: "+66812345678",
      wallet: "0xabc123",
      birthdate: "01-01-1990",
      gender: "female",
      id_telegram: "tg-991",
      avatar_url: "https://cdn.example.com/a.png",
      membership_tier: "starter",
      provider: "firebase",
      is_new_user: false,
      auth_flow: "login",
    });
  });

  it("given a sparse response > then keeps only the fields the backend sent (plus provider)", () => {
    const session = mapLoginResponseToMobileSession({
      token: "jwt-only",
      user: { _id: "abc" },
    });
    expect(session.access_token).toBe("jwt-only");
    expect(session._id).toBe("abc");
    expect(session.provider).toBe("firebase");
    expect("email" in session).toBe(false);
    expect("region" in session).toBe(false);
  });

  it("given a response without a token > then throws (no session without the backend JWT)", () => {
    expect(() =>
      mapLoginResponseToMobileSession({ user: { _id: "abc" } }),
    ).toThrow(/token/i);
  });

  it("given a user provider from the backend > then maps it into the session", () => {
    const session = mapLoginResponseToMobileSession({
      token: "jwt-only",
      user: { _id: "abc", provider: "telegram" },
    });
    expect(session.provider).toBe("telegram");
  });

  it("given a linked Firebase password uid > then it stores a boolean, not the uid", () => {
    const session = mapLoginResponseToMobileSession({
      token: "jwt-only",
      user: { _id: "abc", id_password: "password-uid" },
    });
    expect(session.has_email_password).toBe(true);
    expect("id_password" in session).toBe(false);
  });

  it("emits only keys from the pinned session schema", () => {
    const session = mapLoginResponseToMobileSession(fullResponse);
    const allowed = new Set<string>(mobileSessionFields);
    for (const key of Object.keys(session)) {
      expect(allowed.has(key)).toBe(true);
    }
  });
});

describe("firebase login > exchangeFirebaseIdToken", () => {
  const okFetch = (payload: unknown) =>
    vi.fn().mockResolvedValue({
      json: () => Promise.resolve(payload),
      ok: true,
      status: 200,
    } as unknown as Response);

  it("posts to /auth/log-in with the Firebase token as a Bearer header (never in the URL)", async () => {
    const fetchImpl = okFetch(fullResponse);
    await exchangeFirebaseIdToken({
      apiUrl: "https://api-staging.gogocash.co/",
      country: "TH",
      fetchImpl,
      getConsentId: async () => "install-firebase",
      idToken: "firebase-id-token",
    });
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api-staging.gogocash.co/auth/log-in");
    expect(url).not.toContain("firebase-id-token");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer firebase-id-token",
    );
    expect((init.headers as Record<string, string>)["X-PDPA-Consent-ID"]).toBe(
      "install-firebase",
    );
    expect(JSON.parse(String(init.body))).toMatchObject({
      country: "TH",
      token: "firebase-id-token",
    });
  });

  it("given consent storage is unavailable > preserves auth and omits the consent header", async () => {
    const fetchImpl = okFetch(fullResponse);

    await expect(
      exchangeFirebaseIdToken({
        apiUrl: "https://api-staging.gogocash.co",
        fetchImpl,
        getConsentId: async () => {
          throw new Error("storage unavailable");
        },
        idToken: "firebase-id-token",
      }),
    ).resolves.toMatchObject({ access_token: "backend-jwt-abc123" });

    const headers = fetchImpl.mock.calls[0]?.[1]?.headers as Record<
      string,
      string
    >;
    expect(headers).not.toHaveProperty("X-PDPA-Consent-ID");
  });

  it("given a corrupted stored consent id > preserves auth and omits the unsafe header", async () => {
    const fetchImpl = okFetch(fullResponse);

    await expect(
      exchangeFirebaseIdToken({
        apiUrl: "https://api-staging.gogocash.co",
        fetchImpl,
        getConsentId: async () => "c_bad_abc\ndef",
        idToken: "firebase-id-token",
      }),
    ).resolves.toMatchObject({ access_token: "backend-jwt-abc123" });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const headers = fetchImpl.mock.calls[0]?.[1]?.headers as Record<
      string,
      string
    >;
    expect(headers).not.toHaveProperty("X-PDPA-Consent-ID");
  });

  it("given consent storage hangs > starts auth after the bounded header-read budget", async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = okFetch(fullResponse);
      const exchange = exchangeFirebaseIdToken({
        apiUrl: "https://api-staging.gogocash.co",
        fetchImpl,
        getConsentId: () => new Promise(() => undefined),
        idToken: "firebase-id-token",
      });

      expect(fetchImpl).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(500);
      await expect(exchange).resolves.toMatchObject({
        access_token: "backend-jwt-abc123",
      });
      const headers = fetchImpl.mock.calls[0]?.[1]?.headers as Record<
        string,
        string
      >;
      expect(headers).not.toHaveProperty("X-PDPA-Consent-ID");
    } finally {
      vi.useRealTimers();
    }
  });

  it("given registration intent > posts to the explicit /auth/register endpoint", async () => {
    const fetchImpl = okFetch({
      ...fullResponse,
      auth_flow: "register",
      is_new_user: true,
    });

    await exchangeFirebaseIdToken({
      ageAttested: true,
      apiUrl: "https://api-staging.gogocash.co",
      fetchImpl,
      idToken: "firebase-id-token",
      intent: "register",
    });

    expect(fetchImpl.mock.calls[0]?.[0]).toBe(
      "https://api-staging.gogocash.co/auth/register",
    );
    expect(
      JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)),
    ).toMatchObject({
      age_attested: true,
      token: "firebase-id-token",
    });
  });

  // #2760 — an unreachable API must answer the screen's service-unavailable
  // state, not a raw transport TypeError the screen can only call "system".
  it("given the API is unreachable > then rejects with the service-unavailable kind", async () => {
    const transportFailure = new TypeError("Failed to fetch");
    const error = await exchangeFirebaseIdToken({
      apiUrl: "https://api-staging.gogocash.co",
      fetchImpl: vi.fn().mockRejectedValue(transportFailure),
      idToken: "firebase-id-token",
    }).catch((caught) => caught);

    expect(error).toBeInstanceOf(FirebaseLoginExchangeError);
    expect(error).toMatchObject({ kind: "service-unavailable", status: 0 });
    expect((error as Error).cause).toBe(transportFailure);
  });

  it("given the caller aborts > then the AbortError is rethrown untouched", async () => {
    const abort = new Error("aborted");
    abort.name = "AbortError";
    await expect(
      exchangeFirebaseIdToken({
        apiUrl: "https://api-staging.gogocash.co",
        fetchImpl: vi.fn().mockRejectedValue(abort),
        idToken: "firebase-id-token",
      }),
    ).rejects.toBe(abort);
  });

  it("given a 200 whose body is JSON null > then fails as a missing session, not a TypeError", async () => {
    const error = await exchangeFirebaseIdToken({
      apiUrl: "https://api-staging.gogocash.co",
      fetchImpl: okFetch(null as never),
      idToken: "firebase-id-token",
    }).catch((caught) => caught);

    expect(error).not.toBeInstanceOf(TypeError);
    expect((error as Error).message).toBe(
      "Backend login response is missing the session token.",
    );
  });

  it("returns the mapped session on success", async () => {
    const session = await exchangeFirebaseIdToken({
      apiUrl: "https://api-staging.gogocash.co",
      fetchImpl: okFetch(fullResponse),
      idToken: "firebase-id-token",
    });
    expect(session.access_token).toBe("backend-jwt-abc123");
    expect(session.provider).toBe("firebase");
  });

  it("maps an unlinked verified phone to a safe, actionable error without exposing backend text", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      json: () =>
        Promise.resolve({
          message:
            "This phone number is not linked to an account. Sign in with your original method, then link it from Profile > Verify Phone.",
        }),
      ok: false,
      status: 401,
    } as unknown as Response);

    const error = await exchangeFirebaseIdToken({
      apiUrl: "https://api-staging.gogocash.co",
      fetchImpl,
      idToken: "verified-phone-token",
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(FirebaseLoginExchangeError);
    expect(error).toMatchObject({ kind: "phone-link-required", status: 401 });
    expect(getFirebaseLoginExchangeErrorKind(error)).toBe(
      "phone-link-required",
    );
    expect(isPhoneLinkRequiredError(error)).toBe(true);
    expect(String(error)).not.toContain("original method");
  });

  it("maps an unlinked email-password identity to the same safe store-app notice", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      json: () =>
        Promise.resolve({
          code: "EMAIL_LINK_REQUIRED",
          message:
            "This email is not linked to your GoGoCash account. Sign in with your original method, then link email and password from Profile.",
        }),
      ok: false,
      status: 401,
    } as unknown as Response);

    const error = await exchangeFirebaseIdToken({
      apiUrl: "https://api-staging.gogocash.co",
      fetchImpl,
      idToken: "password-token",
    }).catch((caught: unknown) => caught);

    expect(error).toMatchObject({ kind: "phone-link-required", status: 401 });
    expect(isPhoneLinkRequiredError(error)).toBe(true);
  });

  it.each([
    [403, "account-disabled"],
    [429, "service-unavailable"],
    [503, "service-unavailable"],
    [401, "identity-verification"],
  ] as const)(
    "maps status %i to the safe %s exchange kind",
    async (status, expectedKind) => {
      const fetchImpl = vi.fn().mockResolvedValue({
        json: () => Promise.resolve({ message: "sensitive provider details" }),
        ok: false,
        status,
      } as unknown as Response);

      await expect(
        exchangeFirebaseIdToken({
          apiUrl: "https://api-staging.gogocash.co",
          fetchImpl,
          idToken: "bad-token",
        }),
      ).rejects.toMatchObject({
        kind: expectedKind,
        status,
      });
    },
  );

  it("does not classify arbitrary server text as phone-link-required", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      json: () => Promise.resolve({ message: "Firebase token is required" }),
      ok: false,
      status: 401,
    } as unknown as Response);

    await expect(
      exchangeFirebaseIdToken({
        apiUrl: "https://api-staging.gogocash.co",
        fetchImpl,
        idToken: "bad-token",
      }),
    ).rejects.toMatchObject({ kind: "identity-verification", status: 401 });
  });

  it("maps AGE_ATTESTATION_REQUIRED to a clear age-attestation exchange kind (#1118)", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      json: () =>
        Promise.resolve({
          code: "AGE_ATTESTATION_REQUIRED",
          message: "Age attestation is required for registration.",
        }),
      ok: false,
      status: 400,
    } as unknown as Response);

    await expect(
      exchangeFirebaseIdToken({
        apiUrl: "https://api-staging.gogocash.co",
        fetchImpl,
        idToken: "firebase-id-token",
        intent: "register",
      }),
    ).rejects.toMatchObject({ kind: "age-attestation", status: 400 });
  });

  it("maps PHONE_SIGN_IN_STALE to its own kind, not phone-link-required (#2816)", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      json: () =>
        Promise.resolve({
          code: "PHONE_SIGN_IN_STALE",
          message:
            "Your phone sign-in has expired. Request a new code and try again.",
        }),
      ok: false,
      status: 401,
    } as unknown as Response);

    const error = await exchangeFirebaseIdToken({
      apiUrl: "https://api-staging.gogocash.co",
      fetchImpl,
      idToken: "stale-phone-token",
      intent: "register",
    }).catch((caught: unknown) => caught);

    expect(error).toMatchObject({ kind: "phone-sign-in-stale", status: 401 });
    expect(isPhoneLinkRequiredError(error)).toBe(false);
  });

  it("given a 401 with a code this build does not know and the stale message > then it is identity-verification, never link-required (#2816)", async () => {
    // What a build without this slice shows for PHONE_SIGN_IN_STALE.
    const fetchImpl = vi.fn().mockResolvedValue({
      json: () =>
        Promise.resolve({
          code: "A_CODE_THIS_BUILD_DOES_NOT_KNOW",
          message:
            "Your phone sign-in has expired. Request a new code and try again.",
        }),
      ok: false,
      status: 401,
    } as unknown as Response);

    await expect(
      exchangeFirebaseIdToken({
        apiUrl: "https://api-staging.gogocash.co",
        fetchImpl,
        idToken: "stale-phone-token",
      }),
    ).rejects.toMatchObject({ kind: "identity-verification", status: 401 });
  });
});

describe("firebase login > signOutRefusedFirebaseSignIn (#2816)", () => {
  it("signs the Firebase client out", async () => {
    signOutFirebaseClient.mockReset();
    signOutFirebaseClient.mockResolvedValue(undefined);

    await signOutRefusedFirebaseSignIn();

    expect(signOutFirebaseClient).toHaveBeenCalledTimes(1);
  });

  it("given the sign-out fails > then it resolves anyway, so the screen still shows the refusal", async () => {
    signOutFirebaseClient.mockReset();
    signOutFirebaseClient.mockRejectedValue(
      new Error("Firebase provider sign-out failed."),
    );

    await expect(signOutRefusedFirebaseSignIn()).resolves.toBeUndefined();
  });
});
