import { createElement, type ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// CustomerDesktopHeader -> locale control pulls in expo-localization (-> expo-modules-core),
// which reaches for a native `expo` global absent under happy-dom. Device locale is not under
// test, so stub it at the seam (same pattern as customer-auth.render.test.tsx).
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

// Neutralize navigation so the OTP "Next" press is a deterministic no-op (we assert on the
// session write, not on routing). The tree uses Link, useRouter, and usePathname.
const routerPush = vi.fn();
const routerReplace = vi.fn();
vi.mock("expo-router", () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  useRouter: () => ({
    push: routerPush,
    replace: routerReplace,
    back: vi.fn(),
    navigate: vi.fn(),
  }),
  usePathname: () => "/login",
  useLocalSearchParams: () => ({}),
}));

import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";
import { mobileSessionStorageKey } from "@mobile/auth/session";
import { haptics } from "@mobile/lib/haptics";

function readStoredSession(): Record<string, unknown> | null {
  const raw = window.localStorage.getItem(mobileSessionStorageKey);
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
}

function requestDemoOtp() {
  // Phase 1: phone → OTP. Mirrors the existing render harness.
  // /login phone is the create-account path — age attestation is required.
  fireEvent.change(screen.getByPlaceholderText("Phone Number"), {
    target: { value: "0812346789" },
  });
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: "I have read and understand Privacy Notice and Terms of Service",
    }),
  );
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: "I confirm I am at least 20 years of age and have legal capacity to enter into a binding contract under Thai law.",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

function signInWithDemoOtp() {
  requestDemoOtp();

  // Phase 2: enter the demo OTP (123456) and submit.
  fireEvent.change(screen.getByLabelText("Verification code"), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
}

describe("CustomerAuthScreen — phone-OTP sign-in persists a session", () => {
  beforeEach(() => {
    window.localStorage.clear();
    routerPush.mockClear();
    routerReplace.mockClear();
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it("sign in > given the valid demo OTP 123456 > then a session with an access_token is written", async () => {
    render(createElement(CustomerAuthScreen, { mode: "login" }));

    signInWithDemoOtp();

    // The auth guard treats a session with a truthy access_token as signed-in. Without this
    // write the app stays on the login screen even though the user "signed in".
    await waitFor(() => {
      expect(readStoredSession()?.access_token).toBeTruthy();
    });
  });

  it("sign in > given the valid demo OTP 123456 > then navigation to the post-login step happens after the session is written", async () => {
    render(createElement(CustomerAuthScreen, { mode: "login" }));

    signInWithDemoOtp();

    await waitFor(() => {
      expect(readStoredSession()?.access_token).toBeTruthy();
    });
    // Navigation is the last step of a verified sign-in.
    expect(routerReplace).toHaveBeenCalledWith("/");
  });
});

describe("CustomerAuthScreen — OTP haptics (haptic language, 2026-10-24)", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("typing the code > each digit is silent > and a wrong full code plays one failure", () => {
    const moment = vi.spyOn(haptics, "moment").mockResolvedValue();
    render(createElement(CustomerAuthScreen, { mode: "login" }));
    requestDemoOtp();
    moment.mockClear();

    const field = screen.getByLabelText("Verification code");
    for (const typed of ["1", "11", "111", "1111", "11111"]) {
      fireEvent.change(field, { target: { value: typed } });
    }
    // The system one-time-code field is silent while typing; so is this one.
    expect(moment).not.toHaveBeenCalled();

    fireEvent.change(field, { target: { value: "111111" } });
    expect(moment.mock.calls).toEqual([["failure"]]);
  });

  it("the right code > signs in with one success, and the digits typed on the way add nothing", async () => {
    const moment = vi.spyOn(haptics, "moment").mockResolvedValue();
    render(createElement(CustomerAuthScreen, { mode: "login" }));
    requestDemoOtp();
    moment.mockClear();

    const field = screen.getByLabelText("Verification code");
    for (const typed of ["1", "12", "123", "1234", "12345", "123456"]) {
      fireEvent.change(field, { target: { value: typed } });
    }
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    await waitFor(() => {
      expect(readStoredSession()?.access_token).toBeTruthy();
    });
    expect(moment.mock.calls).toEqual([["success"]]);
  });
});
