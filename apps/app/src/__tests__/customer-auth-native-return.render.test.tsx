import { createElement, type ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    Platform: { ...actual.Platform, OS: "web" },
  };
});

const routerReplace = vi.fn();
const searchParams = vi.hoisted(() => ({
  callbackUrl: undefined as string | undefined,
  nativeReturn: undefined as string | undefined,
  provider: undefined as string | undefined,
}));

vi.mock("expo-router", () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  useRouter: () => ({
    push: vi.fn(),
    replace: routerReplace,
    back: vi.fn(),
    navigate: vi.fn(),
  }),
  usePathname: () => "/login",
  useLocalSearchParams: () => ({
    callbackUrl: searchParams.callbackUrl,
    nativeReturn: searchParams.nativeReturn,
    provider: searchParams.provider,
  }),
}));

const signInWithSocialProvider = vi.fn();
const completeFirebaseSocialRedirect = vi.fn();
vi.mock("@mobile/auth/firebaseSocialAuth", () => ({
  isFirebaseSocialProviderId: (id: string) =>
    ["facebook", "google", "apple", "x", "microsoft"].includes(id),
  signInWithSocialProvider: (...args: unknown[]) => signInWithSocialProvider(...args),
  completeFirebaseSocialRedirect: (...args: unknown[]) =>
    completeFirebaseSocialRedirect(...args),
}));

const exchangeFirebaseIdToken = vi.fn();
vi.mock("@mobile/auth/firebaseLogin", () => ({
  exchangeFirebaseIdToken: (...args: unknown[]) => exchangeFirebaseIdToken(...args),
}));

const mintMobileAuthHandoff = vi.fn();
vi.mock("@mobile/auth/nativeSocialBrowserHandoff", async () => {
  const actual = await vi.importActual<
    typeof import("@mobile/auth/nativeSocialBrowserHandoff")
  >("@mobile/auth/nativeSocialBrowserHandoff");
  return {
    ...actual,
    mintMobileAuthHandoff: (...args: unknown[]) => mintMobileAuthHandoff(...args),
  };
});

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";
import { resetPendingAgeAttestationForTests } from "@mobile/auth/pendingAgeAttestation";

function attestAge() {
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: "I confirm I am at least 20 years of age and have legal capacity to enter into a binding contract under Thai law.",
    }),
  );
}

describe("CustomerAuthScreen — nativeReturn web handoff", () => {
  const originalLocation = window.location;

  beforeEach(() => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://api-staging.gogocash.co");
    vi.stubEnv("EXPO_PUBLIC_FRONTEND_URL", "https://app-staging.gogocash.co");
    searchParams.callbackUrl = "/profile";
    searchParams.nativeReturn = "1";
    searchParams.provider = "google";
    routerReplace.mockClear();
    signInWithSocialProvider.mockReset();
    completeFirebaseSocialRedirect.mockReset();
    completeFirebaseSocialRedirect.mockResolvedValue(null);
    exchangeFirebaseIdToken.mockReset();
    mintMobileAuthHandoff.mockReset();
    signInWithSocialProvider.mockResolvedValue({ idToken: "google-id-token" });
    exchangeFirebaseIdToken.mockResolvedValue({
      access_token: "backend-access-token",
      provider: "google.com",
    });
    mintMobileAuthHandoff.mockResolvedValue({
      code: "a".repeat(64),
      state: "b".repeat(32),
    });
    sessionStorage.clear();
    resetPendingAgeAttestationForTests();

    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, href: "https://app-staging.gogocash.co/login" },
      writable: true,
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    sessionStorage.clear();
    resetPendingAgeAttestationForTests();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: originalLocation,
    });
  });

  it("web > given nativeReturn=1 and provider=google with age attestation > auto-starts Google and deep-links back with code+state", async () => {
    sessionStorage.setItem("gogocash.pendingAgeAttestation.v1", "1");

    render(
      createElement(ToastProvider, {}, createElement(CustomerAuthScreen, { mode: "login" })),
    );

    await waitFor(() => {
      expect(signInWithSocialProvider).toHaveBeenCalledWith("google", {
        forceRedirect: true,
      });
    });
    await waitFor(() => {
      expect(exchangeFirebaseIdToken).toHaveBeenCalledWith({
        ageAttested: true,
        apiUrl: "https://api-staging.gogocash.co",
        country: "TH",
        idToken: "google-id-token",
        intent: "register",
      });
    });
    await waitFor(() => {
      expect(mintMobileAuthHandoff).toHaveBeenCalledWith({
        accessToken: "backend-access-token",
        apiUrl: "https://api-staging.gogocash.co",
      });
    });
    await waitFor(() => {
      expect(window.location.href).toBe(
        `gogocash://auth/callback?code=${"a".repeat(64)}&state=${"b".repeat(32)}&callbackUrl=%2Fprofile`,
      );
    });
    expect(routerReplace).not.toHaveBeenCalled();
    expect(screen.queryByText("Coming soon")).toBeNull();
  });

  it("web > given nativeReturn=1 without age attestation > does not auto-start Google", async () => {
    render(
      createElement(ToastProvider, {}, createElement(CustomerAuthScreen, { mode: "login" })),
    );

    await waitFor(() => {
      expect(completeFirebaseSocialRedirect).toHaveBeenCalled();
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(signInWithSocialProvider).not.toHaveBeenCalled();
  });

  it("web > given nativeReturn=1 and a pending Firebase redirect > resumes that result and never auto-starts Google again", async () => {
    // Staging loop: return from Google lands on /login?provider=google&nativeReturn=1.
    // Auto-start used to race getRedirectResult and kick off a second OAuth.
    sessionStorage.setItem("gogocash.pendingAgeAttestation.v1", "1");
    let resolveRedirect: (value: { idToken: string } | null) => void = () => undefined;
    completeFirebaseSocialRedirect.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRedirect = resolve;
        }),
    );

    render(
      createElement(ToastProvider, {}, createElement(CustomerAuthScreen, { mode: "login" })),
    );

    // While redirect resume is in flight, nativeReturn must not start another OAuth.
    await waitFor(() => {
      expect(completeFirebaseSocialRedirect).toHaveBeenCalled();
    });
    expect(signInWithSocialProvider).not.toHaveBeenCalled();

    resolveRedirect({ idToken: "redirect-id-token" });

    await waitFor(() => {
      expect(exchangeFirebaseIdToken).toHaveBeenCalledWith({
        ageAttested: true,
        apiUrl: "https://api-staging.gogocash.co",
        country: "TH",
        idToken: "redirect-id-token",
        intent: "register",
      });
    });
    await waitFor(() => {
      expect(window.location.href).toContain("gogocash://auth/callback?code=");
    });
    expect(signInWithSocialProvider).not.toHaveBeenCalled();
  });

  it("web > given nativeReturn=1 after a prior auto-start in this tab > does not restart Google when redirect resume is empty", async () => {
    sessionStorage.setItem("gogocash.nativeReturn.autoStarted.google", "1");
    sessionStorage.setItem("gogocash.pendingAgeAttestation.v1", "1");
    completeFirebaseSocialRedirect.mockResolvedValue(null);

    render(
      createElement(ToastProvider, {}, createElement(CustomerAuthScreen, { mode: "login" })),
    );

    await waitFor(() => {
      expect(completeFirebaseSocialRedirect).toHaveBeenCalled();
    });
    // Give the ordered effect a tick — must stay idle for a manual tap.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(signInWithSocialProvider).not.toHaveBeenCalled();
    // #1118 — empty resume after leaving for Google must not be silent.
    await waitFor(() => {
      expect(screen.getByTestId("auth-provider-error-banner")).toBeTruthy();
    });
    expect(screen.getByText("Could not sign in with Google")).toBeTruthy();
    expect(
      screen.getByText(/Sign-in did not finish after you chose an account/i),
    ).toBeTruthy();
    expect(sessionStorage.getItem("gogocash.nativeReturn.autoStarted.google")).toBeNull();
  });

  it("web > given a pending Firebase social redirect marker and empty resume > shows sticky Google failure (#1118)", async () => {
    searchParams.nativeReturn = undefined;
    sessionStorage.setItem("gogocash.firebaseSocial.redirectPending.google", "1");
    sessionStorage.setItem("gogocash.pendingAgeAttestation.v1", "1");
    completeFirebaseSocialRedirect.mockResolvedValue(null);

    render(
      createElement(ToastProvider, {}, createElement(CustomerAuthScreen, { mode: "login" })),
    );

    await waitFor(() => {
      expect(screen.getByTestId("auth-provider-error-banner")).toBeTruthy();
    });
    expect(screen.getByText("Could not sign in with Google")).toBeTruthy();
    expect(signInWithSocialProvider).not.toHaveBeenCalled();
    expect(
      sessionStorage.getItem("gogocash.firebaseSocial.redirectPending.google"),
    ).toBeNull();
  });

  it("web > given nativeReturn without auto provider > tapping Google still deep-links after success", async () => {
    searchParams.provider = undefined;

    render(
      createElement(ToastProvider, {}, createElement(CustomerAuthScreen, { mode: "login" })),
    );
    attestAge();
    fireEvent.click(screen.getByRole("button", { name: "Google" }));

    await waitFor(() => {
      expect(signInWithSocialProvider).toHaveBeenCalledWith("google", {
        forceRedirect: true,
      });
    });
    await waitFor(() => {
      expect(mintMobileAuthHandoff).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(window.location.href).toContain("gogocash://auth/callback?code=");
    });
    expect(routerReplace).not.toHaveBeenCalled();
  });
});
