import { createElement, type ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Welcome & Get started, Builder B: the merged "Log in or sign up" screen
 * (brief section 4.3), mounted through the real CustomerAuthScreen with
 * `welcomeV2` on, plus the flag-independent signup_started fix.
 *
 * With `welcomeV2` off the v2 view must be exactly today's (the existing
 * customer-auth-v2 render suite pins that); a few cases here re-check the
 * seam from this side.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: 390 }),
  };
});

vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: vi.fn(() => false),
}));

vi.mock("react-native-reanimated", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useAnimatedProps: (factory: () => unknown) => factory(),
}));

const h = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  pendingReferral: null as string | null,
  inviter: null as { username: string; picture: string | null } | null,
  canGoBack: true,
  variant: "legacy" as "legacy" | "v2",
  welcome: "hidden" as "live" | "hidden",
  demoNewUser: false,
}));

// The demo code path signs in a returning member; a case can make it a brand
// new account to prove what only a created account unlocks.
vi.mock("@mobile/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/auth/session")>();
  return {
    ...actual,
    buildDemoMobileSession: (overrides: Parameters<typeof actual.buildDemoMobileSession>[0]) =>
      actual.buildDemoMobileSession({
        ...overrides,
        ...(h.demoNewUser ? { is_new_user: true } : {}),
      }),
  };
});

const routerReplace = vi.fn();
const routerBack = vi.fn();
vi.mock("expo-router", async () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  // The route scopes its consent-alert hold to focus.
  useFocusEffect: (await import("@mobile/test-support/routeFocusStub"))
    .useFocusEffectStub,
  useRouter: () => ({
    back: routerBack,
    canGoBack: () => h.canGoBack,
    navigate: vi.fn(),
    push: vi.fn(),
    replace: routerReplace,
  }),
  usePathname: () => "/login",
  useLocalSearchParams: () => h.params,
}));

const trackSignupStarted = vi.fn();
vi.mock("@mobile/analytics/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  trackSignupStarted: (...args: unknown[]) => trackSignupStarted(...args),
}));

const captureReferralId = vi.fn((_code: string) => true);
vi.mock("@mobile/auth/pendingReferral", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  captureReferralId: (code: string) => captureReferralId(code),
  peekPendingReferralId: async () => h.pendingReferral,
}));

vi.mock("@mobile/auth/inviterLookup", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  lookUpInviter: async () => h.inviter,
}));

vi.mock("@mobile/components/CustomerMobileBottomNav", () => ({
  CustomerMobileBottomNav: () => createElement("div", { "data-testid": "mock-bottom-nav" }),
}));

// The /login route reads the shell and the market chrome; the screen itself
// only ever sees the resulting `welcomeV2` prop.
vi.mock("@mobile/navigation/CustomerShellProvider", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useCustomerShellVariant: () => h.variant,
}));

vi.mock("@mobile/navigation/appChrome", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/navigation/appChrome")>();
  const { COMPILED_DEFAULT_APP_CHROME } = await import("@gogocash/contracts");
  return {
    ...actual,
    useSessionAppChrome: () => ({
      ...COMPILED_DEFAULT_APP_CHROME,
      features: { ...COMPILED_DEFAULT_APP_CHROME.features, welcome_v2: h.welcome },
    }),
  };
});

vi.mock("@mobile/navigation/CustomerMenuScreen", () => ({
  CustomerMenuScreen: ({ children }: { children: ReactNode }) =>
    createElement("div", { "data-testid": "menu-wrapper" }, children),
}));

import { resetPendingAgeAttestationForTests } from "@mobile/auth/pendingAgeAttestation";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { webAuthPage } from "@mobile/design/webDesignParity";
import { ToastContext } from "@mobile/hooks/useToast";
import {
  isConsentPromptBlocked,
  resetConsentPromptBlockersForTests,
} from "@mobile/pdpa/consentPromptBlockers";
import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";
import {
  peekYoureInDue,
  resetYoureInLatchForTests,
} from "@mobile/screens/v2/auth/youreInLatch";
import {
  resetRouteFocusForTests,
  setRouteFocusedForTests,
} from "@mobile/test-support/routeFocusStub";
import LoginRoute from "../../app/login";

const PRIVACY_LABEL = "I have read and understand Privacy Notice and Terms of Service";
const AGE_LABEL = webAuthPage.ageAttestationLabel;

const toastShow = vi.fn();

function renderAuth({
  mode = "login",
  presentation = "v2",
  welcomeV2 = true,
}: {
  mode?: "login" | "register";
  presentation?: "legacy" | "v2";
  welcomeV2?: boolean;
} = {}) {
  return render(
    createElement(
      ToastContext.Provider,
      { value: { show: toastShow } } as never,
      createElement(CustomerAuthScreen, { mode, presentation, welcomeV2 }),
    ),
  );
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

/** True when `a` comes before `b` in document order. */
function precedes(a: Element, b: Element): boolean {
  return Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
}

beforeEach(() => {
  h.params = {};
  h.pendingReferral = null;
  h.inviter = null;
  h.canGoBack = true;
  h.variant = "legacy";
  h.welcome = "hidden";
  h.demoNewUser = false;
  resetYoureInLatchForTests();
  resetConsentPromptBlockersForTests();
  resetRouteFocusForTests();
  routerReplace.mockReset();
  routerBack.mockReset();
  trackSignupStarted.mockReset();
  captureReferralId.mockClear();
  toastShow.mockReset();
  resetSessionEntrances();
  resetPendingAgeAttestationForTests();
});

afterEach(() => {
  vi.useRealTimers();
  resetPendingAgeAttestationForTests();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

/** Welcome v2 intro -> phone screen (either intro button opens the same screen). */
function openPhoneScreen(button: "Log in" | "I'm new, sign me up" = "Log in") {
  fireEvent.click(screen.getByRole("button", { name: button }));
}

/** Continue, then "I agree" on the Gojek consent sheet (shown on the first action). */
function continueAndAgree() {
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  fireEvent.click(screen.getByRole("button", { name: "I agree" }));
}

/** Welcome v2 has no consent boxes: a valid number is all Continue needs. */
function fillValidPhone() {
  fireEvent.change(screen.getByRole("textbox", { name: "Phone Number" }), {
    target: { value: "0812346789" },
  });
}

describe("Welcome v2 auth (Gojek flow, owner call 2026-09-30 option C)", () => {
  it("opens on the Gojek welcome: slides with dots, Log in and I'm new, and the legal notice", () => {
    renderAuth();

    expect(screen.getByTestId("login-screen")).toBeTruthy();
    const intro = screen.getByTestId("auth-v2-intro-screen");
    expect(within(intro).getByTestId("auth-v2-intro-card-hook")).toBeTruthy();
    expect(
      within(intro).getByRole("heading", { name: "Cashback every time you shop" }),
    ).toBeTruthy();
    expect(within(intro).getByTestId("auth-v2-intro-dots")).toBeTruthy();
    const logIn = within(intro).getByRole("button", { name: "Log in" });
    const signUp = within(intro).getByRole("button", { name: "I'm new, sign me up" });
    expect(precedes(logIn, signUp)).toBe(true);
    expect(within(intro).getByTestId("auth-v2-legal-notice")).toBeTruthy();
    expect(within(intro).getByRole("button", { name: "Close sign in" })).toBeTruthy();
    expect(within(intro).getByRole("button", { name: "Language: EN" })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Phone Number" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Continue with LINE" })).toBeNull();
    expect(screen.queryByTestId("auth-v2-hero")).toBeNull();
    // No guest way out of the welcome (A2): only Close back to where it came from.
    expect(screen.queryByRole("button", { name: "Get started" })).toBeNull();
  });

  it("coming from the onboarding welcome opens straight on the phone screen", () => {
    h.params = { source: "welcome_signup" };
    renderAuth();
    expect(screen.queryByTestId("auth-v2-intro-screen")).toBeNull();
    expect(screen.getByRole("heading", { name: "Welcome to GoGoCash!" })).toBeTruthy();
    // Nothing to go back to inside sign-in: the way out is Close.
    expect(screen.getByRole("button", { name: "Close sign in" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  it.each(["Log in", "I'm new, sign me up"] as const)(
    "%s opens the one phone screen: Welcome to GoGoCash!, one question for new and returning",
    (button) => {
      renderAuth();
      openPhoneScreen(button);

      expect(screen.queryByTestId("auth-v2-intro-screen")).toBeNull();
      expect(screen.getByRole("heading", { name: "Welcome to GoGoCash!" })).toBeTruthy();
      expect(screen.getByText("Enter or create an account in a few easy steps.")).toBeTruthy();
      // Preserved hooks for e2e and Maestro.
      expect(screen.getByTestId("auth-card").getAttribute("aria-label")).toBe("Sign in form");
      expect(screen.getByText("Phone number")).toBeTruthy();
    },
  );

  it("Back on the phone screen returns to the intro", () => {
    renderAuth();
    openPhoneScreen();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByTestId("auth-v2-intro-screen")).toBeTruthy();
  });

  it("no consent boxes: the legal notice sits under Continue, and a valid number enables it", () => {
    renderAuth();
    openPhoneScreen();

    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByTestId("legal-consent-row")).toBeNull();
    expect(screen.queryByText("Please accept the required terms to continue")).toBeNull();
    const cont = screen.getByRole("button", { name: "Continue" });
    const notice = screen.getByTestId("auth-v2-legal-notice");
    expect(precedes(cont, notice)).toBe(true);
    expect(notice.textContent).toContain("Terms of Service");
    expect(notice.textContent).toContain("Privacy Notice");
    expect(notice.textContent).toContain("at least 20 years old");
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
    expect(isDisabled(cont)).toBe(true);

    fillValidPhone();
    expect(isDisabled(screen.getByRole("button", { name: "Continue" }))).toBe(false);
  });

  it("LINE, Google and Apple sit under or by default; the rest and email wait behind Issue with number?", () => {
    renderAuth();
    openPhoneScreen();

    const primary = screen.getByTestId("auth-v2-provider-list");
    expect(within(primary).getByText("or")).toBeTruthy();
    expect(
      within(primary)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Continue with LINE", "Continue with Google", "Continue with Apple"]);
    // The providers come after Continue and its legal notice.
    expect(precedes(screen.getByTestId("auth-v2-legal-notice"), primary)).toBe(true);
    // Not consent-blocked: the tap asks on the agree sheet first.
    expect(isDisabled(screen.getByRole("button", { name: "Continue with LINE" }))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Continue with LINE" }));
    expect(screen.getByTestId("auth-v2-agree-sheet")).toBeTruthy();
    fireEvent.click(screen.getByTestId("auth-v2-agree-sheet-close"));
    expect(screen.queryByRole("button", { name: "Continue with Facebook" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Use email instead" })).toBeNull();

    const issue = screen.getByRole("button", { name: "Issue with number?" });
    expect(issue.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(issue);
    expect(issue.getAttribute("aria-expanded")).toBe("true");
    expect(
      within(screen.getByTestId("auth-v2-provider-list-more"))
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual([
      "Continue with Facebook",
      "Continue with Telegram",
      "Continue with X",
      "Continue with Microsoft",
      "Connect Wallet",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Use email instead" }));
    expect(screen.getByRole("textbox", { name: "Email address" })).toBeTruthy();
    // The email step shows the notice too, never the boxes.
    expect(screen.getByTestId("auth-v2-legal-notice")).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("the first Continue asks for consent on the Gojek sheet; Close sends nothing, I agree sends the code", () => {
    vi.useFakeTimers();
    renderAuth();
    openPhoneScreen();
    fillValidPhone();

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    const sheet = screen.getByTestId("auth-v2-agree-sheet");
    expect(
      within(sheet).getByRole("heading", {
        name: "To continue, please agree to our terms and policies first",
      }),
    ).toBeTruthy();
    expect(sheet.textContent).toContain("Terms of Service");
    expect(sheet.textContent).toContain("Privacy Notice");
    expect(sheet.textContent).toContain("at least 20 years old");
    expect(screen.queryByRole("textbox", { name: "Verification code" })).toBeNull();

    // Close: nothing sent, still on the phone screen.
    fireEvent.click(screen.getByTestId("auth-v2-agree-sheet-close"));
    expect(screen.queryByTestId("auth-v2-agree-sheet")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Verification code" })).toBeNull();

    // I agree: the held Continue goes through.
    continueAndAgree();
    expect(screen.queryByTestId("auth-v2-agree-sheet")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Verification code" })).toBeTruthy();
  });

  it("once agreed, the sheet is not asked again in the same visit", () => {
    vi.useFakeTimers();
    renderAuth();
    openPhoneScreen();
    fillValidPhone();
    continueAndAgree();
    fireEvent.click(screen.getByRole("button", { name: "Try another method" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.queryByTestId("auth-v2-agree-sheet")).toBeNull();
  });

  it("hides the tab bar: sign-in is a full-screen step with its own Close", () => {
    renderAuth();
    expect(screen.queryByTestId("mock-bottom-nav")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Close sign in" }));
    expect(routerBack).toHaveBeenCalledTimes(1);
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it("Close with nothing to go back to lands on guest Home", () => {
    h.canGoBack = false;
    renderAuth();

    fireEvent.click(screen.getByRole("button", { name: "Close sign in" }));
    expect(routerReplace).toHaveBeenCalledWith("/");
  });

  it("offers the language chip before sign-in, on the intro and the phone screen", () => {
    renderAuth();
    expect(screen.getByRole("button", { name: "Language: EN" })).toBeTruthy();
    openPhoneScreen();
    expect(screen.getByRole("button", { name: "Language: EN" })).toBeTruthy();
  });

  it("a Shop now callback skips the intro and titles the phone screen with the shop intent", () => {
    h.params = { callbackUrl: "/shop/abc123" };
    renderAuth();

    expect(screen.queryByTestId("auth-v2-intro-screen")).toBeNull();
    expect(screen.getByRole("heading", { name: "Sign in to get your cashback" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Welcome to GoGoCash!" })).toBeNull();
    // Nothing to go back to inside sign-in: the way out is Close.
    expect(screen.getByRole("button", { name: "Close sign in" })).toBeTruthy();
  });

  it("lists the launch markets first in the country sheet", () => {
    renderAuth();
    openPhoneScreen();

    fireEvent.click(screen.getByTestId("auth-v2-country-chip"));
    const sheet = screen.getByTestId("auth-v2-country-sheet");
    const codes = within(sheet)
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("data-testid")?.replace("auth-v2-country-option-", ""));
    expect(codes.slice(0, 4)).toEqual(["TH", "VN", "PH", "LA"]);
    expect(codes).toHaveLength(webAuthPage.countries.length);
  });

  it("an invite link shows who invited them on the welcome and the phone screen, with no code field", async () => {
    h.pendingReferral = "ABC234";
    h.inviter = { username: "Nok", picture: null };
    renderAuth();

    const intro = screen.getByTestId("auth-v2-intro-screen");
    const banner = await screen.findByTestId("auth-v2-invite-banner");
    await waitFor(() => expect(within(banner).getByText("Nok invited you")).toBeTruthy(), {
      timeout: 2000,
    });
    expect(intro.contains(banner)).toBe(true);

    openPhoneScreen();
    const phoneBanner = screen.getByTestId("auth-v2-invite-banner");
    expect(precedes(phoneBanner, screen.getByRole("textbox", { name: "Phone Number" }))).toBe(
      true,
    );
    // Owner 2026-09-29: the typed invite code moved to after sign-up.
    expect(screen.queryByRole("textbox", { name: "Your friend's invite code" })).toBeNull();
    expect(captureReferralId).not.toHaveBeenCalled();
    // D3: no welcome-reward copy for the friend.
    expect(document.body.textContent ?? "").not.toMatch(/reward|฿/i);
  });

  it("a raw-id invite link (no six-character code) shows no banner and no lookup", async () => {
    h.pendingReferral = "0123456789abcdef01234567";
    h.inviter = { username: "Nok", picture: null };
    renderAuth();

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.queryByTestId("auth-v2-invite-banner")).toBeNull();
  });

  it("the sign-in screen has no invite code field", () => {
    renderAuth();
    openPhoneScreen();

    expect(screen.queryByRole("button", { name: "Have an invite code?" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Your friend's invite code" })).toBeNull();
  });

  it("the classic v2 and legacy sign-in screens have no invite code field either", () => {
    const { unmount } = renderAuth({ welcomeV2: false });
    expect(screen.queryByRole("textbox", { name: "Your friend's invite code" })).toBeNull();
    expect(screen.queryByText("Have an invite code from a friend?")).toBeNull();
    unmount();

    renderAuth({ presentation: "legacy", welcomeV2: false });
    expect(screen.queryByRole("textbox", { name: "Your friend's invite code" })).toBeNull();
    expect(screen.queryByText("Have an invite code from a friend?")).toBeNull();
  });

  it("the code step's Try another method returns to the phone screen with the other ways open", () => {
    vi.useFakeTimers();
    renderAuth();
    openPhoneScreen();
    fillValidPhone();
    continueAndAgree();

    expect(screen.getByRole("textbox", { name: "Verification code" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try another method" }));

    expect(screen.queryByRole("textbox", { name: "Verification code" })).toBeNull();
    expect(screen.queryByTestId("auth-v2-intro-screen")).toBeNull();
    expect(screen.getByTestId("auth-v2-other-methods")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue with LINE" })).toBeTruthy();
  });

  it("a returning member hears Welcome back after the code", async () => {
    vi.useFakeTimers();
    renderAuth();
    openPhoneScreen();
    fillValidPhone();
    continueAndAgree();
    fireEvent.change(screen.getByRole("textbox", { name: "Verification code" }), {
      target: { value: "123456" },
    });
    vi.useRealTimers();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/"));
    // The demo session carries no name, so the unnamed line is used.
    expect(toastShow).toHaveBeenCalledWith("Welcome back");
    // A returning member never unlocks You're in.
    expect(peekYoureInDue()).toBe(false);
  });

  it("a new account with no intent opens You're in, and only that sign-in unlocks it", async () => {
    h.demoNewUser = true;
    vi.useFakeTimers();
    renderAuth();
    openPhoneScreen("I'm new, sign me up");
    fillValidPhone();
    continueAndAgree();
    fireEvent.change(screen.getByRole("textbox", { name: "Verification code" }), {
      target: { value: "123456" },
    });
    vi.useRealTimers();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/welcome"));
    expect(peekYoureInDue()).toBe(true);
  });

  it("a new account going back to its shop intent does not unlock You're in", async () => {
    h.demoNewUser = true;
    h.params = { callbackUrl: "/shop/abc123" };
    vi.useFakeTimers();
    renderAuth();
    fillValidPhone();
    continueAndAgree();
    fireEvent.change(screen.getByRole("textbox", { name: "Verification code" }), {
      target: { value: "123456" },
    });
    vi.useRealTimers();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/shop/abc123"));
    expect(peekYoureInDue()).toBe(false);
  });
});

describe("Welcome v2 off: the v2 view is unchanged", () => {
  it("keeps the hero, Sign in, the full provider list and the legacy country order", () => {
    renderAuth({ welcomeV2: false });

    expect(screen.getByTestId("auth-v2-hero")).toBeTruthy();
    expect(screen.queryByTestId("auth-v2-intro-screen")).toBeNull();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
    // The checkboxes stay wherever Welcome v2 is off.
    expect(screen.getByTestId("legal-consent-row")).toBeTruthy();
    expect(screen.queryByTestId("auth-v2-legal-notice")).toBeNull();
    expect(screen.queryByRole("button", { name: "More options" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Close sign in" })).toBeNull();
    expect(screen.getByTestId("mock-bottom-nav")).toBeTruthy();

    fireEvent.click(screen.getByTestId("auth-v2-country-chip"));
    const codes = within(screen.getByTestId("auth-v2-country-sheet"))
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("data-testid")?.replace("auth-v2-country-option-", ""));
    expect(codes).toEqual(webAuthPage.countries.map((country) => country.code));
    expect(codes).toContain("LA");
  });

  it("no Welcome back toast and no You're in routing", async () => {
    vi.useFakeTimers();
    renderAuth({ welcomeV2: false });
    fillValidPhoneAndConsent();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Verification code" }), {
      target: { value: "123456" },
    });
    vi.useRealTimers();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    await waitFor(() => expect(routerReplace).toHaveBeenCalledWith("/"));
    expect(toastShow).not.toHaveBeenCalled();
  });
});

describe("signup_started fires where accounts are actually created (/login)", () => {
  it.each([
    [{}, "login"],
    [{ callbackUrl: "/shop/abc123" }, "shop_intent"],
    [{ source: "have_account" }, "have_account"],
    [{ source: "not-a-known-source" }, "login"],
  ] as const)("phone code sent with %o > source_section %s", (params, section) => {
    vi.useFakeTimers();
    h.params = { ...params };
    renderAuth({ welcomeV2: false, presentation: "legacy" });
    fillValidPhoneAndConsent();
    expect(trackSignupStarted).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(screen.getByLabelText("Verification code")).toBeTruthy();
    expect(trackSignupStarted).toHaveBeenCalledTimes(1);
    expect(trackSignupStarted).toHaveBeenCalledWith(null, {
      authProvider: "phone",
      source: section,
    });
  });

  it("a refused tap (no consent) does not count as a start", () => {
    renderAuth({ welcomeV2: false, presentation: "legacy" });
    fireEvent.change(screen.getByRole("textbox", { name: "Phone Number" }), {
      target: { value: "0812346789" },
    });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    });
    expect(trackSignupStarted).not.toHaveBeenCalled();
  });
});

describe("/login route: who gets Welcome v2", () => {
  function renderRoute() {
    return render(
      createElement(
        ToastContext.Provider,
        { value: { show: toastShow } } as never,
        createElement(LoginRoute),
      ),
    );
  }

  it("holds the first-run consent alert while sign-in is on screen", () => {
    const view = renderRoute();
    expect(isConsentPromptBlocked()).toBe(true);
    view.unmount();
    expect(isConsentPromptBlocked()).toBe(false);
  });

  it("a /login left in the stack under another screen (a double push) stops holding the consent alert until it is focused again", () => {
    const view = renderRoute();
    expect(isConsentPromptBlocked()).toBe(true);
    act(() => setRouteFocusedForTests(false));
    expect(isConsentPromptBlocked()).toBe(false);
    act(() => setRouteFocusedForTests(true));
    expect(isConsentPromptBlocked()).toBe(true);
    view.unmount();
    expect(isConsentPromptBlocked()).toBe(false);
  });

  it("v2 shell + welcome_v2 live: merged screen, no menu wrapper (no tab bar)", () => {
    h.variant = "v2";
    h.welcome = "live";
    renderRoute();

    expect(screen.getByTestId("auth-v2-intro-screen")).toBeTruthy();
    expect(screen.queryByTestId("menu-wrapper")).toBeNull();
    expect(screen.queryByTestId("mock-bottom-nav")).toBeNull();
  });

  it("v2 shell + welcome_v2 hidden: today's v2 screen inside the menu wrapper", () => {
    h.variant = "v2";
    renderRoute();

    expect(screen.getByTestId("menu-wrapper")).toBeTruthy();
    expect(screen.getByTestId("auth-v2-hero")).toBeTruthy();
    expect(screen.queryByTestId("auth-v2-intro-screen")).toBeNull();
  });

  it("legacy shell never gets it, even with welcome_v2 live", () => {
    h.welcome = "live";
    renderRoute();

    expect(screen.getByTestId("menu-wrapper")).toBeTruthy();
    expect(screen.queryByTestId("auth-v2-intro-screen")).toBeNull();
    expect(screen.queryByTestId("auth-v2-hero")).toBeNull();
  });

  it("decides once per visit: a late live answer does not rebuild the form", () => {
    h.variant = "v2";
    const view = renderRoute();
    fireEvent.change(screen.getByRole("textbox", { name: "Phone Number" }), {
      target: { value: "0812346789" },
    });

    h.welcome = "live";
    view.rerender(
      createElement(
        ToastContext.Provider,
        { value: { show: toastShow } } as never,
        createElement(LoginRoute),
      ),
    );

    expect(screen.queryByTestId("auth-v2-intro-screen")).toBeNull();
    expect(
      (screen.getByRole("textbox", { name: "Phone Number" }) as HTMLInputElement).value,
    ).toBe("0812346789");
  });
});
