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

    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, href: "https://app-staging.gogocash.co/login" },
      writable: true,
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: originalLocation,
    });
  });

  it("web > given nativeReturn=1 and provider=google > auto-starts Google and deep-links back with code+state", async () => {
    render(
      createElement(ToastProvider, {}, createElement(CustomerAuthScreen, { mode: "login" })),
    );

    await waitFor(() => {
      expect(signInWithSocialProvider).toHaveBeenCalledWith("google");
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

  it("web > given nativeReturn without auto provider > tapping Google still deep-links after success", async () => {
    searchParams.provider = undefined;

    render(
      createElement(ToastProvider, {}, createElement(CustomerAuthScreen, { mode: "login" })),
    );

    fireEvent.click(screen.getByRole("button", { name: "Google" }));

    await waitFor(() => {
      expect(mintMobileAuthHandoff).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(window.location.href).toContain("gogocash://auth/callback?code=");
    });
    expect(routerReplace).not.toHaveBeenCalled();
  });
});
