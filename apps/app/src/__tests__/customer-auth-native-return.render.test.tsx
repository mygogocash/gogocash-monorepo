import { createElement, type ReactNode } from "react";
import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, Platform: { ...actual.Platform, OS: "web" } };
});

vi.mock("expo-router", () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  useRouter: () => ({
    back: vi.fn(),
    navigate: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
  }),
  usePathname: () => "/login",
  useLocalSearchParams: () => ({
    callbackUrl: "/profile",
    codeChallenge: "C".repeat(43),
    nativeReturn: "1",
    nativeState: "b".repeat(32),
    provider: "google",
  }),
}));

const completeFirebaseSocialRedirect = vi.fn();
const signInWithSocialProvider = vi.fn();
vi.mock("@mobile/auth/firebaseSocialAuth", () => ({
  completeFirebaseSocialRedirect: (...args: unknown[]) =>
    completeFirebaseSocialRedirect(...args),
  isFirebaseSocialProviderId: (id: string) => id === "google",
  signInWithSocialProvider: (...args: unknown[]) =>
    signInWithSocialProvider(...args),
}));

const mintMobileAuthHandoff = vi.fn();
vi.mock("@mobile/auth/nativeSocialBrowserHandoff", async () => {
  const actual = await vi.importActual<
    typeof import("@mobile/auth/nativeSocialBrowserHandoff")
  >("@mobile/auth/nativeSocialBrowserHandoff");
  return {
    ...actual,
    mintMobileAuthHandoff: (...args: unknown[]) =>
      mintMobileAuthHandoff(...args),
  };
});

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";
import { resetPendingAgeAttestationForTests } from "@mobile/auth/pendingAgeAttestation";

describe("CustomerAuthScreen — disabled browser-to-native auth handoff", () => {
  beforeEach(() => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://api-staging.gogocash.co");
    vi.stubEnv("EXPO_PUBLIC_FRONTEND_URL", "https://app-staging.gogocash.co");
    completeFirebaseSocialRedirect.mockReset();
    completeFirebaseSocialRedirect.mockResolvedValue(null);
    signInWithSocialProvider.mockReset();
    mintMobileAuthHandoff.mockReset();
    sessionStorage.clear();
    resetPendingAgeAttestationForTests();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    sessionStorage.clear();
    resetPendingAgeAttestationForTests();
  });

  it("rejects a crafted nativeReturn URL without starting OAuth or minting a session", async () => {
    sessionStorage.setItem("gogocash.pendingAgeAttestation.v1", "1");
    sessionStorage.setItem("gogocash.pendingPrivacyAcceptance.v1", "1");

    render(
      createElement(
        ToastProvider,
        {},
        createElement(CustomerAuthScreen, { mode: "login" }),
      ),
    );

    await waitFor(() => {
      expect(completeFirebaseSocialRedirect).toHaveBeenCalled();
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(signInWithSocialProvider).not.toHaveBeenCalled();
    expect(mintMobileAuthHandoff).not.toHaveBeenCalled();
  });
});
