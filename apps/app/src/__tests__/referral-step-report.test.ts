import { beforeEach, describe, expect, it, vi } from "vitest";

import { reportReferralStep } from "@mobile/auth/referralStep";

/**
 * Reporting how far an invited friend got (B1).
 *
 * Everything after the landing. The server cannot see any of it: one request
 * looks the same whether a banner appeared or a button was tapped.
 */
describe("reporting an invite-flow step", () => {
  let fetchImpl: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchImpl = vi.fn().mockResolvedValue({ ok: true });
  });

  function report(step: string, referralId: string | null = "K7M2QX") {
    reportReferralStep({
      apiUrl: "https://api.example.test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getReferralId: async () => referralId,
      readHeaders: async () => ({ "X-PDPA-Consent-ID": "c_m1_abcdef123456" }),
      step,
    });
  }

  it("sends the invite and the step, with the install identity", async () => {
    report("consent_accepted");

    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalled());
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.example.test/user/referral-step");
    expect(JSON.parse(init.body)).toEqual({
      step: "consent_accepted",
      value: "K7M2QX",
    });
    expect(init.headers["X-PDPA-Consent-ID"]).toBe("c_m1_abcdef123456");
  });

  /*
   * Most people on the log-in page did not arrive from an invitation. Reporting
   * their steps would put strangers into a referral funnel they were never in.
   */
  it("says nothing when this visit came from no invitation", async () => {
    report("consent_shown", null);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("still reports when the install identity cannot be read", async () => {
    reportReferralStep({
      apiUrl: "https://api.example.test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getReferralId: async () => "K7M2QX",
      readHeaders: async () => {
        throw new Error("storage blocked");
      },
      step: "signup_started",
    });

    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalled());
    const [, init] = fetchImpl.mock.calls[0];
    expect(init.headers["X-PDPA-Consent-ID"]).toBeUndefined();
  });

  /*
   * Same contract as every other funnel beacon: the friend is mid-signup and
   * nothing they can see depends on this.
   */
  it("never throws when the request fails", async () => {
    const failing = vi.fn().mockRejectedValue(new Error("offline"));
    expect(() =>
      reportReferralStep({
        apiUrl: "https://api.example.test",
        fetchImpl: failing as unknown as typeof fetch,
        getReferralId: async () => "K7M2QX",
        readHeaders: async () => ({}),
        step: "consent_declined",
      }),
    ).not.toThrow();
    await vi.waitFor(() => expect(failing).toHaveBeenCalled());
  });

  it("does nothing without an api url", async () => {
    reportReferralStep({
      apiUrl: null,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      getReferralId: async () => "K7M2QX",
      readHeaders: async () => ({}),
      step: "consent_shown",
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
