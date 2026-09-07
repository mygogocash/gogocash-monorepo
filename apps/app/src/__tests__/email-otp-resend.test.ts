import { describe, expect, it, vi } from "vitest";

import { EmailLinkError, requestEmailOtp } from "@mobile/auth/emailLink";

/**
 * A code that never arrived is the most common reason an email link stalls, and
 * the member's only remedy is asking for another one. Until #2212 the server
 * refused for a full five minutes and this client flattened the refusal into
 * "could not send" — so the screen said the wrong thing and named no way out.
 */
describe("requestEmailOtp > when another code was just sent", () => {
  const cooldownResponse = (message: string) => ({
    ok: false,
    status: 400,
    json: async () => ({ message }),
  });

  it("reports it as a cooldown, not a failure", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        cooldownResponse("Please wait 47 second(s) before asking for another code"),
      );

    await expect(
      requestEmailOtp({
        apiUrl: "https://api.example",
        email: "linker@example.com",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: "EMAIL_OTP_COOLDOWN" });
  });

  it("carries the seconds through, so the screen can count down honestly", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        cooldownResponse("Please wait 47 second(s) before asking for another code"),
      );

    const error = await requestEmailOtp({
      apiUrl: "https://api.example",
      email: "linker@example.com",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    }).catch((thrown: EmailLinkError) => thrown);

    expect((error as EmailLinkError & { retryAfterSeconds?: number }).retryAfterSeconds).toBe(47);
  });

  it("a genuine failure is still a failure", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ message: "Invalid email" }),
    });

    await expect(
      requestEmailOtp({
        apiUrl: "https://api.example",
        email: "linker@example.com",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ code: "EMAIL_LINK_FAILED" });
  });

  it("a successful send throws nothing", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, status: 201 });
    await expect(
      requestEmailOtp({
        apiUrl: "https://api.example",
        email: "linker@example.com",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).resolves.toBeUndefined();
  });
});
