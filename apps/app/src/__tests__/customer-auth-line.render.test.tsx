import { createElement, type ReactNode } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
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

vi.mock("expo-router", () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    navigate: vi.fn(),
  }),
  usePathname: () => "/login",
  useLocalSearchParams: () => ({}),
  // Same no-op as the shared expo-router stub; Android renders reach
  // useSecureWindow's focus effect.
  useFocusEffect: () => undefined,
}));

const isLineLoginConfigured = vi.fn(() =>
  Boolean(process.env.EXPO_PUBLIC_LIFF_ID?.trim()),
);
const requestLineLogin = vi.fn();
const exchangeLineAuth = vi.fn();
const lineAuthUserMessages = {
  "account-disabled": "This GoGoCash account is disabled. Contact support.",
  "account-link-failed":
    "We couldn't link your LINE account. Please try again or contact support.",
  "provider-unavailable":
    "LINE sign-in is temporarily unavailable. Please try again.",
  "session-expired": "Your LINE sign-in expired. Start LINE sign-in again.",
  unknown: "We couldn't finish LINE sign-in. Please try again.",
} as const;
vi.mock("@mobile/auth/lineLogin", () => ({
  isLineLoginConfigured: () => isLineLoginConfigured(),
  requestLineLogin: (...args: unknown[]) => requestLineLogin(...args),
  exchangeLineAuth: (...args: unknown[]) => exchangeLineAuth(...args),
  getLineAuthUserMessage: (error: unknown) => {
    if (
      typeof error !== "object" ||
      error === null ||
      !("kind" in error) ||
      typeof error.kind !== "string"
    ) {
      return null;
    }
    return (
      lineAuthUserMessages[error.kind as keyof typeof lineAuthUserMessages] ??
      null
    );
  },
}));

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";
import {
  peekPendingAgeAttestation,
  peekPendingPrivacyAcceptance,
  resetPendingAgeAttestationForTests,
} from "@mobile/auth/pendingAgeAttestation";
import {
  resetPendingLineAuthErrorForTests,
  setPendingLineAuthError,
} from "@mobile/auth/pendingLineAuthError";

function renderLogin() {
  return render(
    createElement(
      ToastProvider,
      {},
      createElement(CustomerAuthScreen, { mode: "login" }),
    ),
  );
}

function attestAge() {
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

describe("CustomerAuthScreen — LINE platform guard", () => {
  beforeEach(() => {
    platformState.OS = "web";
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://api-staging.gogocash.co");
    vi.stubEnv("EXPO_PUBLIC_LIFF_ID", "");
    resetPendingAgeAttestationForTests();
    resetPendingLineAuthErrorForTests();
    window.localStorage.clear();
    window.sessionStorage.clear();
    isLineLoginConfigured.mockClear();
    requestLineLogin.mockReset();
    exchangeLineAuth.mockReset();
    openURL.mockClear();
    vi.stubEnv("EXPO_PUBLIC_FRONTEND_URL", "https://app-staging.gogocash.co");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    resetPendingAgeAttestationForTests();
    resetPendingLineAuthErrorForTests();
    window.localStorage.clear();
    window.sessionStorage.clear();
    platformState.OS = "web";
  });

  /*
   * LINE renders through the same SocialProviderButton as Google/Facebook, so it
   * inherits whatever consent treatment they get. #1477 gave it the
   * tap-explains-the-block behaviour; the owner-approved gate (2026-08-06) makes it
   * preventive instead, so LINE is inert until consent.
   *
   * The assertion that matters is unchanged and is the reason this test exists: the
   * handoff must never start without consent. LINE is the riskiest provider here
   * because a started handoff leaves the app entirely.
   */
  it("login > without age attestation > a LINE tap is refused and never hands off", () => {
    // Owner 2026-08-12: interactive refusal (#1477 pattern) — the tap lands,
    // never reaches LINE, and answers with the red consent treatment.
    renderLogin();
    const line = screen.getByRole("button", { name: "LINE" });
    expect(screen.getByTestId("legal-consent-hint")).toBeTruthy();

    fireEvent.click(line);

    expect(requestLineLogin).not.toHaveBeenCalled();
    expect(openURL).not.toHaveBeenCalled();
    expect(screen.getByTestId("legal-consent-error")).toBeTruthy();
  });

  it("native > LINE stays hidden because no provider-native flow exists", () => {
    platformState.OS = "android";

    renderLogin();

    expect(screen.queryByRole("button", { name: "LINE" })).toBeNull();
    expect(openURL).not.toHaveBeenCalled();
    expect(isLineLoginConfigured).not.toHaveBeenCalled();
    expect(requestLineLogin).not.toHaveBeenCalled();
  });

  it("web > given no LIFF id > reports Coming soon and does not start LINE login", async () => {
    renderLogin();
    attestAge();
    fireEvent.click(screen.getByRole("button", { name: "LINE" }));

    await waitFor(() => {
      expect(screen.getByText("Coming soon")).toBeTruthy();
    });
    expect(isLineLoginConfigured).toHaveBeenCalledOnce();
    expect(requestLineLogin).not.toHaveBeenCalled();
  });

  it("web > given the staging LIFF id > starts LINE login and exchanges with age attestation", async () => {
    vi.stubEnv("EXPO_PUBLIC_LIFF_ID", "2008237916-KY5oR5mW");
    requestLineLogin.mockResolvedValue({
      accessToken: "line-access-token",
      profile: { userId: "line-user" },
    });
    exchangeLineAuth.mockResolvedValue({
      access_token: "line-session",
      provider: "line",
    });

    renderLogin();
    attestAge();
    fireEvent.click(screen.getByRole("button", { name: "LINE" }));

    await waitFor(() => {
      expect(requestLineLogin).toHaveBeenCalledOnce();
    });
    await waitFor(() => {
      expect(exchangeLineAuth).toHaveBeenCalledWith({
        accessToken: "line-access-token",
        ageAttested: true,
        termsEvidence: TERMS_EVIDENCE,
        apiUrl: "https://api-staging.gogocash.co",
        country: "TH",
        market: "TH",
        profile: { userId: "line-user" },
      });
    });
    expect(isLineLoginConfigured).toHaveBeenCalledOnce();
    expect(screen.queryByText("Coming soon")).toBeNull();
  });

  it("web > given a pending invite > sends referral_id and burns it only on a new account", async () => {
    // The LINE button never forwarded the referral, so every LINE-path signup
    // credited nobody — the fault the Firebase paths had until 2026-08-11
    // (#2205). Read before `requestLineLogin()`, because on web that call
    // navigates the document away.
    const {
      captureReferralId,
      peekPendingReferralId,
      resetPendingReferralForTests,
      setReferralStoreForTests,
    } = await import("@mobile/auth/pendingReferral");
    const map = new Map<string, string>();
    setReferralStoreForTests({
      getItem: (key) => map.get(key) ?? null,
      removeItem: (key) => map.delete(key),
      setItem: (key, value) => map.set(key, value),
    });
    captureReferralId("K7M2QX");

    vi.stubEnv("EXPO_PUBLIC_LIFF_ID", "2008237916-KY5oR5mW");
    requestLineLogin.mockResolvedValue({
      accessToken: "line-access-token",
      profile: { userId: "line-user" },
    });
    exchangeLineAuth.mockResolvedValue({
      access_token: "line-session",
      is_new_user: true,
      provider: "line",
    });

    renderLogin();
    attestAge();
    fireEvent.click(screen.getByRole("button", { name: "LINE" }));

    await waitFor(() => {
      expect(exchangeLineAuth).toHaveBeenCalledWith(
        expect.objectContaining({ referralId: "K7M2QX" }),
      );
    });
    await waitFor(async () => {
      await expect(peekPendingReferralId()).resolves.toBeNull();
    });

    await resetPendingReferralForTests();
  });

  it.each([
    ["account-disabled", lineAuthUserMessages["account-disabled"]],
    ["provider-unavailable", lineAuthUserMessages["provider-unavailable"]],
    ["account-link-failed", lineAuthUserMessages["account-link-failed"]],
  ] as const)(
    "web > retained LIFF session with %s > shows scenario-specific recovery copy",
    async (kind, expectedCopy) => {
      vi.stubEnv("EXPO_PUBLIC_LIFF_ID", "2008237916-KY5oR5mW");
      requestLineLogin.mockResolvedValue({
        accessToken: "line-access-token",
        profile: { userId: "line-user" },
      });
      exchangeLineAuth.mockRejectedValue(
        Object.assign(new Error("safe typed LINE failure"), { kind }),
      );

      renderLogin();
      attestAge();
      fireEvent.click(screen.getByRole("button", { name: "LINE" }));

      await waitFor(() => {
        // Toast + sticky banner both carry the recovery copy (#1053).
        expect(screen.getAllByText(expectedCopy).length).toBeGreaterThanOrEqual(
          2,
        );
      });
      expect(
        screen.queryByText(
          "Could not complete your request. Please try again.",
        ),
      ).toBeNull();
      expect(screen.getByTestId("auth-provider-error-banner")).toBeTruthy();
      expect(screen.getByText("Could not sign in with LINE")).toBeTruthy();
    },
  );

  it("login > given parked LINE callback failure > shows sticky banner until dismissed", () => {
    setPendingLineAuthError({
      body: "Return to sign in and try LINE again.",
      kind: "session-expired",
      title: "LINE sign-in expired",
    });

    renderLogin();

    expect(screen.getByTestId("auth-provider-error-banner")).toBeTruthy();
    expect(screen.getByText("LINE sign-in expired")).toBeTruthy();
    expect(
      screen.getByText("Return to sign in and try LINE again."),
    ).toBeTruthy();

    fireEvent.click(screen.getByTestId("auth-provider-error-dismiss"));
    expect(screen.queryByTestId("auth-provider-error-banner")).toBeNull();
  });

  // #5166: the screen parks the member's two ticks in pending flags so they
  // cross a redirect (#1009). They only have to live until the attempt ends. A
  // refused or cancelled attempt that leaves them set pre-ticks both boxes for
  // the next person who opens sign-in in this tab.
  const PRIVACY_BOX =
    "I have read and understand Privacy Notice and Terms of Service";
  const AGE_BOX =
    "I confirm I am at least 20 years of age and have legal capacity to enter into a binding contract under Thai law.";
  type PendingConsent = { age: boolean; privacy: boolean };
  const HELD: PendingConsent = { age: true, privacy: true };
  const DROPPED: PendingConsent = { age: false, privacy: false };
  const pendingConsent = (): PendingConsent => ({
    age: peekPendingAgeAttestation(),
    privacy: peekPendingPrivacyAcceptance(),
  });
  const tickedBoxes = () => ({
    age: screen
      .getByRole("checkbox", { name: AGE_BOX })
      .getAttribute("aria-checked"),
    privacy: screen
      .getByRole("checkbox", { name: PRIVACY_BOX })
      .getAttribute("aria-checked"),
  });

  it("#5166 > given LINE refuses the sign-in > both pending flags are dropped, and the next mount shows both boxes unticked", async () => {
    vi.stubEnv("EXPO_PUBLIC_LIFF_ID", "2008237916-KY5oR5mW");
    requestLineLogin.mockResolvedValue({
      accessToken: "line-access-token",
      profile: { userId: "line-user" },
    });
    const seen: PendingConsent[] = [];
    exchangeLineAuth.mockImplementation(async () => {
      seen.push(pendingConsent());
      throw Object.assign(new Error("safe typed LINE failure"), {
        kind: "account-disabled",
      });
    });

    const { unmount } = renderLogin();
    attestAge();
    fireEvent.click(screen.getByRole("button", { name: "LINE" }));

    await waitFor(() => {
      expect(exchangeLineAuth).toHaveBeenCalledOnce();
    });
    // Held while the exchange was answering, or the drop below proves nothing.
    expect(seen).toEqual([HELD]);
    await waitFor(() => {
      expect(pendingConsent()).toEqual(DROPPED);
    });
    expect(screen.getByTestId("auth-provider-error-banner")).toBeTruthy();

    unmount();
    renderLogin();
    expect(tickedBoxes()).toEqual({ age: "false", privacy: "false" });
  });

  it("#5166 > given the member cancels LINE > both pending flags are dropped and nothing is said", async () => {
    vi.stubEnv("EXPO_PUBLIC_LIFF_ID", "2008237916-KY5oR5mW");
    const seen: PendingConsent[] = [];
    requestLineLogin.mockImplementation(async () => {
      seen.push(pendingConsent());
      throw Object.assign(new Error("LINE sign-in cancelled"), {
        code: "auth/user-cancelled",
      });
    });

    renderLogin();
    attestAge();
    fireEvent.click(screen.getByRole("button", { name: "LINE" }));

    await waitFor(() => {
      expect(requestLineLogin).toHaveBeenCalledOnce();
    });
    expect(seen).toEqual([HELD]);
    await waitFor(() => {
      expect(pendingConsent()).toEqual(DROPPED);
    });
    expect(screen.queryByTestId("auth-provider-error-banner")).toBeNull();
    expect(exchangeLineAuth).not.toHaveBeenCalled();
  });

  // The other half of the rule. On web `requestLineLogin()` navigates the page
  // to LINE and then THROWS LineLoginRedirectStartedError. That is a redirect
  // starting, not a refusal: the callback page reads the age flag on the way
  // back, so dropping it here would send a new member to the API unattested.
  it("#1009 > given LINE login hands the page to LINE > both pending flags stay for the callback that finishes the sign-in", async () => {
    vi.stubEnv("EXPO_PUBLIC_LIFF_ID", "2008237916-KY5oR5mW");
    requestLineLogin.mockImplementation(async () => {
      throw Object.assign(new Error("LINE login redirect started"), {
        name: "LineLoginRedirectStartedError",
      });
    });

    renderLogin();
    attestAge();
    fireEvent.click(screen.getByRole("button", { name: "LINE" }));

    await waitFor(() => {
      expect(requestLineLogin).toHaveBeenCalledOnce();
    });
    await act(async () => {});
    expect(pendingConsent()).toEqual(HELD);
    expect(exchangeLineAuth).not.toHaveBeenCalled();
  });
});
