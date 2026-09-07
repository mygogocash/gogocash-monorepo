import { describe, expect, it, vi } from "vitest";

import {
  EmailLinkError,
  linkEmailPassword,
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
