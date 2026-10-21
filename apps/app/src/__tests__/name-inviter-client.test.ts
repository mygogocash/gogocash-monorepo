import { describe, expect, it, vi } from "vitest";

import { ApiError } from "@mobile/api/client";
import {
  nameMyInviter,
  type NameInviterPoster,
} from "@mobile/referral/nameInviterClient";

/**
 * "Did a friend invite you?" answered after sign-up: `POST /user/referral-inviter`.
 *
 * The fake returns what the real client returns, the PARSED BODY (HTTP 201
 * `{ named, reason }`), never an invented `{ data }` wrapper (see
 * referral-claim-file.test.ts for why that matters).
 */
function client(response: unknown, error?: unknown) {
  const post = vi.fn(
    error ? () => Promise.reject(error) : () => Promise.resolve(response),
  );
  return { post } as unknown as NameInviterPoster & {
    post: ReturnType<typeof vi.fn>;
  };
}

const base = {
  apiUrl: "https://api.example.test",
  source: "post_signup" as const,
};

describe("nameMyInviter", () => {
  it("posts the normalized code only: no source until the API accepts it", async () => {
    const api = client({ named: true, reason: null });
    await expect(
      nameMyInviter({ ...base, client: api, code: " k7m-2qx " }),
    ).resolves.toEqual({
      kind: "named",
    });
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith("/user/referral-inviter", {
      code: "K7M2QX",
    });
    // Production validates with forbidNonWhitelisted: an extra field is a 400.
    const [, body] = api.post.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(Object.keys(body)).toEqual(["code"]);
  });

  it("sends the same body from the Referral page", async () => {
    const api = client({ named: true, reason: null });
    await nameMyInviter({
      ...base,
      client: api,
      code: "K7M2QX",
      source: "referral_page",
    });
    expect(api.post).toHaveBeenCalledWith("/user/referral-inviter", {
      code: "K7M2QX",
    });
  });

  it.each([
    "not_found",
    "self_referral",
    "already_referred",
    "window_closed",
    "referral_cycle",
  ])("maps the %s refusal to its own reason", async (reason) => {
    const api = client({ named: false, reason });
    await expect(
      nameMyInviter({ ...base, client: api, code: "K7M2QX" }),
    ).resolves.toEqual({
      kind: "refused",
      reason,
    });
  });

  it("an unknown refusal reason is still a refusal, with no reason", async () => {
    const api = client({ named: false, reason: "already_pending" });
    await expect(
      nameMyInviter({ ...base, client: api, code: "K7M2QX" }),
    ).resolves.toEqual({
      kind: "refused",
      reason: null,
    });
  });

  it("a 429 is rate limited, not a refusal", async () => {
    const api = client(null, new ApiError("Too Many Requests", 429));
    await expect(
      nameMyInviter({ ...base, client: api, code: "K7M2QX" }),
    ).resolves.toEqual({
      kind: "rate_limited",
    });
  });

  it.each([
    ["a network failure", new Error("offline")],
    ["a 400", new ApiError("property source should not exist", 400)],
    ["a 500", new ApiError("boom", 500)],
  ])(
    "%s is an error worth retrying, never a refusal",
    async (_label, error) => {
      const api = client(null, error);
      await expect(
        nameMyInviter({ ...base, client: api, code: "K7M2QX" }),
      ).resolves.toEqual({
        kind: "error",
      });
    },
  );

  it("a body that is not a decision is an error", async () => {
    await expect(
      nameMyInviter({ ...base, client: client({ ok: true }), code: "K7M2QX" }),
    ).resolves.toEqual({ kind: "error" });
  });

  it("an empty code never reaches the server", async () => {
    const api = client({ named: true });
    await expect(
      nameMyInviter({ ...base, client: api, code: " - " }),
    ).resolves.toEqual({
      kind: "refused",
      reason: "not_found",
    });
    expect(api.post).not.toHaveBeenCalled();
  });
});

/**
 * #3101 — the named answer carries `bonus_eligible`: whether THIS member's
 * purchases pay their inviter (their own sign-up stamp, while payouts are not
 * on hold). The invite-code answer follows it instead of the live switch. An
 * API older than the field sends none, and then nothing is carried, so the
 * answer keeps the live-switch rule.
 */
describe("nameMyInviter > the member's own bonus eligibility (#3101)", () => {
  it.each([[true], [false]])(
    "a named answer with bonus_eligible %s carries it",
    async (value) => {
      const api = client({ bonus_eligible: value, named: true, reason: null });
      await expect(
        nameMyInviter({ ...base, client: api, code: "K7M2QX" }),
      ).resolves.toEqual({ bonusEligible: value, kind: "named" });
    },
  );

  it("an API older than the field sends none > nothing is carried", async () => {
    const api = client({ named: true, reason: null });
    const result = await nameMyInviter({
      ...base,
      client: api,
      code: "K7M2QX",
    });
    expect(result).toEqual({ kind: "named" });
    expect("bonusEligible" in result).toBe(false);
  });

  it.each([
    ['the string "true"', "true"],
    ["1", 1],
    ["null", null],
  ])(
    "a value that is not a boolean (%s) counts as not sent",
    async (_label, value) => {
      const api = client({ bonus_eligible: value, named: true, reason: null });
      const result = await nameMyInviter({
        ...base,
        client: api,
        code: "K7M2QX",
      });
      expect(result).toEqual({ kind: "named" });
      expect("bonusEligible" in result).toBe(false);
    },
  );
});
