import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #4417: the Google or Facebook link asks for step 1 only when the server
 * does, then sends the same token again with the proof. Twice at most.
 */

const harness = vi.hoisted(() => ({
  link: vi.fn(),
  session: { _id: "member-1", access_token: "backend-token" },
  token: vi.fn(async () => "google-id-token"),
}));

vi.mock("expo-router", () => ({ useFocusEffect: () => {} }));
vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api.test",
  }),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => harness.session,
}));
vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({
    clearSession: vi.fn(),
    getSession: async () => harness.session,
    setSession: vi.fn(),
  }),
}));
vi.mock("@mobile/auth/firebaseSocialLinkAuth", () => ({
  requestFirebaseSocialLinkToken: harness.token,
}));
vi.mock("@mobile/auth/socialLinkClient", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@mobile/auth/socialLinkClient")>();
  return {
    ...original,
    fetchSocialLinkState: vi.fn(),
    linkFirebaseSocialAccount: harness.link,
  };
});

import { useSocialLinks } from "@mobile/account/useSocialLinks";
import { SocialLinkError } from "@mobile/auth/socialLinkClient";

const LINKED = {
  canUnlink: { facebook: false, google: true, line: false, telegram: false },
  links: { facebook: false, google: true, line: false, telegram: false },
};
const FIRST = {
  apiUrl: "https://api.test",
  backendAccessToken: "backend-token",
  idToken: "google-id-token",
};

async function linkGoogle(
  requestProof?: (request: unknown) => Promise<string | null>,
) {
  const { result } = renderHook(() =>
    useSocialLinks(requestProof ? { requestProof } : undefined),
  );
  let outcome: unknown;
  await act(async () => {
    outcome = await result.current.link("google");
  });
  return { outcome, result };
}

describe("Google link and step 1 (#4417)", () => {
  beforeEach(() => {
    harness.link.mockReset();
    harness.token.mockClear();
  });

  it("PIN: the server links at once (switches off) > no step 1, today's body", async () => {
    harness.link.mockResolvedValueOnce(LINKED);
    const requestProof = vi.fn(async () => "never");
    const { outcome } = await linkGoogle(requestProof);
    expect(outcome).toEqual({ status: "linked" });
    expect(requestProof).not.toHaveBeenCalled();
    expect(harness.link.mock.calls).toEqual([[FIRST]]);
  });

  it("the server asks > step 1 once, then the same token again with the proof", async () => {
    harness.link
      .mockRejectedValueOnce(new SocialLinkError("STEP_UP_REQUIRED", 400))
      .mockResolvedValueOnce(LINKED);
    const requestProof = vi.fn(async () => "proof-1");
    const { outcome, result } = await linkGoogle(requestProof);
    expect(requestProof).toHaveBeenCalledWith({
      again: false,
      purpose: "social_link",
      support: false,
    });
    expect(harness.link.mock.calls).toEqual([
      [FIRST],
      [{ ...FIRST, reauthProof: "proof-1" }],
    ]);
    expect(outcome).toEqual({ status: "linked" });
    expect(result.current.state.links.google).toBe(true);
  });

  it("the member closes step 1 > cancelled, nothing said, one request", async () => {
    harness.link.mockRejectedValueOnce(
      new SocialLinkError("STEP_UP_REQUIRED", 400),
    );
    const { outcome } = await linkGoogle(vi.fn(async () => null));
    expect(outcome).toEqual({ status: "cancelled" });
    expect(harness.link).toHaveBeenCalledTimes(1);
  });

  it("the server says support > the sheet opens on support", async () => {
    harness.link.mockRejectedValueOnce(
      new SocialLinkError("SUPPORT_REQUIRED", 400),
    );
    const requestProof = vi.fn(async () => null);
    const { outcome } = await linkGoogle(requestProof);
    expect(requestProof).toHaveBeenCalledWith({
      again: false,
      purpose: "social_link",
      support: true,
    });
    expect(outcome).toEqual({ status: "cancelled" });
  });

  it("the proof is refused twice > two rounds, the second says again, then the words", async () => {
    harness.link.mockRejectedValue(
      new SocialLinkError("STEP_UP_REQUIRED", 400),
    );
    const requestProof = vi
      .fn()
      .mockResolvedValueOnce("proof-1")
      .mockResolvedValueOnce("proof-2");
    const { outcome } = await linkGoogle(requestProof);
    expect(requestProof).toHaveBeenCalledTimes(2);
    expect(requestProof).toHaveBeenLastCalledWith({
      again: true,
      purpose: "social_link",
      support: false,
    });
    expect(harness.link).toHaveBeenCalledTimes(3);
    expect(outcome).toEqual({ code: "STEP_UP_REQUIRED", status: "failed" });
  });

  it("a caller with no requester > the words, one request", async () => {
    harness.link.mockRejectedValueOnce(
      new SocialLinkError("STEP_UP_REQUIRED", 400),
    );
    const { outcome } = await linkGoogle();
    expect(outcome).toEqual({ code: "STEP_UP_REQUIRED", status: "failed" });
    expect(harness.link).toHaveBeenCalledTimes(1);
  });

  it("PIN: each round sends its own proof > the third add carries the second proof", async () => {
    harness.link.mockRejectedValue(
      new SocialLinkError("STEP_UP_REQUIRED", 400),
    );
    const requestProof = vi
      .fn()
      .mockResolvedValueOnce("proof-1")
      .mockResolvedValueOnce("proof-2");
    await linkGoogle(requestProof);
    expect(harness.link.mock.calls).toEqual([
      [FIRST],
      [{ ...FIRST, reauthProof: "proof-1" }],
      [{ ...FIRST, reauthProof: "proof-2" }],
    ]);
  });

  it("PIN: one Google token for the whole link > every round sends the same token", async () => {
    harness.link
      .mockRejectedValueOnce(new SocialLinkError("STEP_UP_REQUIRED", 400))
      .mockResolvedValueOnce(LINKED);
    await linkGoogle(vi.fn(async () => "proof-1"));
    expect(harness.token).toHaveBeenCalledTimes(1);
    expect(harness.link.mock.calls.map(([body]) => body.idToken)).toEqual([
      "google-id-token",
      "google-id-token",
    ]);
  });
});
