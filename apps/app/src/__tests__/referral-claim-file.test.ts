import { describe, expect, it, vi } from "vitest";

import {
  fileReferralClaim,
  type ReferralClaimPoster,
} from "@mobile/pdpa/referralClaim";

/**
 * "Somebody invited me, and it was not counted" (C3).
 *
 * Filing pays nobody. A person settles it in the admin queue; this only asks.
 *
 * The fake below returns what the real client returns: the PARSED BODY. An
 * earlier version of this file invented a `{ data }` wrapper, agreed with the
 * module that invented the same thing, and both were wrong — every refusal the
 * server spelled out reached the screen as "please try again".
 */
describe("filing a missing-inviter claim", () => {
  function client(response: unknown, throws = false) {
    const post = vi.fn(
      throws
        ? () => Promise.reject(new Error("offline"))
        : () => Promise.resolve(response),
    );
    // The cast narrows a mock to the real client's generic `post`; the SHAPE it
    // resolves to is the part under test and is left exactly as the client
    // returns it.
    return { post } as unknown as ReferralClaimPoster & {
      post: ReturnType<typeof vi.fn>;
    };
  }

  it("sends the detail the inviter typed, with which kind it is", async () => {
    const api = client({ filed: true, reason: null });

    await expect(
      fileReferralClaim({
        apiUrl: "https://api.example.test",
        client: api,
        method: "email",
        value: " friend@example.com ",
      }),
    ).resolves.toEqual({ filed: true, reason: null });

    expect(api.post).toHaveBeenCalledWith("/user/referral-claim", {
      method: "email",
      value: "friend@example.com",
    });
  });

  /*
   * The reason is the whole point of the screen. "Something went wrong" sends
   * somebody to support for an answer we already have.
   */
  it("passes the refusal back so the screen can say why", async () => {
    const api = client({ filed: false, reason: "already_referred" });

    await expect(
      fileReferralClaim({
        apiUrl: "https://api.example.test",
        client: api,
        method: "email",
        value: "K7M2QX",
      }),
    ).resolves.toEqual({ filed: false, reason: "already_referred" });
  });

  it("passes the loop refusal back (#2608)", async () => {
    const api = client({ filed: false, reason: "referral_cycle" });

    await expect(
      fileReferralClaim({
        apiUrl: "https://api.example.test",
        client: api,
        method: "email",
        value: "K7M2QX",
      }),
    ).resolves.toEqual({ filed: false, reason: "referral_cycle" });
  });

  it("ignores a reason it does not recognise", async () => {
    const api = client({ filed: false, reason: "made_up" });

    await expect(
      fileReferralClaim({
        apiUrl: "https://api.example.test",
        client: api,
        method: "email",
        value: "K7M2QX",
      }),
    ).resolves.toEqual({ filed: false, reason: null });
  });

  /*
   * A network failure is not a refusal. Telling somebody their invitation was
   * rejected when we never asked is worse than telling them to try again.
   */
  it("given the request never lands > then it is not reported as a refusal", async () => {
    const api = client(null, true);

    await expect(
      fileReferralClaim({
        apiUrl: "https://api.example.test",
        client: api,
        method: "email",
        value: "K7M2QX",
      }),
    ).resolves.toEqual({ filed: false, reason: null });
  });

  it("asks for nothing when the member typed nothing", async () => {
    const api = client({ filed: true });

    await expect(
      fileReferralClaim({
        apiUrl: "https://api.example.test",
        client: api,
        method: "email",
        value: "   ",
      }),
      // The same answer an unmatchable value gets, so the member reads one
      // sentence about their details rather than two.
    ).resolves.toEqual({ filed: false, reason: "not_found" });
    expect(api.post).not.toHaveBeenCalled();
  });
});
