import { createElement, type ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const TERMS_EVIDENCE = {
  terms_content_sha256:
    "9b59603a1ff3551c7f5d599176f21fc7812552b1d9693c91e8b4df9475387454",
  terms_version: "2.2",
} as const;

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const platformState = { OS: "web" as "web" | "android" | "ios" };
const openURL = vi.fn().mockResolvedValue(undefined);
vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    Linking: {
      ...actual.Linking,
      openURL: (...args: unknown[]) => openURL(...args),
    },
    get Platform() {
      return { ...actual.Platform, OS: platformState.OS };
    },
  };
});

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

const signInWithSocialProvider = vi.fn();
const completeFirebaseSocialRedirect = vi.fn();
vi.mock("@mobile/auth/firebaseSocialAuth", () => ({
  isFirebaseSocialProviderId: (id: string) =>
    ["facebook", "google", "apple", "x", "microsoft"].includes(id),
  signInWithSocialProvider: (...args: unknown[]) =>
    signInWithSocialProvider(...args),
  completeFirebaseSocialRedirect: (...args: unknown[]) =>
    completeFirebaseSocialRedirect(...args),
}));

const signInWithNativeGoogle = vi.fn();
class GoogleSignInNotConfiguredError extends Error {
  constructor(message = "Google Sign-In is not configured") {
    super(message);
    this.name = "GoogleSignInNotConfiguredError";
  }
}
vi.mock("@mobile/auth/nativeGoogleAuth", () => ({
  GoogleSignInNotConfiguredError,
  signInWithNativeGoogle: (...args: unknown[]) =>
    signInWithNativeGoogle(...args),
}));

const signInWithNativeOAuth = vi.fn();
class NativeOAuthNotConfiguredError extends Error {
  constructor(message = "Native social sign-in is not configured") {
    super(message);
    this.name = "NativeOAuthNotConfiguredError";
  }
}
vi.mock("@mobile/auth/nativeOAuthSignIn", () => ({
  NativeOAuthNotConfiguredError,
  signInWithNativeOAuth: (...args: unknown[]) => signInWithNativeOAuth(...args),
}));

const exchangeFirebaseIdToken = vi.fn();
vi.mock("@mobile/auth/firebaseLogin", () => ({
  exchangeFirebaseIdToken: (...args: unknown[]) =>
    exchangeFirebaseIdToken(...args),
  getFirebaseLoginExchangeErrorKind: () => null,
}));

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";
import { mobileSessionStorageKey } from "@mobile/auth/session";
import { resetPendingAgeAttestationForTests } from "@mobile/auth/pendingAgeAttestation";

function readStoredSession(): Record<string, unknown> | null {
  const raw = window.localStorage.getItem(mobileSessionStorageKey);
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
}

function renderLogin() {
  return render(
    createElement(
      ToastProvider,
      {},
      createElement(CustomerAuthScreen, { mode: "login" }),
    ),
  );
}

function acceptSocialConsents() {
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
}

describe("CustomerAuthScreen — backend mode social sign-in", () => {
  beforeEach(() => {
    platformState.OS = "web";
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://api.dev.gogocash.co");
    vi.stubEnv("EXPO_PUBLIC_FRONTEND_URL", "https://app-staging.gogocash.co");
    window.localStorage.clear();
    resetPendingAgeAttestationForTests();
    routerPush.mockClear();
    routerReplace.mockClear();
    openURL.mockClear();
    signInWithSocialProvider.mockReset();
    completeFirebaseSocialRedirect.mockReset();
    signInWithNativeGoogle.mockReset();
    signInWithNativeOAuth.mockReset();
    exchangeFirebaseIdToken.mockReset();
    signInWithSocialProvider.mockResolvedValue({ idToken: "google-id-token" });
    completeFirebaseSocialRedirect.mockResolvedValue(null);
    exchangeFirebaseIdToken.mockResolvedValue({
      access_token: "backend-access-token",
      provider: "google.com",
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    window.localStorage.clear();
    resetPendingAgeAttestationForTests();
    platformState.OS = "web";
  });

  it("login > without age attestation > Google and Facebook stay disabled", () => {
    renderLogin();
    const google = screen.getByRole("button", { name: "Google" });
    const facebook = screen.getByRole("button", { name: "Facebook" });
    expect(google.getAttribute("aria-disabled")).toBe("true");
    expect(facebook.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(google);
    fireEvent.click(facebook);
    expect(signInWithSocialProvider).not.toHaveBeenCalled();
  });

  it("login > Google with age attestation > registers the Firebase token (create-account path)", async () => {
    renderLogin();
    acceptSocialConsents();
    fireEvent.click(screen.getByRole("button", { name: "Google" }));

    await waitFor(() => {
      expect(signInWithSocialProvider).toHaveBeenCalledWith("google");
    });
    await waitFor(() => {
      expect(exchangeFirebaseIdToken).toHaveBeenCalledWith({
        ageAttested: true,
        termsEvidence: TERMS_EVIDENCE,
        apiUrl: "https://api.dev.gogocash.co",
        country: "TH",
        idToken: "google-id-token",
        intent: "register",
      });
    });
    await waitFor(() => {
      expect(readStoredSession()?.access_token).toBe("backend-access-token");
    });
    expect(routerReplace).toHaveBeenCalledWith("/");
  });

  it("login > Facebook with age attestation > registers the Firebase token", async () => {
    signInWithSocialProvider.mockResolvedValue({
      idToken: "facebook-id-token",
    });
    exchangeFirebaseIdToken.mockResolvedValue({
      access_token: "facebook-access-token",
      provider: "facebook.com",
    });

    renderLogin();
    acceptSocialConsents();
    fireEvent.click(screen.getByRole("button", { name: "Facebook" }));

    await waitFor(() => {
      expect(signInWithSocialProvider).toHaveBeenCalledWith("facebook");
    });
    await waitFor(() => {
      expect(exchangeFirebaseIdToken).toHaveBeenCalledWith({
        ageAttested: true,
        termsEvidence: TERMS_EVIDENCE,
        apiUrl: "https://api.dev.gogocash.co",
        country: "TH",
        idToken: "facebook-id-token",
        intent: "register",
      });
    });
  });

  it("backend mode > pending Firebase redirect resume > registers token without another tap (#990)", async () => {
    completeFirebaseSocialRedirect.mockResolvedValue({
      idToken: "redirect-id-token",
    });
    window.sessionStorage.setItem("gogocash.pendingAgeAttestation.v1", "1");
    window.sessionStorage.setItem("gogocash.pendingPrivacyAcceptance.v1", "1");

    renderLogin();

    await waitFor(() => {
      expect(completeFirebaseSocialRedirect).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(exchangeFirebaseIdToken).toHaveBeenCalledWith({
        ageAttested: true,
        termsEvidence: TERMS_EVIDENCE,
        apiUrl: "https://api.dev.gogocash.co",
        country: "TH",
        idToken: "redirect-id-token",
        intent: "register",
      });
    });
    await waitFor(() => {
      expect(readStoredSession()?.access_token).toBe("backend-access-token");
    });
    expect(signInWithSocialProvider).not.toHaveBeenCalled();
  });

  it("native social > Telegram remains web-only and never opens a browser auth fallback", async () => {
    platformState.OS = "android";

    renderLogin();
    acceptSocialConsents();
    fireEvent.click(screen.getByRole("button", { name: "Telegram" }));

    await waitFor(() => {
      expect(
        screen.getByText(
          "Social sign-in isn't available in the app yet. Open GoGoCash in your web browser to continue.",
        ),
      ).toBeTruthy();
    });
    expect(openURL).not.toHaveBeenCalled();
    expect(signInWithNativeGoogle).not.toHaveBeenCalled();
    expect(signInWithNativeOAuth).not.toHaveBeenCalled();
    expect(signInWithSocialProvider).not.toHaveBeenCalled();
    expect(exchangeFirebaseIdToken).not.toHaveBeenCalled();
  });

  it.each(["ios", "android"] as const)(
    "native social > tapping Google after age on %s > uses native Google Sign-In (not browser handoff)",
    async (platform) => {
      platformState.OS = platform;
      signInWithNativeGoogle.mockResolvedValue({
        idToken: "native-google-id-token",
      });

      renderLogin();
      acceptSocialConsents();
      fireEvent.click(screen.getByRole("button", { name: "Google" }));

      await waitFor(() => {
        expect(signInWithNativeGoogle).toHaveBeenCalled();
      });
      await waitFor(() => {
        expect(exchangeFirebaseIdToken).toHaveBeenCalledWith({
          ageAttested: true,
          termsEvidence: TERMS_EVIDENCE,
          apiUrl: "https://api.dev.gogocash.co",
          country: "TH",
          idToken: "native-google-id-token",
          intent: "register",
        });
      });
      expect(openURL).not.toHaveBeenCalled();
      expect(signInWithSocialProvider).not.toHaveBeenCalled();
    },
  );

  it("native social > Google Sign-In not configured > fails closed without Safari handoff", async () => {
    platformState.OS = "ios";
    signInWithNativeGoogle.mockRejectedValue(
      new GoogleSignInNotConfiguredError(),
    );

    renderLogin();
    acceptSocialConsents();
    fireEvent.click(screen.getByRole("button", { name: "Google" }));

    await waitFor(() => {
      expect(signInWithNativeGoogle).toHaveBeenCalled();
      expect(
        screen.getAllByText(
          "Sign-in is temporarily unavailable. Please try again later.",
        ).length,
      ).toBeGreaterThanOrEqual(2);
    });
    expect(openURL).not.toHaveBeenCalled();
    expect(exchangeFirebaseIdToken).not.toHaveBeenCalled();
  });

  it("disabled providers > Apple is not rendered in backend mode", () => {
    // Founder (2026-07-12): Apple/X/Microsoft disabled for launch. The apple
    // native OAuth seam stays covered by native-oauth-signin.test.ts for when
    // the provider is re-enabled.
    platformState.OS = "android";

    renderLogin();
    expect(screen.queryByRole("button", { name: "Apple" })).toBeNull();
  });

  it("re-enabled providers > Facebook and Telegram render in backend mode", () => {
    // Founder (2026-07-22): Facebook + Telegram re-enabled. Both sign-in seams were
    // already built — Facebook via Firebase FacebookAuthProvider, Telegram via the
    // /auth/log-in/telegram endpoint + Login Widget (web-only tap handler).
    platformState.OS = "android";

    renderLogin();
    expect(screen.queryByRole("button", { name: "Facebook" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Telegram" })).not.toBeNull();
  });

  it("disabled providers > Microsoft and X are not rendered in backend mode", () => {
    platformState.OS = "android";

    renderLogin();
    expect(screen.queryByRole("button", { name: "Microsoft" })).toBeNull();
    expect(screen.queryByRole("button", { name: "X" })).toBeNull();
  });
});
