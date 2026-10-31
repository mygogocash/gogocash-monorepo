import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MobileSession } from "@mobile/auth/session";
import { haptics } from "@mobile/lib/haptics";
import { useProfileInfoEmailChange } from "@mobile/screens/guide/profileInfo/useProfileInfoEmailChange";

/*
 * #3664 change email on Personal Information: the hook that gives the sheet its
 * actions. It is off for test data, with no email on the device, and with no
 * signed-in session. Its flow reads the stored session before every request.
 */

const env = vi.hoisted(() => ({
  accountDataSource: "backend",
  apiUrl: "https://api.example",
}));
const stored = vi.hoisted(() => ({ session: null as unknown }));
const toastShow = vi.hoisted(() => vi.fn());
const emailPassword = vi.hoisted(() => ({
  registerWithEmail: vi.fn(),
  signInWithEmail: vi.fn(),
}));

vi.mock("@mobile/config/env", () => ({ getMobileEnv: () => env }));
vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({
    getSession: async () => stored.session,
    updateSessionIfAccessTokenMatches: async () => true,
  }),
}));
vi.mock("@mobile/auth/emailPasswordAuth", () => ({
  registerWithEmail: (...args: unknown[]) =>
    emailPassword.registerWithEmail(...args),
  signInWithEmail: (...args: unknown[]) => emailPassword.signInWithEmail(...args),
}));
vi.mock("@mobile/hooks/useToast", () => ({
  useToast: () => ({ show: toastShow }),
}));
vi.mock("@mobile/i18n/useCopy", () => ({
  useCopy: () => (text: string) => text,
}));

const SESSION: MobileSession = {
  _id: "member-1",
  access_token: "backend-jwt",
  email: " Somchai@Example.com ",
  provider: "google.com",
};
const OTHER: MobileSession = { _id: "member-2", access_token: "other-jwt" };
const REFRESHED =
  "Your account's email was changed since you signed in on this device. This page now shows the current one. Check it, then try again.";

beforeEach(() => {
  env.accountDataSource = "backend";
  stored.session = SESSION;
  toastShow.mockReset();
  emailPassword.registerWithEmail.mockReset();
  emailPassword.signInWithEmail.mockReset();
  vi.spyOn(haptics, "moment").mockResolvedValue();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("useProfileInfoEmailChange (#3664)", () => {
  it("given a Google account with an email > then the device email is lowercased and the password option is off", () => {
    const { result } = renderHook(() => useProfileInfoEmailChange(SESSION));
    const actions = result.current;
    if (!actions) throw new Error("the hook should be on for a backend session");

    expect(actions.currentEmail).toBe("somchai@example.com");
    expect(actions.canUsePassword).toBe(false);
  });

  it("given a password account, or one with an email password flag > then the password option is on", () => {
    for (const extra of [
      { provider: "password" },
      { has_email_password: true },
    ]) {
      const { result } = renderHook(() =>
        useProfileInfoEmailChange({ ...SESSION, ...extra }),
      );
      expect(result.current?.canUsePassword).toBe(true);
    }
  });

  it("given the flow's first step > then the code request goes to request-otp with the lowercased email", async () => {
    const fetchMock = vi.fn(async () => ({
      json: async () => ({}),
      ok: true,
      status: 201,
    }));
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useProfileInfoEmailChange(SESSION));
    const actions = result.current;
    if (!actions) throw new Error("the hook should be on for a backend session");

    await expect(actions.start().sendCurrentCode()).resolves.toEqual({
      ok: true,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example/auth/email/request-otp",
      expect.objectContaining({
        body: JSON.stringify({ email: "somchai@example.com" }),
        method: "POST",
      }),
    );
  });

  it("given the stored session is another account's > then the password step is refused with no Firebase or network call", async () => {
    stored.session = OTHER;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useProfileInfoEmailChange(SESSION));
    const actions = result.current;
    if (!actions) throw new Error("the hook should be on for a backend session");

    await expect(actions.start().confirmWithPassword("secret12")).resolves.toEqual({
      backTo: null,
      message:
        "Your sign-in session expired. Sign in again, then change your email.",
      ok: false,
    });
    expect(emailPassword.signInWithEmail).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("given a change that landed > then the toast says the email is changed", () => {
    const { result } = renderHook(() => useProfileInfoEmailChange(SESSION));
    result.current?.onChanged();
    expect(toastShow).toHaveBeenCalledWith("Your email is changed");
  });

  it("given the account's email changed since sign-in > then the toast says so", () => {
    const { result } = renderHook(() => useProfileInfoEmailChange(SESSION));
    result.current?.onRefreshed();
    expect(toastShow).toHaveBeenCalledWith(REFRESHED);
  });

  it("given test data (not the backend) > then the hook is null, so no Change button", () => {
    env.accountDataSource = "test";
    const { result } = renderHook(() => useProfileInfoEmailChange(SESSION));
    expect(result.current).toBeNull();
  });

  it("given a session with no email, no token, or no session > then the hook is null", () => {
    for (const session of [
      { _id: "member-1", access_token: "backend-jwt" },
      { _id: "member-1", email: "somchai@example.com" },
      null,
    ]) {
      const { result } = renderHook(() => useProfileInfoEmailChange(session));
      expect(result.current).toBeNull();
    }
  });
});
