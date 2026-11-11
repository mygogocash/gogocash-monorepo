import { createElement, type ReactNode } from "react";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #5166 on sign-in design B (the 2 ticks on a sheet, owner picked 2026-10-09).
 * The sheet holds no ticks of its own: it shows the screen's consent state, and
 * the screen seeds that state from the pending flags it parks for a redirect.
 * So a refused sign-in that leaves the flags set does worse here than on the
 * classic page: the next person's tap finds both ticks already on and goes
 * straight through, and the consent sheet is never shown at all.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({
      fontScale: 1,
      height: 844,
      scale: 1,
      width: 390,
    }),
  };
});

vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: vi.fn(() => false),
}));

vi.mock("react-native-reanimated", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useAnimatedProps: (factory: () => unknown) => factory(),
}));

vi.mock("expo-router", async () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  useFocusEffect: (await import("@mobile/test-support/routeFocusStub"))
    .useFocusEffectStub,
  useRouter: () => ({
    back: vi.fn(),
    canGoBack: () => true,
    navigate: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
  }),
  usePathname: () => "/login",
  useLocalSearchParams: () => ({}),
}));

vi.mock("@mobile/components/CustomerMobileBottomNav", () => ({
  CustomerMobileBottomNav: () =>
    createElement("div", { "data-testid": "mock-bottom-nav" }),
}));

vi.mock("@mobile/navigation/CustomerMenuScreen", () => ({
  CustomerMenuScreen: ({ children }: { children: ReactNode }) =>
    createElement("div", { "data-testid": "menu-wrapper" }, children),
}));

// Firebase seams, as in customer-auth-live.render.test.tsx: the provider's own
// sheet and the API are out of scope, the screen's consent rules are not.
const exchangeFirebaseIdToken = vi.fn();
vi.mock("@mobile/auth/firebaseLogin", () => ({
  exchangeFirebaseIdToken: (...args: unknown[]) =>
    exchangeFirebaseIdToken(...args),
  signOutRefusedFirebaseSignIn: vi.fn().mockResolvedValue(undefined),
  getFirebaseLoginExchangeErrorKind: (error: unknown) =>
    typeof error === "object" &&
    error !== null &&
    "kind" in error &&
    typeof error.kind === "string"
      ? error.kind
      : null,
  isPhoneLinkRequiredError: () => false,
}));

const signInWithSocialProvider = vi.fn();
vi.mock("@mobile/auth/firebaseSocialAuth", () => ({
  isFirebaseSocialProviderId: () => true,
  signInWithSocialProvider: (...args: unknown[]) =>
    signInWithSocialProvider(...args),
  completeFirebaseSocialRedirect: vi.fn().mockResolvedValue(null),
}));

import {
  peekPendingAgeAttestation,
  peekPendingPrivacyAcceptance,
  resetPendingAgeAttestationForTests,
} from "@mobile/auth/pendingAgeAttestation";
import { resetPendingFirebaseSocialRedirectForTests } from "@mobile/auth/pendingFirebaseSocialRedirect";
import { webAuthPage } from "@mobile/design/webDesignParity";
import { ToastContext } from "@mobile/hooks/useToast";
import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";
import { resetRouteFocusForTests } from "@mobile/test-support/routeFocusStub";

const PRIVACY_LABEL =
  "I have read and understand Privacy Notice and Terms of Service";
const AGE_LABEL = webAuthPage.ageAttestationLabel;
const toastShow = vi.fn();

type PendingConsent = { age: boolean; privacy: boolean };
const HELD: PendingConsent = { age: true, privacy: true };
const DROPPED: PendingConsent = { age: false, privacy: false };
const pendingConsent = (): PendingConsent => ({
  age: peekPendingAgeAttestation(),
  privacy: peekPendingPrivacyAcceptance(),
});

function renderSignIn() {
  return render(
    createElement(
      ToastContext.Provider,
      { value: { show: toastShow } } as never,
      createElement(CustomerAuthScreen, { mode: "login" }),
    ),
  );
}

function sheet() {
  return screen.getByTestId("guide-signin-agree-sheet");
}

function tapGoogle() {
  fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
}

beforeEach(() => {
  vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
  vi.stubEnv("EXPO_PUBLIC_API_URL", "https://api-staging.gogocash.co");
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideSignIn";
  toastShow.mockReset();
  exchangeFirebaseIdToken.mockReset();
  signInWithSocialProvider.mockReset();
  window.localStorage.clear();
  window.sessionStorage.clear();
  resetRouteFocusForTests();
  resetPendingAgeAttestationForTests();
  resetPendingFirebaseSocialRedirectForTests();
});

afterEach(() => {
  vi.unstubAllEnvs();
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
  window.localStorage.clear();
  window.sessionStorage.clear();
  resetPendingAgeAttestationForTests();
  resetPendingFirebaseSocialRedirectForTests();
});

describe("Sign in · design B · a refused sign-in leaves nothing ticked for the next person (#5166)", () => {
  it("given a Google sign-in is refused after Accept > the next mount asks on the sheet again, both boxes off, and nothing goes ahead", async () => {
    signInWithSocialProvider.mockResolvedValue({
      idToken: "social-id-token",
    });
    const seen: PendingConsent[] = [];
    exchangeFirebaseIdToken.mockImplementation(async () => {
      seen.push(pendingConsent());
      throw Object.assign(
        new Error("This verified phone number must be linked."),
        { kind: "phone-link-required", status: 401 },
      );
    });

    const { unmount } = renderSignIn();
    tapGoogle();
    fireEvent.click(
      within(sheet()).getByRole("checkbox", { name: "Accept all" }),
    );
    fireEvent.click(
      within(sheet()).getByRole("button", { name: "Accept and sign in" }),
    );

    await waitFor(() => {
      expect(exchangeFirebaseIdToken).toHaveBeenCalledOnce();
    });
    expect(signInWithSocialProvider).toHaveBeenCalledWith("google");
    // Held while the exchange was answering, or the drop below proves nothing.
    expect(seen).toEqual([HELD]);
    await waitFor(() => {
      expect(pendingConsent()).toEqual(DROPPED);
    });

    // The next person opens sign-in in the same tab and taps Google.
    unmount();
    renderSignIn();
    tapGoogle();

    expect(within(sheet()).getByText("Before you sign in")).toBeTruthy();
    expect(
      within(sheet())
        .getByRole("checkbox", { name: PRIVACY_LABEL })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(
      within(sheet())
        .getByRole("checkbox", { name: AGE_LABEL })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(signInWithSocialProvider).toHaveBeenCalledOnce();
    expect(exchangeFirebaseIdToken).toHaveBeenCalledOnce();
  });
});
