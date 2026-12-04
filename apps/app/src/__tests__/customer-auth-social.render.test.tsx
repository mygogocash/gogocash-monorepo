import { createElement, type ReactNode } from "react";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const TERMS_EVIDENCE = {
  terms_content_sha256:
    "9b59603a1ff3551c7f5d599176f21fc7812552b1d9693c91e8b4df9475387454",
  terms_version: "2.2",
} as const;

// Native resolves to Google only, so the lone provider renders the full-width row
// variant and its accessible name carries that variant's label. WCAG 2.5.3 (Label
// in Name) requires the accessible name to contain the visible text, which now
// reads "Continue with Google" — querying the bare "Google" here would return
// null and let the omitted-provider assertions below pass vacuously. Web keeps
// the tile variant and the bare provider label.
const NATIVE_GOOGLE_BUTTON = { name: "Continue with Google" } as const;

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const platformState = { OS: "web" as "web" | "android" | "ios" };
// null keeps the test environment's own window width (the mobile layout).
const windowState = { width: null as number | null };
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
    useWindowDimensions: () => {
      const dimensions = actual.useWindowDimensions();
      return windowState.width === null
        ? dimensions
        : { ...dimensions, width: windowState.width };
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
  // Same no-op as the shared expo-router stub; Android renders reach
  // useSecureWindow's focus effect.
  useFocusEffect: () => undefined,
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

const { isNativeFacebookSignInEnabled, signInWithNativeFacebook } = vi.hoisted(
  () => ({
    isNativeFacebookSignInEnabled: vi.fn(),
    signInWithNativeFacebook: vi.fn(),
  }),
);
vi.mock("@mobile/auth/nativeFacebookAuth", () => ({
  NativeFacebookNotConfiguredError: class NativeFacebookNotConfiguredError extends Error {
    constructor(message = "Native Facebook sign-in is not configured") {
      super(message);
      this.name = "NativeFacebookNotConfiguredError";
    }
  },
  isNativeFacebookSignInEnabled: () => isNativeFacebookSignInEnabled(),
  signInWithNativeFacebook: (...args: unknown[]) =>
    signInWithNativeFacebook(...args),
}));

// A vi.fn stand-in, not named use*: called from the mock's plain functions, a hook-shaped
// name reads as a hook call to the rules-of-hooks lint.
const { appleSignInAvailableMock } = vi.hoisted(() => ({
  // Option B default: entitlement off → phone + email only on iOS.
  appleSignInAvailableMock: vi.fn(() => false),
}));
vi.mock("@mobile/auth/useNativeAppleSignInAvailable", () => ({
  isAppleSignInEntitlementEnabled: () => appleSignInAvailableMock(),
  useNativeAppleSignInAvailable: () => appleSignInAvailableMock(),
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
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://api-staging.gogocash.co");
    vi.stubEnv("EXPO_PUBLIC_FRONTEND_URL", "https://app-staging.gogocash.co");
    vi.stubEnv("EXPO_PUBLIC_FACEBOOK_APP_ID", "facebook-app-id");
    vi.stubEnv("EXPO_PUBLIC_FACEBOOK_CLIENT_TOKEN", "facebook-client-token");
    vi.stubEnv("EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID", "google-web-client-id");
    vi.stubEnv("EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID", "google-ios-client-id");
    vi.stubEnv("EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS", "facebook");
    window.localStorage.clear();
    resetPendingAgeAttestationForTests();
    routerPush.mockClear();
    routerReplace.mockClear();
    openURL.mockClear();
    signInWithSocialProvider.mockReset();
    completeFirebaseSocialRedirect.mockReset();
    signInWithNativeGoogle.mockReset();
    signInWithNativeFacebook.mockReset();
    isNativeFacebookSignInEnabled.mockReset();
    // Default build: no Meta config, so native Facebook is off unless a test turns it on.
    isNativeFacebookSignInEnabled.mockReturnValue(false);
    appleSignInAvailableMock.mockReset();
    appleSignInAvailableMock.mockReturnValue(false);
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
    windowState.width = null;
  });

  // #1477 — a blocked social tap used to be swallowed: the button was `disabled`,
  // so the press never reached a handler and nothing on screen explained why. The
  // gate itself is unchanged (Terms §3.1); only its presentation is.
  /*
   * Owner call 2026-08-06 — the gate is PREVENTIVE now. #1477 kept the button
   * tappable so a refused tap could explain itself; users reported not knowing the
   * consent was required until they hit that wall. The block is stated up front
   * instead, so these tests assert prevention rather than a good error.
   *
   * #1477's refusal path is deliberately kept in the screen as a second line of
   * defence. Its scroll resolver stays pinned as a pure function in
   * auth-consent-focus.test.ts, which is why the scroll-on-tap cases below became
   * prevention cases without losing that coverage.
   */
  // Owner call 2026-08-12 — back to the INTERACTIVE refusal (#1477 pattern):
  // the tap is reachable, never reaches the provider, and answers with the red
  // consent treatment plus the scroll-to-consent resolver.
  it("login > without consent > the tap is refused with the red consent treatment", () => {
    renderLogin();
    const google = screen.getByRole("button", { name: "Google" });

    expect(google.getAttribute("aria-disabled")).not.toBe("true");
    // The standing reason still shows BEFORE any interaction.
    expect(screen.getByTestId("legal-consent-hint")).toBeTruthy();

    fireEvent.click(google);
    fireEvent.click(screen.getByRole("button", { name: "Facebook" }));

    // The legal gate still holds — this is the assertion that matters.
    expect(signInWithSocialProvider).not.toHaveBeenCalled();
    // And the refusal explains itself in red.
    expect(screen.getByTestId("legal-consent-error")).toBeTruthy();
  });

  it("login > without consent > the standing reason is exposed to screen readers", () => {
    renderLogin();
    const google = screen.getByRole("button", { name: "Google" });

    // Interactive again (owner 2026-08-12): not announced as unavailable; the
    // standing reason plus the on-refusal alert carry the explanation.
    expect(google.getAttribute("aria-disabled")).not.toBe("true");
    expect(screen.getByTestId("legal-consent-hint").textContent).toBeTruthy();
  });

  /*
   * REVERSES #1477's "must not be dimmed". Its reasoning was sound for the design it
   * had: an INTERACTIVE control loses WCAG's inactive-component exemption, and
   * colors.muted on card is only 4.00:1 before dimming — 0.55 took it to ~1.95:1.
   *
   * The control is now genuinely inert, which qualifies for that exemption, so the
   * dim is legitimate here. It is also the signal that replaces learning by failure.
   */
  it("login > without consent > the button is NOT dimmed, because it is interactive", () => {
    renderLogin();
    const google = screen.getByRole("button", { name: "Google" });

    // #1477's WCAG reasoning applies again: an interactive control loses the
    // inactive-component exemption, so it must not be dimmed below contrast.
    expect(getComputedStyle(google).opacity).not.toBe("0.55");
    expect(google.getAttribute("aria-disabled")).not.toBe("true");
  });

  // aria-invalid is not in ARIA's supported-roles list for `button`, and RN drops it
  // on native. "Unavailable" is the honest state for an untouched control; "invalid"
  // is not, and that distinction survives the change to a preventive gate.
  it("login > without consent > never reports invalid", () => {
    renderLogin();
    const google = screen.getByRole("button", { name: "Google" });

    expect(google.getAttribute("aria-invalid")).toBeNull();
  });

  /*
   * Owner 2026-08-12: a refused tap paints BOTH consent rows with the danger
   * border; before any interaction they must look ordinary — the next action,
   * not an error already made.
   */
  it("login > refused tap > BOTH consent rows turn red (and are ordinary before)", () => {
    renderLogin();
    const privacyRow = screen.getByTestId("legal-consent-row");
    const ageRow = screen.getByTestId("age-attestation-row");

    // Ordinary before any interaction…
    expect(getComputedStyle(privacyRow).borderColor).not.toBe(DANGER_RGB);
    expect(getComputedStyle(ageRow).borderColor).not.toBe(DANGER_RGB);

    // …red after a refused social tap (owner 2026-08-12).
    fireEvent.click(screen.getByRole("button", { name: "Google" }));

    expect(getComputedStyle(privacyRow).borderColor).toBe(DANGER_RGB);
    expect(getComputedStyle(ageRow).borderColor).toBe(DANGER_RGB);
  });

  it("login > ticking only one box > stays blocked", () => {
    renderLogin();

    fireEvent.click(screen.getByRole("checkbox", { name: PRIVACY_LABEL }));

    expect(screen.getByTestId("legal-consent-hint")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Google" }));
    expect(signInWithSocialProvider).not.toHaveBeenCalled();
  });

  it("login > accepting both > unblocks without needing a refused tap first", async () => {
    renderLogin();

    acceptSocialConsents();

    const google = screen.getByRole("button", { name: "Google" });
    expect(google.getAttribute("aria-disabled")).not.toBe("true");
    expect(getComputedStyle(google).opacity).not.toBe("0.55");
    // The standing reason retires once it no longer applies.
    expect(screen.queryByTestId("legal-consent-hint")).toBeNull();

    fireEvent.click(google);
    await waitFor(() => {
      expect(signInWithSocialProvider).toHaveBeenCalled();
    });
  });

  /*
   * #1477 needed to scroll the blocking row into view because the user discovered
   * the block at the social grid, far below it. A gate that never lets the tap
   * happen removes that trip entirely — so no scroll should be provoked at all.
   * resolveBlockingConsentTestId stays pinned in auth-consent-focus.test.ts.
   */
  it("login > phone Enter without consent > refuses with the red treatment too", () => {
    // Review fix 2026-08-12: the phone field is typeable pre-consent, so an
    // Enter-key submit must refuse like a social tap — never die silently.
    renderLogin();
    const phone = screen.getByLabelText("Phone Number");
    fireEvent.change(phone, { target: { value: "0812345678" } });
    fireEvent.keyDown(phone, { key: "Enter", code: "Enter" });

    expect(screen.getByTestId("legal-consent-error")).toBeTruthy();
  });

  it("login > tapping a gated button > scrolls the blocking consent row into view", () => {
    // Owner 2026-08-12: the refusal explains itself AND moves the user to the
    // rows that unblock it (the #1477 resolver, pinned in auth-consent-focus).
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    renderLogin();

    fireEvent.click(screen.getByRole("button", { name: "Google" }));

    expect(scrollIntoView).toHaveBeenCalled();
    expect(signInWithSocialProvider).not.toHaveBeenCalled();
  });

  /*
   * The email sign-in phase hides the age row (`requiresAgeAttestation` is false for
   * an existing-user email sign-in) but social still mints accounts there, so it is
   * still gated on `ageAttested`.
   *
   * This is the case that made the preventive gate dangerous: with no refused tap to
   * reveal the row, the buttons would sit disabled while the checkbox that unblocks
   * them stayed off-screen — a dead end. The row is now revealed by the GATE.
   */
  it("login > email phase > the gate reveals the otherwise-hidden age row with no tap", () => {
    renderLogin();
    fireEvent.click(screen.getByRole("button", { name: "Use email instead" }));

    // Revealed because the gate is blocking on it, not because anything was refused.
    const ageRow = screen.getByTestId("age-attestation-row");
    expect(ageRow).toBeTruthy();
    expect(getComputedStyle(ageRow).borderColor).not.toBe(DANGER_RGB);
    fireEvent.click(screen.getByRole("button", { name: "Google" }));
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
        apiUrl: "https://api-staging.gogocash.co",
        country: "TH",
        idToken: "google-id-token",
        intent: "register",
        market: "TH",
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
        apiUrl: "https://api-staging.gogocash.co",
        country: "TH",
        idToken: "facebook-id-token",
        intent: "register",
        market: "TH",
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
        apiUrl: "https://api-staging.gogocash.co",
        country: "TH",
        idToken: "redirect-id-token",
        intent: "register",
        market: "TH",
      });
    });
    await waitFor(() => {
      expect(readStoredSession()?.access_token).toBe("backend-access-token");
    });
    expect(signInWithSocialProvider).not.toHaveBeenCalled();
  });

  it("native social > Android Meta SDK configured > shows Facebook next to Google", () => {
    // Withdrawn 2026-08-13 (#1777) when Facebook reached Firebase as a web-method
    // credential; back on 2026-10-19 through the Meta Android SDK, only when the
    // build carries it and its config. LINE stays hidden until its own SDK env;
    // Telegram stays browser-only.
    platformState.OS = "android";
    isNativeFacebookSignInEnabled.mockReturnValue(true);

    renderLogin();
    expect(screen.queryByRole("button", { name: "Facebook" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Google" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "LINE" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Telegram" })).toBeNull();
    expect(openURL).not.toHaveBeenCalled();
  });

  it("native social > tapping Facebook after age on android > uses the native Meta SDK, never the browser", async () => {
    platformState.OS = "android";
    isNativeFacebookSignInEnabled.mockReturnValue(true);
    signInWithNativeFacebook.mockResolvedValue({ idToken: "native-facebook-id-token" });

    renderLogin();
    acceptSocialConsents();
    fireEvent.click(screen.getByRole("button", { name: "Facebook" }));

    await waitFor(() => {
      expect(signInWithNativeFacebook).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(exchangeFirebaseIdToken).toHaveBeenCalledWith(
        expect.objectContaining({ idToken: "native-facebook-id-token", intent: "register" }),
      );
    });
    expect(signInWithSocialProvider).not.toHaveBeenCalled();
    expect(openURL).not.toHaveBeenCalled();
  });

  it("native social > Android LINE env > shows LINE next to Google", () => {
    platformState.OS = "android";
    vi.stubEnv("EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS", "line");
    vi.stubEnv("EXPO_PUBLIC_LINE_CHANNEL_ID", "2008237916");

    renderLogin();
    expect(screen.queryByRole("button", { name: "Google" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "LINE" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Facebook" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Telegram" })).toBeNull();
  });

  it("native social > solo provider > is a full-width row button, not a half-width tile", () => {
    // The shipped state: native filters to Google alone, and a fixed two-column
    // `width: "48%"` left it sitting in half a row with dead space beside it.
    //
    // This reads the COMPOSED geometry rather than the declarations. The auth
    // parity spec greps CustomerAuthScreen as text, so it cannot see which of
    // the three overlapping style objects on this pressable actually wins —
    // `socialButton`, then `socialButtonMobile` (clears the height, pins the
    // two-column basis), then `socialButtonRowMobile`. Order is the whole
    // behaviour, and only the rendered result proves it.
    platformState.OS = "android";

    renderLogin();

    const google = screen.getByRole("button", NATIVE_GOOGLE_BUTTON);
    const geometry = getComputedStyle(google);
    expect(geometry.flexBasis).toBe("100%");
    expect(geometry.height).toBe("44px");
  });

  it("native social > omits providers whose native SDK configuration is unavailable", () => {
    platformState.OS = "android";
    vi.stubEnv("EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID", "");
    isNativeFacebookSignInEnabled.mockReturnValue(false);

    renderLogin();

    expect(screen.queryByRole("button", { name: "Facebook" })).toBeNull();
    expect(screen.queryByRole("button", NATIVE_GOOGLE_BUTTON)).toBeNull();
    expect(screen.queryByRole("button", { name: "LINE" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Telegram" })).toBeNull();
    expect(screen.queryByText("Other ways to sign in")).toBeNull();
  });

  it("native social > iOS Option B (entitlement off) > phone and email only", () => {
    // Public 1.0 / Option B: no Sign In with Apple entitlement while org
    // enrollment is pending. Apple unavailable ⇒ Google coupled off (4.8).
    platformState.OS = "ios";
    appleSignInAvailableMock.mockReturnValue(false);
    isNativeFacebookSignInEnabled.mockReturnValue(true);

    renderLogin();

    expect(screen.queryByRole("button", { name: "Apple" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Google" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Facebook" })).toBeNull();
    expect(screen.queryByRole("button", { name: "LINE" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Telegram" })).toBeNull();
    expect(screen.queryByText("Other ways to sign in")).toBeNull();
    expect(openURL).not.toHaveBeenCalled();
  });

  it("native social > iOS Option A (entitlement on) > Apple first then Google only", () => {
    // App Review Guideline 4.8 (rejection 2026-08-13): offering a third-party
    // login service obliges an equivalent option, and Sign in with Apple is the
    // one Apple names. Google alone tripped the rule, so the interim fix removed
    // every provider on iOS; Apple's arrival restores Google alongside it.
    //
    // Facebook and LINE need their native SDK probes (off here) and Telegram a
    // browser-only flow — so this also pins that Apple did not reopen those.
    platformState.OS = "ios";
    appleSignInAvailableMock.mockReturnValue(true);
    isNativeFacebookSignInEnabled.mockReturnValue(false);

    renderLogin();

    expect(screen.queryByRole("button", { name: "Apple" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Google" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Facebook" })).toBeNull();
    expect(screen.queryByRole("button", { name: "LINE" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Telegram" })).toBeNull();
    expect(screen.queryByText("Other ways to sign in")).not.toBeNull();
    expect(openURL).not.toHaveBeenCalled();
  });

  it("native social > iOS Meta SDK configured > Facebook (Limited Login) after Apple", () => {
    platformState.OS = "ios";
    appleSignInAvailableMock.mockReturnValue(true);
    isNativeFacebookSignInEnabled.mockReturnValue(true);

    renderLogin();

    const names = screen
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"))
      .filter((label): label is string => label === "Apple" || label === "Facebook" || label === "Google");
    expect(names[0]).toBe("Apple");
    expect(names).toContain("Facebook");
    expect(names).toContain("Google");
  });

  it("native social > Android still omits Google when its client ID is unavailable", () => {
    platformState.OS = "android";
    vi.stubEnv("EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID", "");
    isNativeFacebookSignInEnabled.mockReturnValue(false);

    renderLogin();

    expect(screen.queryByRole("button", NATIVE_GOOGLE_BUTTON)).toBeNull();
    expect(screen.queryByText("Other ways to sign in")).toBeNull();
  });

  // iOS is absent from this matrix on purpose: it renders no Google tile at all
  // while Guideline 4.8 is unanswered, so an iOS case here could only ever
  // assert against a button that does not exist.
  it.each(["android"] as const)(
    "native social > tapping Google after age on %s > uses native Google Sign-In (not browser handoff)",
    async (platform) => {
      platformState.OS = platform;
      signInWithNativeGoogle.mockResolvedValue({
        idToken: "native-google-id-token",
      });

      renderLogin();
      acceptSocialConsents();
      fireEvent.click(screen.getByRole("button", NATIVE_GOOGLE_BUTTON));

      await waitFor(() => {
        expect(signInWithNativeGoogle).toHaveBeenCalled();
      });
      await waitFor(() => {
        expect(exchangeFirebaseIdToken).toHaveBeenCalledWith({
          ageAttested: true,
          termsEvidence: TERMS_EVIDENCE,
          apiUrl: "https://api-staging.gogocash.co",
          country: "TH",
          idToken: "native-google-id-token",
          intent: "register",
          market: "TH",
        });
      });
      expect(openURL).not.toHaveBeenCalled();
      expect(signInWithSocialProvider).not.toHaveBeenCalled();
    },
  );

  it("native social > Google Sign-In not configured > fails closed without Safari handoff", async () => {
    // Android: iOS no longer renders the tile (Guideline 4.8).
    platformState.OS = "android";
    signInWithNativeGoogle.mockRejectedValue(
      new GoogleSignInNotConfiguredError(),
    );

    renderLogin();
    acceptSocialConsents();
    fireEvent.click(screen.getByRole("button", NATIVE_GOOGLE_BUTTON));

    await waitFor(() => {
      expect(signInWithNativeGoogle).toHaveBeenCalled();
      expect(
        screen.getAllByText(
          "Sign-in is temporarily unavailable. Please try again later.",
        ),
      ).toHaveLength(1);
    });
    expect(openURL).not.toHaveBeenCalled();
    expect(exchangeFirebaseIdToken).not.toHaveBeenCalled();
  });

  it("native social > keeps Facebook hidden on Android when the Meta SDK is not configured", () => {
    platformState.OS = "android";
    isNativeFacebookSignInEnabled.mockReturnValue(false);

    renderLogin();

    expect(screen.queryByRole("button", { name: "Facebook" })).toBeNull();
    expect(screen.queryByRole("button", NATIVE_GOOGLE_BUTTON)).not.toBeNull();
  });

  it("disabled providers > Apple is not rendered in backend mode", () => {
    // Founder (2026-07-12): Apple/X/Microsoft disabled for launch.
    platformState.OS = "android";

    renderLogin();
    expect(screen.queryByRole("button", { name: "Apple" })).toBeNull();
  });

  it("web providers > Facebook, Google, LINE, and Telegram remain available", () => {
    platformState.OS = "web";

    renderLogin();
    expect(screen.queryByRole("button", { name: "Facebook" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Google" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "LINE" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Telegram" })).not.toBeNull();
  });

  // Owner call 2026-10-17: on tablet and desktop each provider gets its own
  // full-width "Continue with X" row. Two per row truncated the copy to
  // "Continue with Faceb…" and "Continue with Telegr…".
  it.each([
    ["tablet", 900],
    ["desktop", 1280],
  ])(
    "web providers > %s width > then each Continue-with button takes a full row",
    (_deviceClass, width) => {
      platformState.OS = "web";
      windowState.width = width;

      renderLogin();

      for (const provider of ["Facebook", "Google", "LINE", "Telegram"]) {
        const button = screen.getByRole("button", {
          name: `Continue with ${provider}`,
        });
        expect(getComputedStyle(button).flexBasis).toBe("100%");
      }
    },
  );

  // Owner call 2026-10-17, following Google's sign-in button guidance (logo
  // left-aligned by default, buttons of similar size and weight): every icon
  // sits in the same fixed slot at the left, so the icons form one column, and
  // the label centres on the whole button because an equal empty slot balances
  // the icon on the right. Centring icon + label as a group made the icons
  // zigzag, since each label is a different length.
  it.each([
    ["tablet", 900],
    ["desktop", 1280],
  ])(
    "web providers > %s width > then the icons share one column and the label centres on the button",
    (_deviceClass, width) => {
      platformState.OS = "web";
      windowState.width = width;

      renderLogin();

      for (const provider of ["Facebook", "Google", "LINE", "Telegram"]) {
        const name = `Continue with ${provider}`;
        const button = screen.getByRole("button", { name });
        const label = within(button).getByText(name);
        const iconSlot = button.firstElementChild as HTMLElement;
        const balanceSlot = button.lastElementChild as HTMLElement;

        expect(iconSlot).not.toBe(label);
        expect(balanceSlot).not.toBe(label);
        expect(getComputedStyle(iconSlot).width).toBe("20px");
        expect(getComputedStyle(balanceSlot).width).toBe("20px");
        expect(getComputedStyle(label).flexGrow).toBe("1");
        expect(getComputedStyle(label).textAlign).toBe("center");
        // Same height and type size as the Sign in button above the divider.
        expect(getComputedStyle(button).height).toBe("48px");
        expect(getComputedStyle(label).fontSize).toBe("15px");
      }
    },
  );

  it("disabled providers > Microsoft and X are not rendered in backend mode", () => {
    platformState.OS = "android";

    renderLogin();
    expect(screen.queryByRole("button", { name: "Microsoft" })).toBeNull();
    expect(screen.queryByRole("button", { name: "X" })).toBeNull();
  });
});
