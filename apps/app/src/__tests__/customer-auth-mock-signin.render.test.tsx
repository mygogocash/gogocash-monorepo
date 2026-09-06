import { createElement, type ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const routerReplace = vi.fn();
vi.mock("expo-router", () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  useRouter: () => ({
    push: vi.fn(),
    replace: routerReplace,
    back: vi.fn(),
    navigate: vi.fn(),
  }),
  usePathname: () => "/login",
  useLocalSearchParams: () => ({}),
}));

vi.mock("@mobile/auth/firebaseSocialAuth", () => ({
  isFirebaseSocialProviderId: () => false,
  signInWithSocialProvider: vi.fn(),
  completeFirebaseSocialRedirect: vi.fn().mockResolvedValue(null),
}));
vi.mock("@mobile/auth/nativeGoogleAuth", () => ({
  GoogleSignInNotConfiguredError: class extends Error {},
  signInWithNativeGoogle: vi.fn(),
}));
vi.mock("@mobile/auth/nativeOAuthSignIn", () => ({
  NativeOAuthNotConfiguredError: class extends Error {},
  signInWithNativeOAuth: vi.fn(),
}));
vi.mock("@mobile/auth/firebaseLogin", () => ({
  exchangeFirebaseIdToken: vi.fn(),
  getFirebaseLoginExchangeErrorKind: () => null,
}));

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";
import { mobileSessionStorageKey } from "@mobile/auth/session";

const MOCK_BUTTON = "Sign in with mock account";

function renderLogin() {
  return render(
    createElement(
      ToastProvider,
      {},
      createElement(CustomerAuthScreen, { mode: "login" }),
    ),
  );
}

function enableMockSignIn() {
  vi.stubEnv("EXPO_PUBLIC_ENABLE_MOCK_SIGN_IN", "1");
  vi.stubEnv("EXPO_PUBLIC_MOCK_SESSION_TOKEN", "header.payload.signature");
  vi.stubEnv("EXPO_PUBLIC_MOCK_SESSION_USERNAME", "Mock Account");
}

beforeEach(() => {
  vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
  vi.stubEnv("EXPO_PUBLIC_API_URL", "http://localhost:8080");
  vi.stubEnv("EXPO_PUBLIC_FRONTEND_URL", "http://localhost:8081");
  window.localStorage.clear();
  routerReplace.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  window.localStorage.clear();
});

/**
 * The mock sign-in button is an authentication bypass. These cases prove it is
 * absent unless every guard passes — the default (no flag) must show nothing.
 */
describe("CustomerAuthScreen — mock sign-in button visibility", () => {
  it("given no flag set > then the button is absent (default off)", () => {
    renderLogin();
    expect(screen.queryByText(MOCK_BUTTON)).toBeNull();
  });

  it("given the flag on but no token > then the button is absent", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_MOCK_SIGN_IN", "1");
    renderLogin();
    expect(screen.queryByText(MOCK_BUTTON)).toBeNull();
  });

  it("given the production API host > then the button is absent even with flag and token", () => {
    enableMockSignIn();
    // A coherent production env — validateMobileEnv rejects mismatched halves.
    vi.stubEnv("EXPO_PUBLIC_APP_ENV", "production");
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://api.gogocash.co");
    vi.stubEnv("EXPO_PUBLIC_FRONTEND_URL", "https://app.gogocash.co");
    renderLogin();
    expect(screen.queryByText(MOCK_BUTTON)).toBeNull();
  });

  it("given a staging host > then the button is absent (local-only, not just non-prod)", () => {
    enableMockSignIn();
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://api-staging.gogocash.co");
    vi.stubEnv("EXPO_PUBLIC_FRONTEND_URL", "https://app-staging.gogocash.co");
    renderLogin();
    expect(screen.queryByText(MOCK_BUTTON)).toBeNull();
  });

  it("given every guard satisfied > then the button renders with an internal-use label", () => {
    enableMockSignIn();
    renderLogin();
    expect(screen.getByText(MOCK_BUTTON)).toBeTruthy();
    expect(screen.getByText(/internal use/i)).toBeTruthy();
  });
});

describe("CustomerAuthScreen — mock sign-in behaviour", () => {
  it("given the button is pressed > then it stores the session and navigates in", async () => {
    enableMockSignIn();
    renderLogin();

    fireEvent.click(screen.getByText(MOCK_BUTTON));

    await waitFor(() => {
      expect(window.localStorage.getItem(mobileSessionStorageKey)).toBeTruthy();
    });
    const stored = JSON.parse(
      window.localStorage.getItem(mobileSessionStorageKey) as string,
    );
    expect(stored.access_token).toBe("header.payload.signature");
    expect(stored.provider).toBe("mock_local");
    await waitFor(() => expect(routerReplace).toHaveBeenCalled());
  });

  it("does not require the consent checkboxes — it is a local developer shortcut", async () => {
    enableMockSignIn();
    renderLogin();

    fireEvent.click(screen.getByText(MOCK_BUTTON));

    await waitFor(() => {
      expect(window.localStorage.getItem(mobileSessionStorageKey)).toBeTruthy();
    });
  });
});
