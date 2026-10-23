import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// CustomerDesktopHeader -> CustomerLocaleRegionControl -> i18n/LocaleProvider pulls in
// expo-localization (-> expo-modules-core), which reaches for the native `expo` global
// that does not exist under happy-dom (`__DEV__ is not defined`). Device locale is not
// the behavior under test, so mock the module at the seam — the same pattern the
// locale-hydration render test uses.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";

// Wave B (B1) per-screen UX adoption for the phone + OTP sign-in screen. This is the
// RENDER suite: it MOUNTS the screen (react-native -> react-native-web, happy-dom) to
// prove the form still renders after wrapping, AND reads the screen source to assert a
// behavior/source signal for each applied Wave A foundation (KeyboardAwareScreen,
// haptics on the OTP/sign-in path, hitSlop on small icon/text-only buttons, and a
// useReducedMotion gate on the screen-local Animated timelines). Skeleton/RefreshControl
// are intentionally NOT adopted here — this is a form screen, not a data list.
const authSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../screens/CustomerAuthScreen.tsx",
  ),
  "utf8",
);

const LINE_UA =
  "Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36 Line/15.2.0";
const CHROME_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";

function stubUserAgent(value: string) {
  Object.defineProperty(window.navigator, "userAgent", {
    configurable: true,
    value,
  });
}

afterEach(() => {
  vi.useRealTimers();
  stubUserAgent(CHROME_UA);
});

describe("CustomerAuthScreen (render)", () => {
  it("mounts the login form without throwing", () => {
    expect(() =>
      render(createElement(CustomerAuthScreen, { mode: "login" })),
    ).not.toThrow();
    // Title appears as the brand heading + the primary action label.
    expect(screen.getAllByText("Sign in").length).toBeGreaterThan(0);
  });

  it("login in LINE in-app browser > then tells members to link a phone first", () => {
    stubUserAgent(LINE_UA);
    render(createElement(CustomerAuthScreen, { mode: "login" }));
    expect(screen.getByTestId("line-app-login-notice")).toBeTruthy();
    expect(screen.getByText("Shopping with us on LINE?")).toBeTruthy();
  });

  it("register in LINE in-app browser > then still tells members to link a phone first", () => {
    stubUserAgent(LINE_UA);
    render(createElement(CustomerAuthScreen, { mode: "register" }));
    expect(screen.getByTestId("line-app-login-notice")).toBeTruthy();
  });

  it("login in desktop Chrome > then hides the LINE duplicate-account notice (#2133)", () => {
    stubUserAgent(CHROME_UA);
    render(createElement(CustomerAuthScreen, { mode: "login" }));
    expect(screen.queryByTestId("line-app-login-notice")).toBeNull();
  });

  it("mounts the register form without throwing", () => {
    expect(() =>
      render(createElement(CustomerAuthScreen, { mode: "register" })),
    ).not.toThrow();
    expect(screen.getAllByText("Sign up").length).toBeGreaterThan(0);
  });

  it("renders the phone field so the keyboard-avoidance wrapper has a focusable target", () => {
    render(createElement(CustomerAuthScreen, { mode: "login" }));
    // webAuthPage.phonePlaceholder is the phone TextInput's accessibilityLabel + placeholder.
    expect(
      screen.getAllByPlaceholderText("Phone Number").length,
    ).toBeGreaterThan(0);
  });

  it("counts down the OTP resend timer after phone sign-in", () => {
    vi.useFakeTimers();
    render(createElement(CustomerAuthScreen, { mode: "login" }));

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

    expect(screen.getByText("00:59")).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(screen.getByText("00:58")).toBeTruthy();
  });
});

describe("CustomerAuthScreen — Wave B foundations adopted (source signals)", () => {
  it("wraps the form in KeyboardAwareScreen so the keyboard never covers the focused field", () => {
    expect(authSource).toContain(
      'from "@mobile/components/KeyboardAwareScreen"',
    );
    expect(authSource).toContain("<KeyboardAwareScreen");
  });

  it("plays saveLanded on verified OTP sign-in + saveFailed on an invalid code, through the policy table", () => {
    expect(authSource).toContain('from "@mobile/lib/hapticMoment"');
    expect(authSource).not.toContain('from "@mobile/lib/haptics"');
    expect(authSource).toContain('playHaptic("saveLanded")');
    expect(authSource).toContain('playHaptic("saveFailed")');
    // A live code that is not 6 digits is refused on the device before Firebase
    // is asked, so it is silent (haptic language, 2026-10-22).
    expect(authSource).not.toMatch(/code\.length !== 6\) \{\s*setOtpFailure\("code"\);\s*playHaptic\(/);
    // Each digit typed is silent too (2026-10-24); customer-auth-signin.render.test.tsx drives it.
  });

  it("gates the screen-local Animated timelines behind useReducedMotion", () => {
    expect(authSource).toContain('from "@mobile/hooks/useReducedMotion"');
    expect(authSource).toContain("useReducedMotion(");
  });

  it("gives the text-only resend + change-number buttons a hitSlop so the tap target reaches 44px", () => {
    // Both are text-only MotionPressables shorter than 44px; hitSlop expands the tappable area.
    const hitSlopCount = (authSource.match(/hitSlop=\{/g) ?? []).length;
    expect(hitSlopCount).toBeGreaterThanOrEqual(2);
  });
});
