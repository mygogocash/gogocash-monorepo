import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// The screen renders CustomerDesktopHeader -> CustomerLocaleRegionControl ->
// LocaleProvider, which imports expo-localization. expo-localization pulls in
// expo-modules-core, which reaches for the native `expo`/`__DEV__` globals that
// do not exist under happy-dom. Device locale detection is not the behavior
// under test here, so mock the third-party module at the seam (same pattern as
// locale-hydration.render.test.tsx).
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { CustomerMyCashbackSignInScreen } from "@mobile/screens/CustomerMyCashbackSignInScreen";

// Wave B (B1) UX-adoption coverage for the MyCashback link/sign-in FORM screen.
// Unlike the source-string parity suite this MOUNTS the screen (react-native ->
// react-native-web, happy-dom) and asserts the Wave A foundations were adopted:
//  - KeyboardAwareScreen wraps the credential/OTP inputs so the soft keyboard
//    never covers the focused field (the main fix for this screen).
//  - the saveLanded haptic moment fires on a correct OTP (link succeeds),
//    saveFailed on a wrong OTP — verified via a source assertion (haptics are a
//    fire-and-forget side effect with no rendered output to query).
// Skeleton / RefreshControl are intentionally NOT applied: this is a form, not a
// data-backed list.

const src = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../screens/CustomerMyCashbackSignInScreen.tsx"),
  "utf8"
);

describe("CustomerMyCashbackSignInScreen (render)", () => {
  it("mounts the method step without throwing", () => {
    expect(() => render(createElement(CustomerMyCashbackSignInScreen))).not.toThrow();
  });

  it("renders the real method-step copy and the phone/email radio + Next control", () => {
    render(createElement(CustomerMyCashbackSignInScreen));
    expect(screen.getByText("Select Your Preferred Linking Method")).toBeTruthy();
    expect(screen.getByText("Phone Number")).toBeTruthy();
    expect(screen.getByText("Email")).toBeTruthy();
    expect(screen.getByText("Next")).toBeTruthy();
  });

  it("#1057 > keeps Next disabled for a Thai number that is too short after E.164 normalization", () => {
    render(createElement(CustomerMyCashbackSignInScreen));
    fireEvent.change(screen.getByPlaceholderText("Phone Number"), {
      target: { value: "081234678" },
    });
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "I consent to share my MyCashBack information. Privacy Notice",
      }),
    );

    expect(
      screen.getByRole("button", { name: "Next" }).getAttribute("aria-disabled"),
    ).toBe("true");
  });
});

describe("CustomerMyCashbackSignInScreen — Wave A adoption (source)", () => {
  it("wraps the input area in KeyboardAwareScreen", () => {
    expect(src).toContain("KeyboardAwareScreen");
    expect(src).toContain('from "@mobile/components/KeyboardAwareScreen"');
  });

  it("plays saveLanded on a successful link and saveFailed on a failed code, through the policy table", () => {
    expect(src).toContain('from "@mobile/lib/hapticMoment"');
    expect(src).not.toContain('from "@mobile/lib/haptics"');
    expect(src).toContain('playHaptic("saveLanded")');
    expect(src).toContain('playHaptic("saveFailed")');
  });

  it("themes the linking form for dark mode (field surfaces, faded placeholders, themed hero band)", () => {
    expect(src).toContain("isDesktop ? colors.card : colors.background");
    expect(src).toContain("placeholderTextColor={colors.placeholder}");
    expect(src).toContain("backgroundColor: colors.field");
    expect(src).toContain('pickThemed(colors, colors.primaryDark, colors.link)');
    expect(src).toContain('pickThemed(colors, "#ECECEC", colors.fieldMuted)');
  });
});
