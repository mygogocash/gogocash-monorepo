import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The invite link behind the shop page's "Share now" (both variants share the
 * controller's handleShareReferral). In backend mode the demo link credits a
 * fixture user, so it must never reach a real member: with no account id
 * there is no link at all (the handler then reports the copy failure), and a
 * session that carries only the access token falls back to the profile's own
 * id rather than to the demo link.
 */
const state = vi.hoisted(() => ({
  env: { accountDataSource: "backend" as "backend" | "fixtures", frontendUrl: "https://app.gogocash.co" },
  profile: { data: null as unknown, status: "loading" as "loading" | "ready" | "error" },
  session: null as { access_token: string; _id?: string } | null,
}));

vi.mock("@mobile/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/config/env")>();
  return { ...actual, getMobileEnv: () => ({ ...actual.getMobileEnv(), ...state.env }) };
});

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => state.session,
}));

vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/account/customerAccountResource")>();
  return {
    ...actual,
    useCustomerAccountResource: () => ({
      data: state.profile.data,
      endpoint: "/user/profile",
      error: null,
      retry: vi.fn(),
      source: state.env.accountDataSource,
      status: state.profile.status,
    }),
  };
});

import { resolveReferralInviteLink } from "@mobile/auth/referralInviteUrl";
import { useReferralInviteLink } from "@mobile/auth/useReferralInviteLink";
import { profileInviteUrl } from "@mobile/design/webDesignParity";

beforeEach(() => {
  state.env.accountDataSource = "backend";
  state.profile.data = null;
  state.profile.status = "loading";
  state.session = null;
});

describe("resolveReferralInviteLink — backend mode never hands out the demo link", () => {
  it("no account id > an empty link, not the fixture URL", () => {
    for (const userId of [null, undefined, "", "   "]) {
      const resolved = resolveReferralInviteLink({
        frontendUrl: "https://app.gogocash.co",
        referralCode: "",
        userId,
        useFixtures: false,
      });
      expect(resolved).toEqual({ displayLink: "", inviteUrl: "", referralCode: "" });
    }
  });

  it("fixtures mode keeps the demo link (dev/demo only)", () => {
    const resolved = resolveReferralInviteLink({
      frontendUrl: "https://app.gogocash.co",
      userId: null,
      useFixtures: true,
    });
    expect(resolved.inviteUrl).toBe(profileInviteUrl);
  });
});

describe("useReferralInviteLink — a real member always gets their own link or none", () => {
  it("a guest in backend mode gets no link at all", () => {
    const { result } = renderHook(() => useReferralInviteLink());
    expect(result.current.inviteUrl).toBe("");
    expect(result.current.inviteUrl).not.toBe(profileInviteUrl);
  });

  it("a token-only session falls back to the profile's own id and code, never the demo link", () => {
    state.session = { access_token: "backend-jwt" };
    state.profile.status = "ready";
    state.profile.data = { _id: "6a488baece2e0da81d6dc255", referral_code: "K7M2QX" };
    const { result } = renderHook(() => useReferralInviteLink());
    expect(result.current.inviteUrl).toBe("https://app.gogocash.co/?ref=K7M2QX");
  });

  it("a token-only session with no profile yet has no link (the handler reports the copy failure)", () => {
    state.session = { access_token: "backend-jwt" };
    const { result } = renderHook(() => useReferralInviteLink());
    expect(result.current.inviteUrl).toBe("");
  });

  it("a session with an account id uses it while the profile loads", () => {
    state.session = { access_token: "backend-jwt", _id: "6a488baece2e0da81d6dc255" };
    const { result } = renderHook(() => useReferralInviteLink());
    expect(result.current.inviteUrl).toBe(
      "https://app.gogocash.co/?referral_id=6a488baece2e0da81d6dc255",
    );
  });
});
