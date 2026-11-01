import { describe, expect, it, vi } from "vitest";

import {
  EmailLinkError,
  linkEmailPassword,
  readAccountEmail,
  requestEmailOtp,
  verifyEmailOtp,
} from "@mobile/auth/emailLink";

describe("emailLink", () => {
  it("verifyEmailOtp > given a temp token > then returns it", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ temp_token: "otp-temp" }),
    });
    await expect(
      verifyEmailOtp({
        apiUrl: "https://api.example",
        email: "member@gogocash.co",
        otp: "123456",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).resolves.toEqual({ tempToken: "otp-temp" });
  });

  it("linkEmailPassword > given a 409 > then maps to EMAIL_ALREADY_LINKED", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({
        message: "This email is already linked to another account.",
      }),
    });
    await expect(
      linkEmailPassword({
        apiUrl: "https://api.example",
        backendAccessToken: "jwt",
        firebaseIdToken: "fb",
        tempToken: "otp-temp",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      constructor: EmailLinkError,
      code: "EMAIL_ALREADY_LINKED",
    });
  });

  it("verifyEmailOtp > given 401 > then names a wrong code, not expiry (#2217)", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ message: "Invalid OTP code" }),
    });
    await expect(
      verifyEmailOtp({
        apiUrl: "https://api.example",
        email: "member@gogocash.co",
        otp: "000000",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      constructor: EmailLinkError,
      code: "EMAIL_OTP_INVALID",
    });
  });

  it("verifyEmailOtp > given 400 expired > then tells the member to send a new one (#2217)", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({
        message: "OTP not found or expired. Please request a new one.",
      }),
    });
    await expect(
      verifyEmailOtp({
        apiUrl: "https://api.example",
        email: "member@gogocash.co",
        otp: "123456",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      constructor: EmailLinkError,
      code: "EMAIL_OTP_EXPIRED",
    });
  });

  it("verifyEmailOtp > given 400 lockout > then does not call that expiry (#2217)", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({
        message: "Too many incorrect codes. Try again in 30 minute(s).",
      }),
    });
    await expect(
      verifyEmailOtp({
        apiUrl: "https://api.example",
        email: "member@gogocash.co",
        otp: "123456",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      constructor: EmailLinkError,
      code: "EMAIL_VERIFICATION_REQUIRED",
    });
  });

  it("requestEmailOtp > given 201 > then succeeds", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({ message: "If the email is valid, an OTP code has been sent." }),
    });
    await expect(
      requestEmailOtp({
        apiUrl: "https://api.example",
        email: "member@gogocash.co",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).resolves.toBeUndefined();
  });
});

describe("emailLink change email (#3664)", () => {
  const apiUrl = "https://api.example";

  it("requestEmailOtp > given the server's valid-address refusal (a@b.c) > then EMAIL_INVALID, not a generic failure", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ message: "Please provide a valid email address" }),
    });
    await expect(
      requestEmailOtp({
        apiUrl,
        email: "a@b.c",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      constructor: EmailLinkError,
      code: "EMAIL_INVALID",
    });
  });

  it("requestEmailOtp > given a 400 lockout > then still EMAIL_LINK_FAILED", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({
        message: "Too many incorrect codes. Try again in 30 minute(s).",
      }),
    });
    await expect(
      requestEmailOtp({
        apiUrl,
        email: "member@gogocash.co",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      constructor: EmailLinkError,
      code: "EMAIL_LINK_FAILED",
    });
  });

  it.each([429, 500, 503])(
    "verifyEmailOtp > given %i > then the service is unavailable, never an expired code",
    async (status) => {
      const fetchImpl = vi.fn().mockResolvedValue({
        ok: false,
        status,
        json: async () => ({ message: "Too many requests" }),
      });
      await expect(
        verifyEmailOtp({
          apiUrl,
          email: "member@gogocash.co",
          otp: "123456",
          fetchImpl: fetchImpl as unknown as typeof fetch,
        }),
      ).rejects.toMatchObject({
        constructor: EmailLinkError,
        code: "AUTH_SERVICE_UNAVAILABLE",
        status,
      });
    },
  );

  it("readAccountEmail > given the stored session > then reads _id and the trimmed email from GET /user/profile", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        _id: "member-1",
        email: " A@Example.com ",
        id_firebase: "fb-hidden",
      }),
    });
    await expect(
      readAccountEmail({
        apiUrl: `${apiUrl}/`,
        backendAccessToken: " jwt ",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).resolves.toEqual({ accountId: "member-1", email: "A@Example.com" });
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${apiUrl}/user/profile`);
    expect(init.method).toBe("GET");
    expect(init.headers).toMatchObject({ Authorization: "Bearer jwt" });
  });

  it("readAccountEmail > given no email, or the text 'undefined' > then an empty email", async () => {
    for (const body of [
      { _id: "member-1" },
      { _id: "member-1", email: "undefined" },
    ]) {
      const fetchImpl = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => body,
      });
      await expect(
        readAccountEmail({
          apiUrl,
          backendAccessToken: "jwt",
          fetchImpl: fetchImpl as unknown as typeof fetch,
        }),
      ).resolves.toEqual({ accountId: "member-1", email: "" });
    }
  });

  it("readAccountEmail > given a 503, no _id, or a network failure > then AUTH_SERVICE_UNAVAILABLE", async () => {
    const replies = [
      vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        json: async () => ({}),
      }),
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ email: "a@example.com" }),
      }),
      vi.fn().mockRejectedValue(new TypeError("Network request failed")),
    ];
    for (const fetchImpl of replies) {
      await expect(
        readAccountEmail({
          apiUrl,
          backendAccessToken: "jwt",
          fetchImpl: fetchImpl as unknown as typeof fetch,
        }),
      ).rejects.toMatchObject({
        constructor: EmailLinkError,
        code: "AUTH_SERVICE_UNAVAILABLE",
      });
    }
  });
});
