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

describe("Welcome v2 auth (merged Log in or sign up)", () => {
  it("replaces the hero with a brand band and a sheet: Log in or sign up, one-account subtitle", () => {
    renderAuth();

    expect(screen.getByTestId("login-screen")).toBeTruthy();
    expect(screen.getByTestId("auth-v2-welcome-header")).toBeTruthy();
    expect(screen.queryByTestId("auth-v2-hero")).toBeNull();
    const sheet = screen.getByTestId("auth-v2-sheet");
    const title = screen.getByRole("heading", { name: "Log in or sign up" });
    expect(sheet.contains(title)).toBe(true);
    expect(sheet.contains(screen.getByTestId("auth-card"))).toBe(true);
    expect(screen.getByText("One account for cashback at every brand.")).toBeTruthy();
    expect(screen.queryByText("Welcome to GoGoCash!")).toBeNull();
    // Preserved hooks for e2e and Maestro.
    expect(screen.getByTestId("auth-card").getAttribute("aria-label")).toBe("Sign in form");
    expect(screen.getByText("Phone number")).toBeTruthy();
  });

  it("the band carries the headline and three checks as one list, above the sheet", () => {
    renderAuth();

    const band = screen.getByTestId("auth-v2-welcome-header");
    const headline = within(band).getByRole("heading", {
      name: "Get paid back every time you shop",
    });
    expect(headline).toBeTruthy();
    const list = within(band).getByRole("list");
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Cashback at 10,000 brands", "Free to join", "Withdraw to your bank"]);
    // The mark is decorative: hidden from assistive tech, no new asset.
    expect(screen.getByTestId("auth-v2-band-logo").closest("[aria-hidden]")).toBeTruthy();
    expect(precedes(band, screen.getByTestId("auth-v2-sheet"))).toBe(true);
    // Close and language sit on the band, labelled, with 44pt targets.
    expect(band.contains(screen.getByRole("button", { name: "Close sign in" }))).toBe(true);
    expect(band.contains(screen.getByRole("button", { name: "Language: EN" }))).toBe(true);
    expect(screen.queryByTestId("auth-v2-invite-banner")).toBeNull();
    // No reward or member-count copy on the band (D3, D4).
    expect(band.textContent ?? "").not.toMatch(/reward|bonus|฿/i);
  });

  it("the old three-icon art strip is gone", () => {
    const { container } = renderAuth();

    expect(screen.queryByTestId("auth-v2-hero")).toBeNull();
    // The strip drew link, bag and wallet ServiceArt; the band draws none.
    expect(container.querySelector('[data-testid^="service-art"]')).toBeNull();
  });

  it("one Continue replaces Sign in, with the same enable rule", () => {
    renderAuth();

    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
    expect(isDisabled(screen.getByRole("button", { name: "Continue" }))).toBe(true);

    fillValidPhoneAndConsent();

    expect(isDisabled(screen.getByRole("button", { name: "Continue" }))).toBe(false);
  });

  it("keeps both consent boxes above Continue and above every provider", () => {
    renderAuth();

    const privacy = screen.getByTestId("legal-consent-row");
    const age = screen.getByTestId("age-attestation-row");
    const cont = screen.getByRole("button", { name: "Continue" });
    const firstProvider = screen.getByRole("button", { name: "Continue with LINE" });
    expect(precedes(privacy, cont)).toBe(true);
    expect(precedes(age, cont)).toBe(true);
    expect(precedes(age, firstProvider)).toBe(true);
    // Never pre-ticked.
    expect(screen.getByRole("checkbox", { name: PRIVACY_LABEL }).getAttribute("aria-checked")).toBe(
      "false",
    );
  });

  it("shows LINE, Google and Apple up front; the rest and email wait under More options", () => {
    renderAuth();

    const primary = screen.getByTestId("auth-v2-provider-list");
    expect(within(primary).getByText("or")).toBeTruthy();
    expect(
      within(primary)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Continue with LINE", "Continue with Google", "Continue with Apple"]);
    expect(screen.queryByRole("button", { name: "Continue with Facebook" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Use email instead" })).toBeNull();

    const more = screen.getByRole("button", { name: "More options" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(more);

    expect(screen.getByRole("button", { name: "Fewer options" }).getAttribute("aria-expanded")).toBe(
      "true",
    );
    const extra = screen.getByTestId("auth-v2-provider-list-more");
    expect(
      within(extra)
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

  it("offers the language chip before sign-in", () => {
    renderAuth();
    expect(screen.getByRole("button", { name: "Language: EN" })).toBeTruthy();
  });

  it("a Shop now callback changes the header to the shop intent", () => {
    h.params = { callbackUrl: "/shop/abc123" };
    renderAuth();

    expect(screen.getByRole("heading", { name: "Sign in to get your cashback" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Log in or sign up" })).toBeNull();
  });

  it("lists the launch markets first in the country sheet", () => {
    renderAuth();

    fireEvent.click(screen.getByTestId("auth-v2-country-chip"));
    const sheet = screen.getByTestId("auth-v2-country-sheet");
    const codes = within(sheet)
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("data-testid")?.replace("auth-v2-country-option-", ""));
    expect(codes.slice(0, 4)).toEqual(["TH", "VN", "PH", "LA"]);
    expect(codes).toHaveLength(webAuthPage.countries.length);
  });

  it("an invite link shows who invited them at the top, with no code field to fill", async () => {
    h.pendingReferral = "ABC234";
    h.inviter = { username: "Nok", picture: null };
    renderAuth();

    const banner = await screen.findByTestId("auth-v2-invite-banner");
    await waitFor(() => expect(within(banner).getByText("Nok invited you")).toBeTruthy(), {
      timeout: 2000,
    });
    const header = screen.getByTestId("auth-v2-welcome-header");
    expect(precedes(header, screen.getByRole("textbox", { name: "Phone Number" }))).toBe(true);
    expect(header.contains(banner)).toBe(true);
    // The inviter chip takes the checks' place; the headline stays.
    expect(within(header).queryByRole("list")).toBeNull();
    expect(screen.queryByText("Free to join")).toBeNull();
    expect(
      within(header).getByRole("heading", { name: "Get paid back every time you shop" }),
    ).toBeTruthy();
    // Owner 2026-09-29: the typed invite code moved to after sign-up. The link's
    // code is already in the pending store; the banner only reads it.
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

  it("the sign-in screen has no invite code field, and Continue never waits on one", () => {
    renderAuth();

    expect(screen.queryByRole("button", { name: "Have an invite code?" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Your friend's invite code" })).toBeNull();
    expect(screen.queryByTestId("auth-v2-invite-field")).toBeNull();
    fillValidPhoneAndConsent();
    expect(isDisabled(screen.getByRole("button", { name: "Continue" }))).toBe(false);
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

  it("the code step offers Try another method back to the phone and providers", () => {
    vi.useFakeTimers();
    renderAuth();
    fillValidPhoneAndConsent();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(screen.getByRole("textbox", { name: "Verification code" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try another method" }));

    expect(screen.queryByRole("textbox", { name: "Verification code" })).toBeNull();
    expect(screen.getByTestId("auth-v2-provider-list")).toBeTruthy();
  });

  it("a returning member hears Welcome back after the code", async () => {
    vi.useFakeTimers();
    renderAuth();
    fillValidPhoneAndConsent();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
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
    fillValidPhoneAndConsent();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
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
    fillValidPhoneAndConsent();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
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
    expect(screen.queryByTestId("auth-v2-welcome-header")).toBeNull();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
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

    expect(screen.getByRole("heading", { name: "Log in or sign up" })).toBeTruthy();
    expect(screen.queryByTestId("menu-wrapper")).toBeNull();
    expect(screen.queryByTestId("mock-bottom-nav")).toBeNull();
  });

  it("v2 shell + welcome_v2 hidden: today's v2 screen inside the menu wrapper", () => {
    h.variant = "v2";
    renderRoute();

    expect(screen.getByTestId("menu-wrapper")).toBeTruthy();
    expect(screen.getByTestId("auth-v2-hero")).toBeTruthy();
    expect(screen.queryByTestId("auth-v2-welcome-header")).toBeNull();
  });

  it("legacy shell never gets it, even with welcome_v2 live", () => {
    h.welcome = "live";
    renderRoute();

    expect(screen.getByTestId("menu-wrapper")).toBeTruthy();
    expect(screen.queryByTestId("auth-v2-welcome-header")).toBeNull();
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

    expect(screen.queryByTestId("auth-v2-welcome-header")).toBeNull();
    expect(
      (screen.getByRole("textbox", { name: "Phone Number" }) as HTMLInputElement).value,
    ).toBe("0812346789");
  });
});
