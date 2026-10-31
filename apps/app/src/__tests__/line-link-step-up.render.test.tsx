import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #4417 s3d-2: the Profile LINE link when LINE answers inside the page (in
 * LINE's own browser, or with LIFF already signed in). While a server switch
 * is on, the link asks "confirm it's you" for line_link, then sends the same
 * LIFF token again with the proof: the server checks the token with LINE on
 * every try and never burns it. Two proof rounds at most. The return from a
 * LINE redirect is in customer-line-auth-callback.render.test.tsx.
 */

const harness = vi.hoisted(() => ({
  link: vi.fn(),
  liff: vi.fn(),
  session: { _id: "member-1", access_token: "backend-token" },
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
vi.mock("@mobile/auth/lineLogin", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@mobile/auth/lineLogin")>();
  return {
    ...original,
    buildLineLinkCallbackUrl: () =>
      "https://app.test/auth/line-callback?callbackUrl=%2Fprofile%2Finfo&intent=link",
    requestLineLogin: harness.liff,
  };
});
vi.mock("@mobile/auth/socialLinkClient", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@mobile/auth/socialLinkClient")>();
  return {
    ...original,
    fetchSocialLinkState: vi.fn(),
    linkLineAccount: harness.link,
  };
});

import { useSocialLinks } from "@mobile/account/useSocialLinks";
import {
  LINE_LINK_OWNER_SCOPE_KEY,
  LineLoginRedirectStartedError,
} from "@mobile/auth/lineLogin";
import { SocialLinkError } from "@mobile/auth/socialLinkClient";

const LINKED = {
  canUnlink: { facebook: false, google: false, line: true, telegram: false },
  links: { facebook: false, google: false, line: true, telegram: false },
};

/** Today's request: the LIFF token in its own header, the LINE user id in the body. */
const FIRST = {
  apiUrl: "https://api.test",
  backendAccessToken: "backend-token",
  idLine: "U123",
  lineAccessToken: "line-access-token",
};

const asked = () => new SocialLinkError("STEP_UP_REQUIRED", 400);

/** The non-secret owner mark a LINE redirect carries back to the return page. */
const ownerMark = () =>
  window.sessionStorage.getItem(LINE_LINK_OWNER_SCOPE_KEY);

/** Every key and value in this page's web storage, as one string. */
function storedText(): string {
  const parts: string[] = [];
  for (const storage of [window.localStorage, window.sessionStorage]) {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index) ?? "";
      parts.push(key, storage.getItem(key) ?? "");
    }
  }
  return parts.join("\n");
}

async function linkLine(options?: Parameters<typeof useSocialLinks>[0]) {
  const { result } = renderHook(() => useSocialLinks(options));
  let outcome: unknown;
  await act(async () => {
    outcome = await result.current.link("line");
  });
  return { outcome, result };
}

describe("Profile LINE link in the page and step 1 (#4417 s3d-2)", () => {
  beforeEach(() => {
    harness.link.mockReset();
    harness.liff.mockReset();
    harness.liff.mockResolvedValue({
      accessToken: "line-access-token",
      profile: { displayName: "Somchai", userId: "U123" },
    });
    harness.session = { _id: "member-1", access_token: "backend-token" };
    window.sessionStorage.clear();
  });

  it("PIN: the server links at once (switches off) > one LINE sign-in, no step 1, today's request, the owner mark cleared", async () => {
    harness.link.mockResolvedValueOnce(LINKED);
    const requestProof = vi.fn(async () => "never");
    const { outcome, result } = await linkLine({ requestProof });
    expect(outcome).toEqual({ status: "linked" });
    expect(requestProof).not.toHaveBeenCalled();
    expect(harness.liff).toHaveBeenCalledTimes(1);
    expect(harness.link.mock.calls).toEqual([[FIRST]]);
    expect(result.current.state.links.line).toBe(true);
    expect(ownerMark()).toBeNull();
  });

  it("the server asks > step 1 for line_link, then the same LIFF token again with the proof", async () => {
    harness.link.mockRejectedValueOnce(asked()).mockResolvedValueOnce(LINKED);
    const requestProof = vi.fn(async () => "proof-1");
    const { outcome, result } = await linkLine({ requestProof });
    expect(requestProof.mock.calls).toEqual([
      [{ again: false, purpose: "line_link", support: false }],
    ]);
    expect(harness.liff).toHaveBeenCalledTimes(1);
    expect(harness.link.mock.calls).toEqual([
      [FIRST],
      [{ ...FIRST, reauthProof: "proof-1" }],
    ]);
    expect(outcome).toEqual({ status: "linked" });
    expect(result.current.state.links.line).toBe(true);
    expect(ownerMark()).toBeNull();
    // Neither the proof nor the LIFF token is kept on the device.
    expect(storedText()).not.toContain("proof-1");
    expect(storedText()).not.toContain("line-access-token");
  });

  it("the member closes step 1 > cancelled, one request, the owner mark cleared", async () => {
    harness.link.mockRejectedValueOnce(asked());
    const { outcome } = await linkLine({
      requestProof: vi.fn(async () => null),
    });
    expect(outcome).toEqual({ status: "cancelled" });
    expect(harness.link).toHaveBeenCalledTimes(1);
    expect(ownerMark()).toBeNull();
  });

  it("the server says support > the sheet opens on support for line_link", async () => {
    harness.link.mockRejectedValueOnce(
      new SocialLinkError("SUPPORT_REQUIRED", 400),
    );
    const requestProof = vi.fn(async () => null);
    const { outcome } = await linkLine({ requestProof });
    expect(requestProof.mock.calls).toEqual([
      [{ again: false, purpose: "line_link", support: true }],
    ]);
    expect(outcome).toEqual({ status: "cancelled" });
  });

  it("the proof is refused twice > two rounds, the second says again, then the words", async () => {
    harness.link.mockRejectedValue(asked());
    const requestProof = vi
      .fn()
      .mockResolvedValueOnce("proof-1")
      .mockResolvedValueOnce("proof-2");
    const { outcome } = await linkLine({ requestProof });
    expect(requestProof).toHaveBeenCalledTimes(2);
    expect(requestProof).toHaveBeenLastCalledWith({
      again: true,
      purpose: "line_link",
      support: false,
    });
    expect(harness.link.mock.calls.map(([body]) => body.reauthProof)).toEqual([
      undefined,
      "proof-1",
      "proof-2",
    ]);
    expect(harness.liff).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({ code: "STEP_UP_REQUIRED", status: "failed" });
    expect(ownerMark()).toBeNull();
  });

  it("the account changes during step 1 > the session words, and the proof is never sent", async () => {
    harness.link.mockRejectedValueOnce(asked());
    const requestProof = vi.fn(async () => {
      harness.session = { _id: "member-2", access_token: "backend-token-2" };
      return "proof-1";
    });
    const { outcome } = await linkLine({ requestProof });
    expect(outcome).toEqual({
      code: "SESSION_REAUTH_REQUIRED",
      status: "failed",
    });
    expect(harness.link).toHaveBeenCalledTimes(1);
    expect(ownerMark()).toBeNull();
  });

  it("PIN: a page without the requester > the words, one request, no step 1", async () => {
    harness.link.mockRejectedValueOnce(asked());
    const { outcome } = await linkLine();
    expect(outcome).toEqual({ code: "STEP_UP_REQUIRED", status: "failed" });
    expect(harness.link).toHaveBeenCalledTimes(1);
    expect(ownerMark()).toBeNull();
  });

  it("PIN: a refusal that is not step 1 > its own words, no step 1", async () => {
    harness.link.mockRejectedValueOnce(
      new SocialLinkError("IDENTITY_TAKEN", 409),
    );
    const requestProof = vi.fn(async () => "proof-1");
    const { outcome } = await linkLine({ requestProof });
    expect(outcome).toEqual({ code: "IDENTITY_TAKEN", status: "failed" });
    expect(requestProof).not.toHaveBeenCalled();
    expect(ownerMark()).toBeNull();
  });

  it("PIN: LINE starts its redirect > redirecting, no request, and the owner mark stays for the return page", async () => {
    harness.liff.mockRejectedValueOnce(new LineLoginRedirectStartedError());
    const requestProof = vi.fn(async () => "proof-1");
    const { outcome } = await linkLine({ requestProof });
    expect(outcome).toEqual({ status: "redirecting" });
    expect(harness.link).not.toHaveBeenCalled();
    expect(requestProof).not.toHaveBeenCalled();
    expect(ownerMark()).toBe("member-1");
  });
});
