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
const announceForAccessibility = vi.fn();
vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    AccessibilityInfo: {
      ...actual.AccessibilityInfo,
      announceForAccessibility: (...args: unknown[]) =>
        announceForAccessibility(...args),
    },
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

const PRIVACY_LABEL =
  "I have read and understand Privacy Notice and Terms of Service";
const AGE_LABEL =
  "I confirm I am at least 20 years of age and have legal capacity to enter into a binding contract under Thai law.";
// colors.danger, light theme (theme/colorPalettes.ts) — react-native-web normalises to rgba().
const DANGER_RGB = "rgba(205, 13, 13, 1.00)";

function acceptSocialConsents() {
  fireEvent.click(screen.getByRole("checkbox", { name: PRIVACY_LABEL }));
  fireEvent.click(screen.getByRole("checkbox", { name: AGE_LABEL }));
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

  // #1477 — a blocked social tap used to be swallowed: the button was `disabled`,
  // so the press never reached a handler and nothing on screen explained why. The
  // gate itself is unchanged (Terms §3.1); only its presentation is.
  it("login > tap Google without consent > explains the block instead of swallowing it", () => {
    renderLogin();
    const google = screen.getByRole("button", { name: "Google" });
    const facebook = screen.getByRole("button", { name: "Facebook" });

    // Pressable, so the tap can reach a handler that explains itself.
    expect(google.getAttribute("aria-disabled")).not.toBe("true");
    expect(screen.queryByTestId("legal-consent-error")).toBeNull();

    fireEvent.click(google);
    fireEvent.click(facebook);

    // The legal gate still holds — this is the assertion that matters.
    expect(signInWithSocialProvider).not.toHaveBeenCalled();
    expect(screen.getByTestId("legal-consent-error")).toBeTruthy();
  });

  // RN's accessibilityRole="alert" sets a role trait but creates no live region on
  // iOS/Android, so a freshly-rendered alert Text is NEVER announced there. Without
  // the imperative announce the whole feature is silent for native AT users.
  it("login > blocked social tap > announces the block to screen readers", () => {
    renderLogin();

    fireEvent.click(screen.getByRole("button", { name: "Google" }));

    expect(announceForAccessibility).toHaveBeenCalledWith(
      "Please accept the required terms to continue",
    );
  });

  // A blocked button is INTERACTIVE, so it loses WCAG's inactive-control exemption
  // and its label must keep full contrast. colors.muted on card is already only
  // 4.00:1; dimming it to 0.55 opacity takes it to ~1.95:1.
  it("login > blocked social button > is not dimmed like a disabled control", () => {
    renderLogin();
    const google = screen.getByRole("button", { name: "Google" });

    // No dimming style applied at all → "" (happy-dom) or "1". Either is fine; the
    // regression we are guarding is the 0.55 that socialButtonDisabled applies.
    expect(["", "1"]).toContain(getComputedStyle(google).opacity);
  });

  // aria-invalid is not in ARIA's supported-roles list for `button`, and RN drops it
  // entirely on native (only aria-busy/checked/disabled/expanded/selected are mapped).
  // It bought nothing and mislabelled an untouched control as invalid on first paint.
  it("login > blocked social button > does not claim to be invalid before any tap", () => {
    renderLogin();
    const google = screen.getByRole("button", { name: "Google" });

    expect(google.getAttribute("aria-invalid")).toBeNull();
    // Not disabled either — the whole point is that the tap lands somewhere.
    expect(google.getAttribute("aria-disabled")).not.toBe("true");
  });

  it("login > tap Google without consent > unticked rows take the danger border", () => {
    renderLogin();
    const privacyRow = screen.getByTestId("legal-consent-row");
    const ageRow = screen.getByTestId("age-attestation-row");
    const resting = getComputedStyle(privacyRow).borderColor;

    fireEvent.click(screen.getByRole("button", { name: "Google" }));

    expect(getComputedStyle(privacyRow).borderColor).toBe(DANGER_RGB);
    expect(getComputedStyle(ageRow).borderColor).toBe(DANGER_RGB);
    expect(getComputedStyle(privacyRow).borderColor).not.toBe(resting);
  });

  it("login > ticking one box > clears that row's error and leaves the other red", () => {
    renderLogin();
    fireEvent.click(screen.getByRole("button", { name: "Google" }));

    fireEvent.click(screen.getByRole("checkbox", { name: PRIVACY_LABEL }));

    expect(getComputedStyle(screen.getByTestId("legal-consent-row")).borderColor)
      .not.toBe(DANGER_RGB);
    expect(getComputedStyle(screen.getByTestId("age-attestation-row")).borderColor)
      .toBe(DANGER_RGB);
    // Still blocked, so the prompt stays until both are accepted.
    expect(screen.getByTestId("legal-consent-error")).toBeTruthy();
  });

  it("login > accepting both after a blocked tap > clears the prompt and unblocks", async () => {
    renderLogin();
    fireEvent.click(screen.getByRole("button", { name: "Google" }));
    expect(signInWithSocialProvider).not.toHaveBeenCalled();
    expect(screen.getByTestId("legal-consent-error")).toBeTruthy();

    acceptSocialConsents();

    expect(screen.queryByTestId("legal-consent-error")).toBeNull();
    expect(
      getComputedStyle(screen.getByTestId("legal-consent-row")).borderColor,
    ).not.toBe(DANGER_RGB);
    fireEvent.click(screen.getByRole("button", { name: "Google" }));
    await waitFor(() => {
      expect(signInWithSocialProvider).toHaveBeenCalled();
    });
  });

  // #1477 — the highlight is useless if it lands off-screen. On a short viewport the
  // consent rows sit above the fold while the social grid is at the bottom, so the
  // blocked tap has to bring the blocking row to the user.
  it("login > blocked social tap > scrolls the blocking consent row into view", () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    renderLogin();

    fireEvent.click(screen.getByRole("button", { name: "Google" }));

    expect(scrollIntoView).toHaveBeenCalled();
    expect(scrollIntoView.mock.instances[0]).toBe(
      screen.getByTestId("legal-consent-row"),
    );
  });

  it("login > blocked tap with privacy already accepted > scrolls to the age row", () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    renderLogin();
    fireEvent.click(screen.getByRole("checkbox", { name: PRIVACY_LABEL }));

    fireEvent.click(screen.getByRole("button", { name: "Google" }));

    expect(scrollIntoView.mock.instances[0]).toBe(
      screen.getByTestId("age-attestation-row"),
    );
  });

  // The email sign-in phase hides the age row (`requiresAgeAttestation` is false for
  // an existing-user email sign-in) but social still mints accounts there, so it is
  // still gated on `ageAttested`. Without this, a blocked tap would point at a row
  // that does not exist and the user would have no way to unblock themselves.
  it("login > email phase > blocked social tap reveals the otherwise-hidden age row", () => {
    renderLogin();
    fireEvent.click(screen.getByRole("button", { name: "Use email instead" }));
    expect(screen.queryByTestId("age-attestation-row")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Google" }));

    const ageRow = screen.getByTestId("age-attestation-row");
    expect(ageRow).toBeTruthy();
    expect(getComputedStyle(ageRow).borderColor).toBe(DANGER_RGB);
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
