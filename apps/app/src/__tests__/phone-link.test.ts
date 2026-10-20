import { describe, expect, it, vi } from "vitest";

import {
  isProfilePhoneLinkSupported,
  linkVerifiedPhone,
  PhoneLinkError,
  proveCurrentPhone,
} from "@mobile/auth/phoneLink";

function response(body: Record<string, unknown>, status = 200): Response {
  return {
    json: () => Promise.resolve(body),
    ok: status >= 200 && status < 300,
    status,
  } as unknown as Response;
}

describe("isProfilePhoneLinkSupported", () => {
  // #3669: the web app sends the code through the Firebase JS SDK; the iPhone
  // and Android apps send it through @react-native-firebase/auth. Both end in
  // the same linkVerifiedPhone call, which attaches the number to the account
  // that is already signed in.
  it.each(["web", "ios", "android"])(
    "lets a member add a phone number on %s",
    (platform) => {
      expect(isProfilePhoneLinkSupported(platform)).toBe(true);
    },
  );

  it.each(["windows", "macos", ""])(
    "keeps the add-phone flow off on a platform with no code-sending path (%s)",
    (platform) => {
      expect(isProfilePhoneLinkSupported(platform)).toBe(false);
    },
  );
});

describe("linkVerifiedPhone", () => {
  it("uses the stored backend JWT to link a confirmed Firebase phone token", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(response({ user: { mobile: "+66631234567" } }));

    await expect(
      linkVerifiedPhone({
        apiUrl: "https://api-staging.gogocash.co/",
        backendAccessToken: "stored-backend-jwt",
        fetchImpl,
        firebaseIdToken: "firebase-phone-id-token",
      }),
    ).resolves.toEqual({ mobile: "+66631234567" });

    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api-staging.gogocash.co/auth/firebase");
    expect(url).not.toContain("firebase-phone-id-token");
    expect(init.headers).toMatchObject({
      Accept: "application/json",
      Authorization: "Bearer stored-backend-jwt",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String(init.body))).toEqual({
      idToken: "firebase-phone-id-token",
    });
  });

  it("fails before the network when the original provider session is missing", async () => {
    const fetchImpl = vi.fn();

    const error = await linkVerifiedPhone({
      apiUrl: "https://api-staging.gogocash.co",
      backendAccessToken: "",
      fetchImpl,
      firebaseIdToken: "firebase-phone-id-token",
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PhoneLinkError);
    expect(error).toMatchObject({ code: "SESSION_REAUTH_REQUIRED" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("returns a stable conflict code when the phone is already linked", async () => {
    const error = await linkVerifiedPhone({
      apiUrl: "https://api-staging.gogocash.co",
      backendAccessToken: "stored-backend-jwt",
      fetchImpl: vi.fn().mockResolvedValue(response({}, 409)),
      firebaseIdToken: "firebase-phone-id-token",
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PhoneLinkError);
    expect(error).toMatchObject({ code: "PHONE_ALREADY_LINKED", status: 409 });
    expect((error as Error).message).not.toContain("backend");
  });

  it("maps backend-session rejection to a reauthentication error", async () => {
    const error = await linkVerifiedPhone({
      apiUrl: "https://api-staging.gogocash.co",
      backendAccessToken: "stored-backend-jwt",
      fetchImpl: vi
        .fn()
        .mockResolvedValue(
          response({ message: "Your session has expired" }, 401),
        ),
      firebaseIdToken: "firebase-phone-id-token",
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PhoneLinkError);
    expect(error).toMatchObject({
      code: "SESSION_REAUTH_REQUIRED",
      status: 401,
    });
    expect((error as Error).message).not.toContain("session has expired");
  });

  it.each([
    [401, "Your phone verification expired. Request a new code and try again."],
    [400, "Verify this phone number with a new code before linking it."],
  ])(
    "keeps backend phone-credential failure (%s) distinct from session and link failures",
    async (status, message) => {
      const error = await linkVerifiedPhone({
        apiUrl: "https://api-staging.gogocash.co",
        backendAccessToken: "stored-backend-jwt",
        fetchImpl: vi.fn().mockResolvedValue(response({ message }, status)),
        firebaseIdToken: "firebase-phone-id-token",
      }).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(PhoneLinkError);
      expect(error).toMatchObject({
        code: "PHONE_VERIFICATION_REQUIRED",
        status,
      });
      expect((error as Error).message).not.toContain(message);
    },
  );

  it.each([
    ["server failure", vi.fn().mockResolvedValue(response({}, 503))],
    ["network failure", vi.fn().mockRejectedValue(new Error("socket details"))],
  ])(
    "maps %s to a retryable system error without leaking internals",
    async (_label, fetchImpl) => {
      const error = await linkVerifiedPhone({
        apiUrl: "https://api-staging.gogocash.co",
        backendAccessToken: "stored-backend-jwt",
        fetchImpl,
        firebaseIdToken: "firebase-phone-id-token",
      }).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(PhoneLinkError);
      expect(error).toMatchObject({ code: "AUTH_SERVICE_UNAVAILABLE" });
      expect((error as Error).message).not.toContain("socket details");
    },
  );
});

describe("changing a verified phone (#3665)", () => {
  it("sends the proof of the current number with the new number's token", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(response({ user: { mobile: "+66631234567" } }));

    await linkVerifiedPhone({
      apiUrl: "https://api-staging.gogocash.co",
      backendAccessToken: "stored-backend-jwt",
      fetchImpl,
      firebaseIdToken: "firebase-phone-id-token",
      reauthProof: " proof-from-step-one ",
    });

    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).not.toContain("proof-from-step-one");
    expect(JSON.parse(String(init.body))).toEqual({
      idToken: "firebase-phone-id-token",
      reauth_proof: "proof-from-step-one",
    });
  });

  it("sends no proof when adding a first phone", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response({ user: {} }));

    await linkVerifiedPhone({
      apiUrl: "https://api-staging.gogocash.co",
      backendAccessToken: "stored-backend-jwt",
      fetchImpl,
      firebaseIdToken: "firebase-phone-id-token",
      reauthProof: "  ",
    });

    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      idToken: "firebase-phone-id-token",
    });
  });

  it("reads the server's refusal code, not the session mapping", async () => {
    const error = await linkVerifiedPhone({
      apiUrl: "https://api-staging.gogocash.co",
      backendAccessToken: "stored-backend-jwt",
      fetchImpl: vi.fn().mockResolvedValue(
        response(
          {
            code: "CURRENT_PHONE_PROOF_REQUIRED",
            message:
              "To change your phone number, first confirm the code sent to your current number, then try again.",
          },
          400,
        ),
      ),
      firebaseIdToken: "firebase-phone-id-token",
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PhoneLinkError);
    expect(error).toMatchObject({
      code: "CURRENT_PHONE_PROOF_REQUIRED",
      status: 400,
    });
  });

  it("trades a fresh code to the current number for a proof", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      response({
        expires_at: "2026-10-20T10:10:00.000Z",
        purpose: "phone_change",
        reauth_proof: "proof-from-server",
      }),
    );

    await expect(
      proveCurrentPhone({
        apiUrl: "https://api-staging.gogocash.co/",
        backendAccessToken: "stored-backend-jwt",
        fetchImpl,
        firebaseIdToken: "current-phone-id-token",
      }),
    ).resolves.toEqual({
      expiresAt: "2026-10-20T10:10:00.000Z",
      reauthProof: "proof-from-server",
    });

    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api-staging.gogocash.co/auth/reauth/phone");
    expect(url).not.toContain("current-phone-id-token");
    expect(init.headers).toMatchObject({
      Authorization: "Bearer stored-backend-jwt",
    });
    expect(JSON.parse(String(init.body))).toEqual({
      idToken: "current-phone-id-token",
    });
  });

  it.each([
    [400, "CURRENT_PHONE_MISMATCH", "CURRENT_PHONE_MISMATCH"],
    [400, "NO_CURRENT_PHONE", "CURRENT_PHONE_MISMATCH"],
    [400, "FRESH_PHONE_CODE_REQUIRED", "PHONE_VERIFICATION_REQUIRED"],
    [401, "SESSION_REVOKED", "SESSION_REAUTH_REQUIRED"],
    [429, "RATE_LIMITED", "AUTH_SERVICE_UNAVAILABLE"],
  ])(
    "maps a %s %s refusal of the current-number proof to %s",
    async (status, code, expected) => {
      const error = await proveCurrentPhone({
        apiUrl: "https://api-staging.gogocash.co",
        backendAccessToken: "stored-backend-jwt",
        fetchImpl: vi
          .fn()
          .mockResolvedValue(response({ code, message: "details" }, status)),
        firebaseIdToken: "current-phone-id-token",
      }).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(PhoneLinkError);
      expect(error).toMatchObject({ code: expected, status });
    },
  );

  it("refuses a success without a proof, and needs a session before the network", async () => {
    const missing = await proveCurrentPhone({
      apiUrl: "https://api-staging.gogocash.co",
      backendAccessToken: "stored-backend-jwt",
      fetchImpl: vi.fn().mockResolvedValue(response({})),
      firebaseIdToken: "current-phone-id-token",
    }).catch((caught: unknown) => caught);
    expect(missing).toMatchObject({ code: "AUTH_SERVICE_UNAVAILABLE" });

    const fetchImpl = vi.fn();
    const noSession = await proveCurrentPhone({
      apiUrl: "https://api-staging.gogocash.co",
      backendAccessToken: " ",
      fetchImpl,
      firebaseIdToken: "current-phone-id-token",
    }).catch((caught: unknown) => caught);
    expect(noSession).toMatchObject({ code: "SESSION_REAUTH_REQUIRED" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
