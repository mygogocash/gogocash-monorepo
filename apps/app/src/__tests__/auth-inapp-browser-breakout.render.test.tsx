import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const platformState = vi.hoisted(() => ({ OS: "web" as string }));
vi.mock("react-native/Libraries/Utilities/Platform", () => ({
  default: { OS: platformState.OS, select: (o: Record<string, unknown>) => o.web },
}));

const openUrlInExternalBrowser = vi.hoisted(() => vi.fn());
vi.mock("@mobile/account/socialLinkInAppBrowser", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  openUrlInExternalBrowser: (...args: unknown[]) =>
    openUrlInExternalBrowser(...args),
}));

const signInWithSocialProvider = vi.hoisted(() => vi.fn());
vi.mock("@mobile/auth/firebaseSocialAuth", () => ({
  isFirebaseSocialProviderId: () => true,
  signInWithSocialProvider: (...args: unknown[]) =>
    signInWithSocialProvider(...args),
}));

import { ToastProvider } from "@mobile/components/Toast";
import {
  captureReferralId,
  resetPendingReferralForTests,
  setReferralStoreForTests,
} from "@mobile/auth/pendingReferral";
import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";

const LINE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Line/14.2.0";
const SAFARI_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile Safari/604.1";

function setUserAgent(value: string) {
  Object.defineProperty(window.navigator, "userAgent", {
    configurable: true,
    get: () => value,
  });
}

function memoryStore() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    removeItem: (key: string) => map.delete(key),
    setItem: (key: string, value: string) => map.set(key, value),
  };
}

/**
 * Founder decision 2026-08-31: an invite lands on the web app, and in Thailand
 * those links are opened from LINE chats — so this screen runs inside LINE's
 * webview constantly. Google/Apple/Facebook cannot finish there (Firebase
 * popup/redirect is refused by embedded browsers), phone/email/LINE can.
 */
describe("sign-in breakout from an in-app browser", () => {
  beforeEach(() => {
    platformState.OS = "web";
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://api-staging.gogocash.co");
    vi.stubEnv("EXPO_PUBLIC_FRONTEND_URL", "https://app-staging.gogocash.co");
    setReferralStoreForTests(memoryStore());
    openUrlInExternalBrowser.mockReset().mockResolvedValue(true);
    signInWithSocialProvider.mockReset();
    window.localStorage.clear();
  });

  afterEach(async () => {
    await resetPendingReferralForTests();
    vi.unstubAllEnvs();
  });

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

  function renderLogin() {
    return render(
      createElement(
        ToastProvider,
        {},
        createElement(CustomerAuthScreen, { mode: "login" }),
      ),
    );
  }

  it("inside LINE > Google hands off to Safari and carries the invite", async () => {
    setUserAgent(LINE_UA);
    window.history.replaceState({}, "", "/login");
    captureReferralId("K7M2QX");

    renderLogin();
    attestAge();
    fireEvent.click(screen.getByRole("button", { name: "Google" }));

    await waitFor(() => {
      expect(openUrlInExternalBrowser).toHaveBeenCalledTimes(1);
    });
    // Safari is a different browser with its own storage: without the code on
    // the URL the referral would be silently lost at the moment of the jump.
    const [url] = openUrlInExternalBrowser.mock.calls[0] as [string];
    expect(url).toContain("ref=K7M2QX");
    // And the popup that cannot work is never attempted.
    expect(signInWithSocialProvider).not.toHaveBeenCalled();
  });

  it("inside ordinary Safari > Google signs in here, no hand-off", async () => {
    setUserAgent(SAFARI_UA);
    signInWithSocialProvider.mockResolvedValue({ idToken: "tok" });

    renderLogin();
    attestAge();
    fireEvent.click(screen.getByRole("button", { name: "Google" }));

    await waitFor(() => {
      expect(signInWithSocialProvider).toHaveBeenCalled();
    });
    expect(openUrlInExternalBrowser).not.toHaveBeenCalled();
  });
});
