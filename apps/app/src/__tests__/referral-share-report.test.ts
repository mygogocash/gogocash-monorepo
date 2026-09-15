import { describe, expect, it, vi } from "vitest";

import { reportReferralShare } from "@mobile/auth/referralShare";

/**
 * Telling our own backend that a member SENT their invite link.
 *
 * The screen already fires a PostHog event for this, which reaches us only if
 * the member accepted analytics and lands somewhere we do not own. The funnel
 * needs it in our own database, on every share, or the top bar is a guess.
 */
describe("reporting an invite-link share", () => {
  function client() {
    return { post: vi.fn().mockResolvedValue({ recorded: true }) };
  }

  it("reports the channel, and nothing else", async () => {
    const api = client();
    reportReferralShare({ channel: "facebook", getClient: async () => api });

    await vi.waitFor(() => expect(api.post).toHaveBeenCalled());
    expect(api.post).toHaveBeenCalledWith("/user/referral-share", {
      channel: "facebook",
    });
  });

  /*
   * Who is sharing and which code are the server's own facts, read from the
   * bearer and the member's account. Sending them would be inviting a client to
   * write into somebody else's funnel.
   */
  it("never sends a referrer or a code", async () => {
    const api = client();
    reportReferralShare({ channel: "copy", getClient: async () => api });

    await vi.waitFor(() => expect(api.post).toHaveBeenCalled());
    const [, body] = api.post.mock.calls[0];
    expect(Object.keys(body as object)).toEqual(["channel"]);
  });

  /*
   * A member who is signed out cannot share their own link, so there is nothing
   * to report and nothing to fail.
   */
  it("does nothing when there is no signed-in client", async () => {
    await expect(
      reportReferralShare({ channel: "x", getClient: async () => null }),
    ).resolves.toBeUndefined();
  });

  /*
   * Same contract as every other funnel beacon: the member tapped Share and is
   * waiting for the share sheet. A lost row is always cheaper than an error.
   */
  it("never throws when the request fails", async () => {
    const api = { post: vi.fn().mockRejectedValue(new Error("offline")) };
    await expect(
      reportReferralShare({ channel: "linkedin", getClient: async () => api }),
    ).resolves.toBeUndefined();
  });

  it("never throws when the client itself cannot be built", async () => {
    await expect(
      reportReferralShare({
        channel: "instagram",
        getClient: async () => {
          throw new Error("no session store");
        },
      }),
    ).resolves.toBeUndefined();
  });
});
