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
vi.mock("@mobile/hooks/useToast", () => ({
  useToast: () => ({ show: vi.fn() }),
}));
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
  firebase.confirmPhoneOtp.mockReset();
  firebase.confirmPhoneOtp.mockResolvedValue({
    idToken: "typed-code-id-token",
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useProfileInfoPhoneChange (#3665)", () => {
  it("given a backend session with a number > then the code's sign-in reaches Firebase with freshSignIn", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        json: async () => ({ reauth_proof: "phone-proof-1" }),
        ok: true,
        status: 201,
      })),
    );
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
