import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MobileSession } from "@mobile/auth/session";
import { useProfileInfoPhoneChange } from "@mobile/screens/guide/profileInfo/useProfileInfoPhoneChange";

/*
 * #3665 change phone on Personal Information: the hook that gives the sheet its
 * flow. The typed code of a change must reach Firebase with freshSignIn (the
 * code is the proof), and the hook has to pass that option through. The hook is
 * off for test data, for a session with no number, and with no session.
 */

const env = vi.hoisted(() => ({
  accountDataSource: "backend",
  apiUrl: "https://api.example",
}));
const stored = vi.hoisted(() => ({ session: null as unknown }));
const firebase = vi.hoisted(() => ({ confirmPhoneOtp: vi.fn() }));
const toast = vi.hoisted(() => ({ show: vi.fn() }));

vi.mock("@mobile/config/env", () => ({ getMobileEnv: () => env }));
vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({
    getSession: async () => stored.session,
    updateSessionIfAccessTokenMatches: async () => true,
  }),
}));
vi.mock("@mobile/auth/firebasePhoneAuth", () => ({
  confirmPhoneOtp: (...args: unknown[]) => firebase.confirmPhoneOtp(...args),
}));
vi.mock("@mobile/hooks/useToast", () => ({ useToast: () => toast }));
vi.mock("@mobile/i18n/useCopy", () => ({
  useCopy: () => (text: string) => text,
}));

const SESSION: MobileSession = {
  _id: "member-1",
  access_token: "backend-jwt",
  mobile: "+66812346789",
};

beforeEach(() => {
  env.accountDataSource = "backend";
  stored.session = SESSION;
  toast.show.mockClear();
  firebase.confirmPhoneOtp.mockReset();
  firebase.confirmPhoneOtp.mockResolvedValue({
    idToken: "typed-code-id-token",
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The server: GET /user/profile answers with `profile`, any other request with a proof. */
function stubApi(profile: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => ({
      json: async () =>
        url.endsWith("/user/profile") ? profile : { reauth_proof: "phone-proof-1" },
      ok: true,
      status: 200,
    })),
  );
}

describe("useProfileInfoPhoneChange (#3665)", () => {
  it("given a backend session with a number > then the code's sign-in reaches Firebase with freshSignIn", async () => {
    stubApi({ _id: "member-1", verified_phone_e164: "+66812346789" });
    const { result } = renderHook(() => useProfileInfoPhoneChange(SESSION));
    const actions = result.current;
    if (!actions)
      throw new Error("the hook should be on for a backend session");
    const sendSms = vi.fn(async () => ({
      confirm: vi.fn(),
      verificationId: "vid-1",
    }));
    const flow = actions.start(sendSms);

    await expect(flow.sendCurrentCode()).resolves.toEqual({ ok: true });
    await expect(flow.confirmCurrentCode("123456")).resolves.toEqual({
      ok: true,
    });
    expect(firebase.confirmPhoneOtp).toHaveBeenCalledWith(
      expect.objectContaining({ verificationId: "vid-1" }),
      "123456",
      { freshSignIn: true },
    );
  });

  it("given the account's number changed on another device > then the flow refreshes the stored session, and onRefreshed shows the line", async () => {
    stubApi({ _id: "member-1", verified_phone_e164: "+66634129852" });
    const { result } = renderHook(() => useProfileInfoPhoneChange(SESSION));
    const actions = result.current;
    if (!actions)
      throw new Error("the hook should be on for a backend session");

    await expect(
      actions.start(vi.fn()).sendCurrentCode(),
    ).resolves.toMatchObject({ ok: false, refreshed: true });

    actions.onRefreshed();
    expect(toast.show).toHaveBeenCalledWith(
      "Your account's phone number was changed since you signed in on this device. This page now shows the current one. Check it, then try again.",
    );
  });

  it("given test data (not the backend) > then the hook is null, so no Change button", () => {
    env.accountDataSource = "test";
    const { result } = renderHook(() => useProfileInfoPhoneChange(SESSION));
    expect(result.current).toBeNull();
  });

  it("given a session with no number > then the hook is null", () => {
    const { result } = renderHook(() =>
      useProfileInfoPhoneChange({
        _id: "member-1",
        access_token: "backend-jwt",
      }),
    );
    expect(result.current).toBeNull();
  });

  it("given no session > then the hook is null", () => {
    const { result } = renderHook(() => useProfileInfoPhoneChange(null));
    expect(result.current).toBeNull();
  });
});
