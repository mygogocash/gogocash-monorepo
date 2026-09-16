import { describe, expect, it, vi } from "vitest";

import { fileReferralClaim } from "@mobile/pdpa/referralClaim";

/**
 * "Somebody invited me, and it was not counted" (C3).
 *
 * Filing pays nobody. A person settles it in the admin queue; this only asks.
 */
describe("filing a missing-inviter claim", () => {
  function client(response: unknown, throws = false) {
    return {
      post: vi.fn(
        throws
          ? () => Promise.reject(new Error("offline"))
          : () => Promise.resolve(response),
      ),
    };
  }

  it("sends the code the member typed", async () => {
    const api = client({ data: { filed: true, reason: null } });

    await expect(
      fileReferralClaim({
        apiUrl: "https://api.example.test",
        client: api,
        value: " k7m2qx ",
      }),
    ).resolves.toEqual({ filed: true, reason: null });

    expect(api.post).toHaveBeenCalledWith("/user/referral-claim", {
      value: "k7m2qx",
    });
  });

  /*
   * The reason is the whole point of the screen. "Something went wrong" sends
   * somebody to support for an answer we already have.
   */
  it("passes the refusal back so the screen can say why", async () => {
    const api = client({ data: { filed: false, reason: "already_referred" } });

    await expect(
      fileReferralClaim({
        apiUrl: "https://api.example.test",
        client: api,
        value: "K7M2QX",
      }),
    ).resolves.toEqual({ filed: false, reason: "already_referred" });
  });

  it("ignores a reason it does not recognise", async () => {
    const api = client({ data: { filed: false, reason: "made_up" } });

    await expect(
      fileReferralClaim({
        apiUrl: "https://api.example.test",
        client: api,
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
        value: "K7M2QX",
      }),
    ).resolves.toEqual({ filed: false, reason: null });
  });

  it("asks for nothing when the member typed nothing", async () => {
    const api = client({ data: { filed: true } });

    await expect(
      fileReferralClaim({
        apiUrl: "https://api.example.test",
        client: api,
        value: "   ",
      }),
    ).resolves.toEqual({ filed: false, reason: "unknown_code" });
    expect(api.post).not.toHaveBeenCalled();
  });
});
