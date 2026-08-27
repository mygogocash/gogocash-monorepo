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
