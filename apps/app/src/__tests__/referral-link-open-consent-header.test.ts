import { describe, expect, it, vi } from "vitest";

import { reportReferralLinkOpen } from "@mobile/auth/referralLinkOpen";

/**
 * Carrying the install identity on the landing beacon (2026-09-15).
 *
 * The beacon used to send the invite and nothing else, so every landing arrived
 * anonymous and two opens from the same phone were indistinguishable from two
 * people. Sending the header the rest of the app already sends is what lets the
 * server thread one friend's journey — and it is the ONLY change the device
 * needs: no new identifier is generated, stored, or asked for.
 */
describe("the invite-link beacon's identity", () => {
  function beacon(readHeaders?: () => Promise<Record<string, string>>) {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true });
    reportReferralLinkOpen({
      apiUrl: "https://api.example.test",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      linkShape: "ref",
      readHeaders,
      value: "K7M2QX",
    });
    return fetchImpl;
  }

  it("sends the consent id the app already holds", async () => {
    const fetchImpl = beacon(async () => ({
      "X-PDPA-Consent-ID": "c_m1x2y3_abcdef123456",
    }));

    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalled());
    const [, init] = fetchImpl.mock.calls[0];
    expect(init.headers["X-PDPA-Consent-ID"]).toBe("c_m1x2y3_abcdef123456");
    expect(init.headers["Content-Type"]).toBe("application/json");
  });

  /*
   * Storage the browser refuses, a private window, a read that hangs — all of
   * it must cost the funnel its thread and nothing else. A friend mid-landing
   * never learns that any of this happened.
   */
  it("still reports the open when the identity cannot be read", async () => {
    const fetchImpl = beacon(async () => {
      throw new Error("storage blocked");
    });

    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalled());
    const [, init] = fetchImpl.mock.calls[0];
    expect(init.headers["X-PDPA-Consent-ID"]).toBeUndefined();
    expect(JSON.parse(init.body)).toEqual({
      link_shape: "ref",
      value: "K7M2QX",
    });
  });

  it("still reports the open when there is no identity yet", async () => {
    const fetchImpl = beacon(async () => ({}));

    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalled());
    const [, init] = fetchImpl.mock.calls[0];
    expect(init.headers["X-PDPA-Consent-ID"]).toBeUndefined();
  });
});
