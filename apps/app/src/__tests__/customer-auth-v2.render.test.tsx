import { createElement } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Same seam as customer-auth.render.test.tsx: LocaleProvider pulls in
// expo-localization, which needs the native `expo` global happy-dom lacks.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

// happy-dom reports no layout width, so the viewport is driven here: a phone
// by default (the v2 gate is mobile/tablet only), desktop where a case says so.
const viewport = { width: 390 };
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: viewport.width }),
  };
});

vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: vi.fn(() => false),
}));

// The harness's reanimated stub has no useAnimatedProps; the OTP countdown
// ring animates an Svg prop. Same semantics as the stub's useAnimatedStyle.
vi.mock("react-native-reanimated", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useAnimatedProps: (factory: () => unknown) => factory(),
}));

import { resetPendingAgeAttestationForTests } from "@mobile/auth/pendingAgeAttestation";
import {
  resetPendingLineAuthErrorForTests,
  setPendingLineAuthError,
} from "@mobile/auth/pendingLineAuthError";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { webAuthPage } from "@mobile/design/webDesignParity";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";

/*
 * v2 (Gojek-pattern) sign-in, mounted through the real CustomerAuthScreen.
 *
 * The v2 view is presentation only: CustomerAuthScreen keeps every rule and
 * handler and hands the view a view model. So these tests drive the SAME
 * steps as the legacy render suite (type a number, tick both consent boxes,
 * press Sign in) and assert the v2 surface reflects the screen's existing
 * state: the enable rule, consent rows, providers, banners and the code step.
 */

const PRIVACY_LABEL = "I have read and understand Privacy Notice and Terms of Service";
const AGE_LABEL = webAuthPage.ageAttestationLabel;
const LINE_UA =
  "Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/140 Mobile Safari/537.36 Line/15.2.0";
const CHROME_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";
const PHONE_WIDTH = 390;
const DESKTOP_WIDTH = 1280;

function stubUserAgent(value: string) {
  Object.defineProperty(window.navigator, "userAgent", {
    configurable: true,
    value,
  });
}

function renderV2(mode: "login" | "register" = "login") {
  return render(createElement(CustomerAuthScreen, { mode, presentation: "v2" }));
}

function isDisabled(element: HTMLElement): boolean {
  return element.getAttribute("aria-disabled") === "true";
}

function fillValidPhoneAndConsent() {
  fireEvent.change(screen.getByRole("textbox", { name: "Phone Number" }), {
    target: { value: "0812346789" },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: PRIVACY_LABEL }));
  fireEvent.click(screen.getByRole("checkbox", { name: AGE_LABEL }));
}

beforeEach(() => {
  viewport.width = PHONE_WIDTH;
  resetSessionEntrances();
  resetPendingAgeAttestationForTests();
  resetPendingLineAuthErrorForTests();
  vi.mocked(useReducedMotion).mockReturnValue(false);
  stubUserAgent(CHROME_UA);
});

afterEach(() => {
  vi.useRealTimers();
  resetPendingAgeAttestationForTests();
  resetPendingLineAuthErrorForTests();
  window.localStorage.clear();
  window.sessionStorage.clear();
  stubUserAgent(CHROME_UA);
});

describe("CustomerAuthScreen v2 presentation (render)", () => {
  it("login > renders the hero, the form landmark and the phone field on first paint", () => {
    renderV2("login");

    expect(screen.getByTestId("login-screen")).toBeTruthy();
    expect(screen.getByTestId("auth-v2-hero")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Welcome to GoGoCash!" })).toBeTruthy();
    // e2e lock: the subtitle stays visible on the v2 page.
    expect(screen.getByText("Get started earning cashback")).toBeTruthy();
    expect(screen.getByTestId("auth-card").getAttribute("aria-label")).toBe("Sign in form");
    expect(screen.getByRole("textbox", { name: "Phone Number" })).toBeTruthy();
    expect(screen.getByText("By GoGo")).toBeTruthy();
  });

  it("login > Sign in stays disabled until a valid number and both consents, like legacy", () => {
    renderV2("login");
    const signIn = screen.getByRole("button", { name: "Sign in" });
    expect(isDisabled(signIn)).toBe(true);

    fillValidPhoneAndConsent();

    expect(isDisabled(screen.getByRole("button", { name: "Sign in" }))).toBe(false);
  });

  it("login > keeps the consent rows, their names, test IDs and legal links", () => {
    renderV2("login");

    const privacy = screen.getByRole("checkbox", { name: PRIVACY_LABEL });
    const age = screen.getByRole("checkbox", { name: AGE_LABEL });
    expect(privacy.getAttribute("aria-checked")).toBe("false");
    expect(age.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("legal-consent-row")).toBeTruthy();
    expect(screen.getByTestId("age-attestation-row")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Privacy Notice" }).getAttribute("href")).toBe(
      "/privacy-notice",
    );
    expect(screen.getByRole("link", { name: "Terms of Service" }).getAttribute("href")).toBe(
      "/terms-of-service",
    );

    fireEvent.click(privacy);
    fireEvent.click(age);

    expect(
      screen.getByRole("checkbox", { name: PRIVACY_LABEL }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(screen.getByRole("checkbox", { name: AGE_LABEL }).getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("login > lists the resolved providers in order as full-width 'Continue with' pills", () => {
    renderV2("login");

    const list = screen.getByTestId("auth-v2-provider-list");
    expect(within(list).getByText("Other ways to sign in")).toBeTruthy();
    const names = within(list)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"));
    // Fixture data source on web: the screen resolves the full registry.
    expect(names).toEqual(
      webAuthPage.socialProviders.map((provider) =>
        provider.id === "wallet" ? provider.label : `Continue with ${provider.label}`,
      ),
    );
  });

  it("login > shows a parked provider failure until it is dismissed", () => {
    setPendingLineAuthError({
      body: "Return to sign in and try LINE again.",
      kind: "session-expired",
      title: "LINE sign-in expired",
    });

    renderV2("login");

    const banner = screen.getByTestId("auth-provider-error-banner");
    expect(banner.getAttribute("role")).toBe("alert");
    expect(screen.getByText("LINE sign-in expired")).toBeTruthy();
    expect(screen.getByText("Return to sign in and try LINE again.")).toBeTruthy();

    const dismiss = screen.getByTestId("auth-provider-error-dismiss");
    expect(dismiss.getAttribute("aria-label")).toBe("Close");
    fireEvent.click(dismiss);

    expect(screen.queryByTestId("auth-provider-error-banner")).toBeNull();
  });

  it("login in the LINE in-app browser > shows the link-a-phone notice", () => {
    stubUserAgent(LINE_UA);
    renderV2("login");

    expect(screen.getByTestId("line-app-login-notice")).toBeTruthy();
    expect(screen.getByText("Shopping with us on LINE?")).toBeTruthy();
  });

  it("login > after a successful send > shows the code step with a masked number and countdown", () => {
    vi.useFakeTimers();
    renderV2("login");
    fillValidPhoneAndConsent();

    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(screen.getByRole("textbox", { name: "Verification code" })).toBeTruthy();
    expect(screen.getByText(/^Sent by SMS to \+66 \*+6789$/)).toBeTruthy();
    // Masked only: the typed digits never render in full.
    expect(document.body.textContent ?? "").not.toContain("812346789");
    expect(screen.getByText("Resend code in 00:59")).toBeTruthy();
    // One question per screen: no hero and no provider pills on the code step.
    expect(screen.queryByTestId("auth-v2-provider-list")).toBeNull();
    expect(screen.queryByTestId("auth-v2-hero")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(screen.getByText("Resend code in 00:58")).toBeTruthy();
  });

  it("login > Use email instead opens the email step and keeps the providers", () => {
    renderV2("login");

    fireEvent.click(screen.getByRole("button", { name: "Use email instead" }));

    expect(screen.getByRole("textbox", { name: "Email address" })).toBeTruthy();
    expect(screen.getByTestId("auth-v2-provider-list")).toBeTruthy();
    expect(screen.queryByTestId("auth-v2-hero")).toBeNull();
  });

  it("register > renders the sign-up surface with its back-link to login", () => {
    renderV2("register");

    expect(screen.getByTestId("register-screen")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Join GoGoCash" })).toBeTruthy();
    expect(screen.getByTestId("auth-card").getAttribute("aria-label")).toBe("Sign up form");
    expect(screen.getByRole("button", { name: "Sign up" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Already have an account" }).getAttribute("href")).toBe(
      "/login",
    );
  });

  it("without the presentation prop > renders the legacy screen", () => {
    render(createElement(CustomerAuthScreen, { mode: "login" }));

    expect(screen.getByTestId("login-screen")).toBeTruthy();
    expect(screen.getByTestId("auth-card")).toBeTruthy();
    expect(screen.queryByTestId("auth-v2-hero")).toBeNull();
    expect(screen.queryByTestId("auth-v2-provider-list")).toBeNull();
  });

  it("on a desktop viewport > stays on the legacy screen even when v2 is requested", () => {
    viewport.width = DESKTOP_WIDTH;
    renderV2("login");

    expect(screen.getByTestId("login-screen")).toBeTruthy();
    expect(screen.getByTestId("auth-card")).toBeTruthy();
    expect(screen.queryByTestId("auth-v2-hero")).toBeNull();
  });

  it("under Reduce Motion > renders and moves to the code step without crashing", () => {
    vi.mocked(useReducedMotion).mockReturnValue(true);
    renderV2("login");

    expect(screen.getByTestId("auth-v2-hero")).toBeTruthy();
    fillValidPhoneAndConsent();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(screen.getByRole("textbox", { name: "Verification code" })).toBeTruthy();
  });
});
