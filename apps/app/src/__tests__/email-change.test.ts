import { describe, expect, it, vi } from "vitest";

import {
  changeEmail,
  EMAIL_CHANGE_ERROR_COPY,
  EmailLinkError,
  proveCurrentEmail,
  provePasswordForEmailChange,
} from "@mobile/auth/emailLink";
import { translateCopy } from "@mobile/i18n/messages";
import { PROFILE_INFO_CHANGE_READY } from "@mobile/screens/guide/profileInfo/profileInfoGuideModel";

/** #3664 — the change-email client calls: step 1 (either way) and step 3. */

function respond(status: number, body: unknown) {
  return vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });
}

const API = "https://api.example/";

describe("change email: step 1 (#3664)", () => {
  it("proveCurrentEmail > sends the current email's temp token with the session > returns the proof", async () => {
    const fetchImpl = respond(201, {
      reauth_proof: "proof-1",
      purpose: "email_change",
      expires_at: "2026-10-20T10:10:00.000Z",
    });

    await expect(
      proveCurrentEmail({
        apiUrl: API,
        backendAccessToken: " jwt ",
        tempToken: "otp-temp",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).resolves.toEqual({
      reauthProof: "proof-1",
      expiresAt: "2026-10-20T10:10:00.000Z",
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.example/auth/reauth/email",
      expect.objectContaining({
        body: JSON.stringify({ temp_token: "otp-temp" }),
        headers: expect.objectContaining({ Authorization: "Bearer jwt" }),
        method: "POST",
      }),
    );
  });

  it("provePasswordForEmailChange > sends the fresh password sign-in > returns the proof", async () => {
    const fetchImpl = respond(201, { reauth_proof: "proof-2" });

    await expect(
      provePasswordForEmailChange({
        apiUrl: API,
        backendAccessToken: "jwt",
        firebaseIdToken: "pw-token",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).resolves.toEqual({ reauthProof: "proof-2" });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.example/auth/reauth/password",
      expect.objectContaining({
        body: JSON.stringify({ idToken: "pw-token" }),
      }),
    );
  });

  it.each([
    "CURRENT_EMAIL_MISMATCH",
    "FRESH_EMAIL_CODE_REQUIRED",
    "NO_CURRENT_EMAIL",
  ] as const)(
    "proveCurrentEmail > given 400 %s > then maps it by code",
    async (code) => {
      const fetchImpl = respond(400, { code, message: "Refused" });

      await expect(
        proveCurrentEmail({
          apiUrl: API,
          backendAccessToken: "jwt",
          tempToken: "otp-temp",
          fetchImpl: fetchImpl as unknown as typeof fetch,
        }),
      ).rejects.toMatchObject({
        constructor: EmailLinkError,
        code,
        status: 400,
      });
    },
  );

  it.each([
    "CURRENT_PASSWORD_MISMATCH",
    "FRESH_PASSWORD_SIGN_IN_REQUIRED",
  ] as const)(
    "provePasswordForEmailChange > given 400 %s > then maps it by code",
    async (code) => {
      const fetchImpl = respond(400, { code });

      await expect(
        provePasswordForEmailChange({
          apiUrl: API,
          backendAccessToken: "jwt",
          firebaseIdToken: "pw-token",
          fetchImpl: fetchImpl as unknown as typeof fetch,
        }),
      ).rejects.toMatchObject({ code });
    },
  );

  it("refuses before any request without a session or a credential", async () => {
    const fetchImpl = vi.fn();

    await expect(
      proveCurrentEmail({
        apiUrl: API,
        backendAccessToken: " ",
        tempToken: "otp-temp",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: "SESSION_REAUTH_REQUIRED" });
    await expect(
      provePasswordForEmailChange({
        apiUrl: API,
        backendAccessToken: "jwt",
        firebaseIdToken: " ",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: "FRESH_PASSWORD_SIGN_IN_REQUIRED" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("maps 429/5xx and network failures to AUTH_SERVICE_UNAVAILABLE, and a 401 to the session", async () => {
    for (const [status, code] of [
      [429, "AUTH_SERVICE_UNAVAILABLE"],
      [503, "AUTH_SERVICE_UNAVAILABLE"],
      [401, "SESSION_REAUTH_REQUIRED"],
    ] as const) {
      await expect(
        proveCurrentEmail({
          apiUrl: API,
          backendAccessToken: "jwt",
          tempToken: "otp-temp",
          fetchImpl: respond(status, {}) as unknown as typeof fetch,
        }),
      ).rejects.toMatchObject({ code });
    }
    await expect(
      proveCurrentEmail({
        apiUrl: API,
        backendAccessToken: "jwt",
        tempToken: "otp-temp",
        fetchImpl: vi
          .fn()
          .mockRejectedValue(
            new TypeError("offline"),
          ) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: "AUTH_SERVICE_UNAVAILABLE" });
  });
});

describe("change email: step 3 (#3664)", () => {
  it("changeEmail > sends the proof, the new email's temp token and the password login > returns the new email", async () => {
    const fetchImpl = respond(201, {
      user: { email: "new.address@gogocash.co" },
    });

    await expect(
      changeEmail({
        apiUrl: API,
        backendAccessToken: "jwt",
        reauthProof: "proof-1",
        tempToken: "otp-new",
        firebaseIdToken: "pw-new",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).resolves.toEqual({ email: "new.address@gogocash.co" });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.example/auth/email/change",
      expect.objectContaining({
        body: JSON.stringify({
          idToken: "pw-new",
          reauth_proof: "proof-1",
          temp_token: "otp-new",
        }),
      }),
    );
  });

  it("changeEmail > given no password login > then sends none", async () => {
    const fetchImpl = respond(201, { user: {} });

    await changeEmail({
      apiUrl: API,
      backendAccessToken: "jwt",
      reauthProof: "proof-1",
      tempToken: "otp-new",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(JSON.parse(fetchImpl.mock.calls[0][1].body as string)).toEqual({
      reauth_proof: "proof-1",
      temp_token: "otp-new",
    });
  });

  it.each([
    [400, "CURRENT_EMAIL_PROOF_REQUIRED"],
    [400, "NEW_EMAIL_CODE_REQUIRED"],
    [400, "NEW_EMAIL_PASSWORD_REQUIRED"],
    [400, "EMAIL_UNCHANGED"],
    [409, "EMAIL_ALREADY_LINKED"],
  ] as const)(
    "changeEmail > given %d %s > then maps it by code",
    async (status, code) => {
      await expect(
        changeEmail({
          apiUrl: API,
          backendAccessToken: "jwt",
          reauthProof: "proof-1",
          tempToken: "otp-new",
          fetchImpl: respond(status, { code }) as unknown as typeof fetch,
        }),
      ).rejects.toMatchObject({ code, status });
    },
  );

  it("changeEmail > without a proof > refuses before any request", async () => {
    const fetchImpl = vi.fn();

    await expect(
      changeEmail({
        apiUrl: API,
        backendAccessToken: "jwt",
        reauthProof: "",
        tempToken: "otp-new",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: "CURRENT_EMAIL_PROOF_REQUIRED" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("change email copy and button (#3664)", () => {
  it.each(Object.entries(EMAIL_CHANGE_ERROR_COPY))(
    "%s reads in Thai and Vietnamese",
    (_code, english) => {
      expect(translateCopy(english, "th")).not.toBe(english);
      expect(translateCopy(english, "vi")).not.toBe(english);
    },
  );

  it("pins the reviewed Thai and Vietnamese for the proof refusal", () => {
    const english = EMAIL_CHANGE_ERROR_COPY.CURRENT_EMAIL_PROOF_REQUIRED;
    expect(translateCopy(english, "th")).toBe(
      "เพื่อความปลอดภัย โปรดยืนยันว่าเป็นคุณอีกครั้งด้วยรหัสผ่าน หรือรหัสที่ส่งไปยังอีเมลปัจจุบันของคุณ",
    );
    expect(translateCopy(english, "vi")).toBe(
      "Để bảo mật, hãy xác nhận lại đó là bạn bằng mật khẩu hoặc mã gửi đến email hiện tại của bạn.",
    );
  });

  it("keeps the change-email button hidden until the screens ship", () => {
    expect(PROFILE_INFO_CHANGE_READY.email).toBe(false);
  });
});

describe("change email: a stale Terms version (#3664)", () => {
  const terms = {
    code: "TERMS_REACCEPTANCE_REQUIRED",
    message: "Review and accept the current Terms to continue.",
    statusCode: 428,
  };
  const routes: Array<[string, (fetchImpl: typeof fetch) => Promise<unknown>]> =
    [
      [
        "proveCurrentEmail",
        (fetchImpl) =>
          proveCurrentEmail({
            apiUrl: API,
            backendAccessToken: "jwt",
            fetchImpl,
            tempToken: "otp-temp",
          }),
      ],
      [
        "provePasswordForEmailChange",
        (fetchImpl) =>
          provePasswordForEmailChange({
            apiUrl: API,
            backendAccessToken: "jwt",
            fetchImpl,
            firebaseIdToken: "fresh",
          }),
      ],
      [
        "changeEmail",
        (fetchImpl) =>
          changeEmail({
            apiUrl: API,
            backendAccessToken: "jwt",
            fetchImpl,
            reauthProof: "proof",
            tempToken: "new-temp",
          }),
      ],
    ];

  it.each(routes)(
    "%s > given 428 TERMS_REACCEPTANCE_REQUIRED > then the Terms code, not a generic failure",
    async (_name, call) => {
      const error = await call(
        respond(428, terms) as unknown as typeof fetch,
      ).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(EmailLinkError);
      expect(error).toMatchObject({
        code: "TERMS_REACCEPTANCE_REQUIRED",
        status: 428,
      });
    },
  );
});
