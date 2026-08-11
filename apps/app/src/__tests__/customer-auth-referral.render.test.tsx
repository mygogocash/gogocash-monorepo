import { createElement, type ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The wiring the original referral bug hid in.
 *
 * `pending-referral.test.ts` proves the store keeps the code and that
 * `exchangeFirebaseIdToken` forwards one when handed it. Neither proves the
 * SCREEN ever hands it one — which is exactly the gap that let every Firebase
 * referral credit nobody while 57 referral tests stayed green. These tests
 * drive the real screen and assert on the argument it actually passes.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const platformState = { OS: "web" as "web" | "android" | "ios" };
vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    AccessibilityInfo: {
      ...actual.AccessibilityInfo,
      announceForAccessibility: vi.fn(),
    },
    Linking: { ...actual.Linking, openURL: vi.fn().mockResolvedValue(undefined) },
    get Platform() {
      return { ...actual.Platform, OS: platformState.OS };
    },
  };
});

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

const signInWithEmail = vi.fn();
const registerWithEmail = vi.fn();
vi.mock("@mobile/auth/emailPasswordAuth", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/auth/emailPasswordAuth")>();
  return {
    ...actual,
    signInWithEmail: (...args: unknown[]) => signInWithEmail(...args),
    registerWithEmail: (...args: unknown[]) => registerWithEmail(...args),
    sendEmailPasswordReset: vi.fn().mockResolvedValue(undefined),
  };
});

const signInWithSocialProvider = vi.fn();
vi.mock("@mobile/auth/firebaseSocialAuth", () => ({
  isFirebaseSocialProviderId: (id: string) =>
    ["facebook", "google", "apple", "x", "microsoft"].includes(id),
  signInWithSocialProvider: (...args: unknown[]) =>
    signInWithSocialProvider(...args),
  completeFirebaseSocialRedirect: vi.fn().mockResolvedValue(null),
}));

class GoogleSignInNotConfiguredError extends Error {}
vi.mock("@mobile/auth/nativeGoogleAuth", () => ({
  GoogleSignInNotConfiguredError,
  signInWithNativeGoogle: vi.fn(),
}));

class NativeOAuthNotConfiguredError extends Error {}
vi.mock("@mobile/auth/nativeOAuthSignIn", () => ({
  NativeOAuthNotConfiguredError,
  signInWithNativeOAuth: vi.fn(),
}));

const exchangeFirebaseIdToken = vi.fn();
vi.mock("@mobile/auth/firebaseLogin", () => ({
  exchangeFirebaseIdToken: (...args: unknown[]) =>
    exchangeFirebaseIdToken(...args),
  getFirebaseLoginExchangeErrorKind: () => null,
}));

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";
import { resetPendingAgeAttestationForTests } from "@mobile/auth/pendingAgeAttestation";
import {
  captureReferralId,
  peekPendingReferralId,
  type ReferralStore,
  resetPendingReferralForTests,
  setReferralStoreForTests,
} from "@mobile/auth/pendingReferral";

/** Synthetic referrer id — the shape `buildReferralInviteUrl` puts in the link. */
const ANN = "507f1f77bcf86cd799439011";

const PRIVACY_LABEL =
  "I have read and understand Privacy Notice and Terms of Service";
const AGE_LABEL =
  "I confirm I am at least 20 years of age and have legal capacity to enter into a binding contract under Thai law.";

function fakeStore(): ReferralStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: async (key: string) => map.get(key) ?? null,
    removeItem: async (key: string) => void map.delete(key),
    setItem: async (key: string, value: string) => void map.set(key, value),
  };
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

function openEmailForm() {
  renderLogin();
  fireEvent.click(screen.getByText("Use email instead"));
}

function fillEmailForm(email: string, password: string) {
  fireEvent.change(screen.getByPlaceholderText("Email address"), {
    target: { value: email },
  });
  fireEvent.change(screen.getByPlaceholderText("Password"), {
    target: { value: password },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: PRIVACY_LABEL }));
}

/** The referralId the screen actually handed to the exchange. */
function sentReferralId(): unknown {
  const [args] = exchangeFirebaseIdToken.mock.calls.at(-1) ?? [];
  return (args as { referralId?: unknown } | undefined)?.referralId;
}

describe("CustomerAuthScreen — referral code reaches the signup request", () => {
  let store: ReturnType<typeof fakeStore>;

  beforeEach(async () => {
    platformState.OS = "web";
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://api-staging.gogocash.co");
    window.localStorage.clear();

    signInWithEmail.mockReset();
    registerWithEmail.mockReset();
    signInWithSocialProvider.mockReset().mockResolvedValue({
      idToken: "google-id-token",
    });
    exchangeFirebaseIdToken.mockReset().mockResolvedValue({
      access_token: "backend-access-token",
      is_new_user: true,
      provider: "password",
    });
    routerReplace.mockClear();

    await resetPendingReferralForTests();
    store = fakeStore();
    setReferralStoreForTests(store);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    window.localStorage.clear();
    resetPendingAgeAttestationForTests();
    await resetPendingReferralForTests();
  });

  it("email create-account > forwards the pending referral code", async () => {
    captureReferralId(ANN);
    registerWithEmail.mockResolvedValue({ idToken: "new-id-token" });

    openEmailForm();
    fireEvent.click(screen.getByText("New to GoGoCash? Create an account"));
    fillEmailForm("new@example.com", "hunter22");
    fireEvent.click(screen.getByRole("checkbox", { name: AGE_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    await waitFor(() => {
      expect(exchangeFirebaseIdToken).toHaveBeenCalled();
    });
    expect(sentReferralId()).toBe(ANN);
  });

  it("email create-account > given no referral > sends none rather than an empty value", async () => {
    registerWithEmail.mockResolvedValue({ idToken: "new-id-token" });

    openEmailForm();
    fireEvent.click(screen.getByText("New to GoGoCash? Create an account"));
    fillEmailForm("new@example.com", "hunter22");
    fireEvent.click(screen.getByRole("checkbox", { name: AGE_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    await waitFor(() => {
      expect(exchangeFirebaseIdToken).toHaveBeenCalled();
    });
    expect(sentReferralId()).toBeUndefined();
  });

  it("email sign-in > never carries a referral — an existing account cannot be referred", async () => {
    captureReferralId(ANN);
    signInWithEmail.mockResolvedValue({ idToken: "email-id-token" });

    openEmailForm();
    fillEmailForm("user@example.com", "hunter22");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(exchangeFirebaseIdToken).toHaveBeenCalled();
    });
    expect(sentReferralId()).toBeUndefined();
    // Still banked — signing in must not spend the friend's invite.
    await expect(peekPendingReferralId()).resolves.toBe(ANN);
  });

  it("social create-account > forwards the pending referral code", async () => {
    captureReferralId(ANN);

    renderLogin();
    fireEvent.click(screen.getByRole("checkbox", { name: PRIVACY_LABEL }));
    fireEvent.click(screen.getByRole("checkbox", { name: AGE_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: "Google" }));

    await waitFor(() => {
      expect(exchangeFirebaseIdToken).toHaveBeenCalled();
    });
    expect(sentReferralId()).toBe(ANN);
  });

  it("consumes the referral once the backend confirms a new account", async () => {
    captureReferralId(ANN);
    registerWithEmail.mockResolvedValue({ idToken: "new-id-token" });

    openEmailForm();
    fireEvent.click(screen.getByText("New to GoGoCash? Create an account"));
    fillEmailForm("new@example.com", "hunter22");
    fireEvent.click(screen.getByRole("checkbox", { name: AGE_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    await waitFor(() => {
      expect(exchangeFirebaseIdToken).toHaveBeenCalled();
    });
    await waitFor(async () => {
      await expect(peekPendingReferralId()).resolves.toBeNull();
    });
  });

  it("keeps the referral when the backend reports an EXISTING account", async () => {
    // Phone and social both register through /auth/register, which also logs in
    // known identities. Burning the invite there would rob a later real signup
    // on the same device.
    captureReferralId(ANN);
    registerWithEmail.mockResolvedValue({ idToken: "new-id-token" });
    exchangeFirebaseIdToken.mockResolvedValue({
      access_token: "backend-access-token",
      is_new_user: false,
      provider: "password",
    });

    openEmailForm();
    fireEvent.click(screen.getByText("New to GoGoCash? Create an account"));
    fillEmailForm("returning@example.com", "hunter22");
    fireEvent.click(screen.getByRole("checkbox", { name: AGE_LABEL }));
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    await waitFor(() => {
      expect(exchangeFirebaseIdToken).toHaveBeenCalled();
    });
    await expect(peekPendingReferralId()).resolves.toBe(ANN);
  });
});
