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

// Same seam stubs as customer-auth-signin.render.test.tsx: device locale and
// navigation are not under test here.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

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

// Firebase plumbing seams — the live branch dynamic-imports these modules, so the
// mocks keep the real `firebase` package out of the render suite entirely.
const sendPhoneOtp = vi.fn();
const confirmPhoneOtp = vi.fn();
vi.mock("@mobile/auth/firebasePhoneAuth", () => ({
  clearPhoneOtpRecaptcha: vi.fn(),
  sendPhoneOtp: (phoneE164: string) => sendPhoneOtp(phoneE164),
  confirmPhoneOtp: (...args: unknown[]) => confirmPhoneOtp(...args),
  warmPhoneOtpRecaptcha: vi.fn(),
}));

const exchangeFirebaseIdToken = vi.fn();
const signOutRefusedFirebaseSignIn = vi.fn();
vi.mock("@mobile/auth/firebaseLogin", () => ({
  exchangeFirebaseIdToken: (...args: unknown[]) =>
    exchangeFirebaseIdToken(...args),
  signOutRefusedFirebaseSignIn: (...args: unknown[]) =>
    signOutRefusedFirebaseSignIn(...args),
  getFirebaseLoginExchangeErrorKind: (error: unknown) =>
    typeof error === "object" &&
    error !== null &&
    "kind" in error &&
    typeof error.kind === "string"
      ? error.kind
      : null,
  isPhoneLinkRequiredError: (error: unknown) =>
    typeof error === "object" &&
    error !== null &&
    "kind" in error &&
    error.kind === "phone-link-required",
}));

const signInWithSocialProvider = vi.fn();
const completeFirebaseSocialRedirect = vi.fn();
vi.mock("@mobile/auth/firebaseSocialAuth", () => ({
  isFirebaseSocialProviderId: () => true,
  signInWithSocialProvider: (...args: unknown[]) =>
    signInWithSocialProvider(...args),
  completeFirebaseSocialRedirect: (...args: unknown[]) =>
    completeFirebaseSocialRedirect(...args),
}));

const signInWithEmail = vi.fn();
vi.mock("@mobile/auth/emailPasswordAuth", () => ({
  registerWithEmail: vi.fn(),
  signInWithEmail: (...args: unknown[]) => signInWithEmail(...args),
}));

// Issue #250: genuine OTP-flow failures must be logged with the step that
// failed. Issue #1162: expected invalid/expired code outcomes must not become
// application exceptions. Mock the redacting telemetry client so both sides
// of that boundary stay testable (and keep Sentry out of the render suite).
const captureHandledException = vi.fn();
vi.mock("@mobile/observability/client", () => ({
  captureHandledException: (...args: unknown[]) =>
    captureHandledException(...args),
}));

const persistMobileSession = vi.hoisted(() => vi.fn());
vi.mock("@mobile/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/auth/session")>();
  return {
    ...actual,
    persistMobileSession: (...args: unknown[]) => persistMobileSession(...args),
  };
});

import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";
import { mobileSessionStorageKey } from "@mobile/auth/session";
import {
  peekPendingAgeAttestation,
  peekPendingPrivacyAcceptance,
  resetPendingAgeAttestationForTests,
  setPendingAgeAttestation,
  setPendingPrivacyAcceptance,
} from "@mobile/auth/pendingAgeAttestation";
import {
  markPendingFirebaseSocialRedirect,
  resetPendingFirebaseSocialRedirectForTests,
} from "@mobile/auth/pendingFirebaseSocialRedirect";
import {
  markYoureInDue,
  peekYoureInDue,
  resetYoureInLatchForTests,
} from "@mobile/screens/v2/auth/youreInLatch";

function readStoredSession(): Record<string, unknown> | null {
  const raw = window.localStorage.getItem(mobileSessionStorageKey);
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
}

function enterPhoneAndConsent(options?: { attestAge?: boolean }) {
  fireEvent.change(screen.getByPlaceholderText("Phone Number"), {
    target: { value: "0812346789" },
  });
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: "I have read and understand Privacy Notice and Terms of Service",
    }),
  );
  if (options?.attestAge) {
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "I confirm I am at least 20 years of age and have legal capacity to enter into a binding contract under Thai law.",
      }),
    );
  }
}

function submitPhone() {
  // /login phone is the create-account path — age attestation is required.
  enterPhoneAndConsent({ attestAge: true });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

function advanceResendCountdown() {
  for (let elapsed = 0; elapsed < 59; elapsed += 1) {
    act(() => {
      vi.advanceTimersByTime(1000);
    });
  }
}

function advanceSeconds(seconds: number) {
  for (let elapsed = 0; elapsed < seconds; elapsed += 1) {
    act(() => {
      vi.advanceTimersByTime(1000);
    });
  }
}

function expectButtonDisabled(button: HTMLElement, disabled: boolean) {
  if (disabled) {
    expect(button.getAttribute("aria-disabled")).toBe("true");
    return;
  }

  // React Native Web omits false ARIA attributes instead of serializing
  // `aria-disabled="false"`; enabled means it is anything except true.
  expect(button.getAttribute("aria-disabled")).not.toBe("true");
}

describe("CustomerAuthScreen — backend mode uses the real Firebase phone flow", () => {
  beforeEach(() => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://api-staging.gogocash.co");
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPendingAgeAttestationForTests();
    resetPendingFirebaseSocialRedirectForTests();
    routerPush.mockClear();
    routerReplace.mockClear();
    sendPhoneOtp.mockReset();
    confirmPhoneOtp.mockReset();
    exchangeFirebaseIdToken.mockReset();
    signOutRefusedFirebaseSignIn.mockReset();
    signOutRefusedFirebaseSignIn.mockResolvedValue(undefined);
    signInWithSocialProvider.mockReset();
    completeFirebaseSocialRedirect.mockReset();
    completeFirebaseSocialRedirect.mockResolvedValue(null);
    signInWithEmail.mockReset();
    captureHandledException.mockClear();
    persistMobileSession.mockReset();
    persistMobileSession.mockImplementation(
      async (session: Record<string, unknown>) => {
        window.localStorage.setItem(
          mobileSessionStorageKey,
          JSON.stringify(session),
        );
      },
    );
    sendPhoneOtp.mockResolvedValue({ confirm: vi.fn() });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPendingAgeAttestationForTests();
    resetPendingFirebaseSocialRedirectForTests();
  });

  it("backend mode > submitting a valid phone > sends a Firebase OTP to the normalized E164 number and shows the OTP step", async () => {
    render(createElement(CustomerAuthScreen, { mode: "login" }));

    submitPhone();

    // Live mode must request a real OTP (leading trunk 0 stripped for E164)
    // before showing the code-entry step. Eligibility is not a pre-SMS gate —
    // /login phone creates accounts for unknown numbers.
    await waitFor(() => {
      expect(sendPhoneOtp).toHaveBeenCalledWith("+66812346789");
    });
    await waitFor(() => {
      expect(screen.getByLabelText("Verification code")).toBeTruthy();
    });
    // No session may exist yet — the OTP has not been confirmed.
    expect(readStoredSession()).toBeNull();
  });

  it("#1057 > a too-short Thai national number shows local copy and never reaches Firebase", () => {
    render(createElement(CustomerAuthScreen, { mode: "login" }));

    const phoneInput = screen.getByPlaceholderText("Phone Number");
    fireEvent.change(phoneInput, {
      target: { value: "081234678" },
    });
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
    const submitButton = screen.getByRole("button", { name: "Sign in" });

    expectButtonDisabled(submitButton, true);
    fireEvent.click(submitButton);
    fireEvent.blur(phoneInput);
    expect(
      screen.getByText(
        "That phone number doesn't look valid. Check it and try again.",
      ),
    ).toBeTruthy();
    expect(sendPhoneOtp).not.toHaveBeenCalled();
    expect(captureHandledException).not.toHaveBeenCalled();
  });

  it("login > unknown phone with age attestation > sends OTP and registers the verified token", async () => {
    const confirmation = { confirm: vi.fn() };
    sendPhoneOtp.mockResolvedValue(confirmation);
    confirmPhoneOtp.mockResolvedValue({ idToken: "new-phone-id-token" });
    exchangeFirebaseIdToken.mockResolvedValue({
      access_token: "new-phone-session",
      provider: "phone",
      is_new_user: true,
      auth_flow: "register",
    });

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    submitPhone();

    await waitFor(() => {
      expect(sendPhoneOtp).toHaveBeenCalledWith("+66812346789");
    });
    expect(screen.getByLabelText("Verification code")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Verification code"), {
      target: { value: "654321" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    await waitFor(() => {
      expect(exchangeFirebaseIdToken).toHaveBeenCalledWith({
        ageAttested: true,
        termsEvidence: TERMS_EVIDENCE,
        apiUrl: "https://api-staging.gogocash.co",
        country: "TH",
        idToken: "new-phone-id-token",
        intent: "register",
        market: "TH",
      });
    });
    await waitFor(() => {
      expect(readStoredSession()?.access_token).toBe("new-phone-session");
    });
  });

  it("login mode > without age attestation > Sign in stays disabled", () => {
    render(createElement(CustomerAuthScreen, { mode: "login" }));
    enterPhoneAndConsent();
    const submitButton = screen.getByRole("button", { name: "Sign in" });
    expectButtonDisabled(submitButton, true);
    fireEvent.click(submitButton);
    expect(sendPhoneOtp).not.toHaveBeenCalled();
  });

  it("#325 > explicit registration with a new phone > skips eligibility and exchanges the verified token with register intent", async () => {
    const confirmation = { confirm: vi.fn() };
    sendPhoneOtp.mockResolvedValue(confirmation);
    confirmPhoneOtp.mockResolvedValue({ idToken: "new-phone-id-token" });
    exchangeFirebaseIdToken.mockResolvedValue({
      access_token: "new-phone-session",
      provider: "phone",
    });

    render(createElement(CustomerAuthScreen, { mode: "register" }));
    enterPhoneAndConsent({ attestAge: true });
    fireEvent.click(screen.getByRole("button", { name: "Sign up" }));

    await waitFor(() => {
      expect(sendPhoneOtp).toHaveBeenCalledWith("+66812346789");
    });
    expect(screen.getByLabelText("Verification code")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Verification code"), {
      target: { value: "654321" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    await waitFor(() => {
      expect(exchangeFirebaseIdToken).toHaveBeenCalledWith({
        ageAttested: true,
        termsEvidence: TERMS_EVIDENCE,
        apiUrl: "https://api-staging.gogocash.co",
        country: "TH",
        idToken: "new-phone-id-token",
        intent: "register",
        market: "TH",
      });
    });
  });

  it("register mode > without age attestation > Sign up stays disabled", () => {
    render(createElement(CustomerAuthScreen, { mode: "register" }));
    enterPhoneAndConsent();
    const submitButton = screen.getByRole("button", { name: "Sign up" });
    expectButtonDisabled(submitButton, true);
    fireEvent.click(submitButton);
    expect(sendPhoneOtp).not.toHaveBeenCalled();
  });

  it("backend mode > while the initial send is in flight > ignores a second submit", async () => {
    let resolveSend!: (confirmation: {
      confirm: ReturnType<typeof vi.fn>;
    }) => void;
    sendPhoneOtp.mockReturnValue(
      new Promise((resolve) => {
        resolveSend = resolve;
      }),
    );

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    enterPhoneAndConsent({ attestAge: true });
    const submitButton = screen.getByRole("button", { name: "Sign in" });

    fireEvent.click(submitButton);
    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(sendPhoneOtp).toHaveBeenCalledTimes(1);
    });
    expectButtonDisabled(submitButton, true);

    await act(async () => {
      resolveSend({ confirm: vi.fn() });
    });
    expect(screen.getByLabelText("Verification code")).toBeTruthy();
  });

  it("backend mode > while the initial send is pending > locks transitions and binds the OTP to the submitted identity", async () => {
    const confirmation = { confirm: vi.fn() };
    let resolveSend!: (value: typeof confirmation) => void;
    sendPhoneOtp.mockReturnValue(
      new Promise((resolve) => {
        resolveSend = resolve;
      }),
    );
    confirmPhoneOtp.mockResolvedValue({ idToken: "firebase-id-token" });
    exchangeFirebaseIdToken.mockResolvedValue({
      access_token: "t",
      provider: "firebase",
    });

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    enterPhoneAndConsent({ attestAge: true });
    const phoneInput = screen.getByPlaceholderText("Phone Number");
    const countryButton = screen.getByRole("button", { name: "Shopping in…" });
    const emailSwitch = screen.getByRole("button", {
      name: "Use email instead",
    });
    const socialButton = screen.getByRole("button", { name: "Google" });

    // Leave the menu open so a same-tick selection is available after submit.
    fireEvent.click(countryButton);
    const singaporeOption = screen.getByRole("menuitem", {
      name: "Singapore +65",
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect((phoneInput as HTMLInputElement).readOnly).toBe(true);
    expectButtonDisabled(countryButton, true);
    expectButtonDisabled(singaporeOption, true);
    expectButtonDisabled(emailSwitch, true);
    expectButtonDisabled(socialButton, true);

    // Programmatic events still reach handlers in tests, so ref guards must
    // reject these even before React's disabled state can protect the UI.
    fireEvent.change(phoneInput, { target: { value: "0999999999" } });
    fireEvent.click(singaporeOption);
    fireEvent.click(emailSwitch);
    fireEvent.click(socialButton);

    expect((phoneInput as HTMLInputElement).value).toBe("0812346789");
    expect(screen.queryByLabelText("Email address")).toBeNull();
    expect(signInWithSocialProvider).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(sendPhoneOtp).toHaveBeenCalledWith("+66812346789");
    });

    await act(async () => {
      resolveSend(confirmation);
    });

    expect(screen.getByText("+66 ******6789")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Verification code"), {
      target: { value: "654321" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    await waitFor(() => {
      expect(exchangeFirebaseIdToken).toHaveBeenCalledWith(
        expect.objectContaining({
          country: "TH",
          idToken: "firebase-id-token",
        }),
      );
    });
  });

  it("backend mode > while social sign-in is pending > blocks a phone send and phone/email edits", async () => {
    let resolveSocial!: (value: { idToken: string }) => void;
    signInWithSocialProvider.mockReturnValue(
      new Promise((resolve) => {
        resolveSocial = resolve;
      }),
    );
    exchangeFirebaseIdToken.mockResolvedValue({ access_token: "social-token" });

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    enterPhoneAndConsent({ attestAge: true });
    const phoneInput = screen.getByPlaceholderText("Phone Number");
    const submitButton = screen.getByRole("button", { name: "Sign in" });
    const emailSwitch = screen.getByRole("button", {
      name: "Use email instead",
    });
    const socialButton = screen.getByRole("button", { name: "Google" });

    fireEvent.click(socialButton);
    await waitFor(() => {
      expect(signInWithSocialProvider).toHaveBeenCalledWith("google");
    });

    expect((phoneInput as HTMLInputElement).readOnly).toBe(true);
    expectButtonDisabled(submitButton, true);
    expectButtonDisabled(emailSwitch, true);
    fireEvent.change(phoneInput, { target: { value: "0999999999" } });
    fireEvent.click(submitButton);
    fireEvent.click(emailSwitch);

    expect((phoneInput as HTMLInputElement).value).toBe("0812346789");
    expect(sendPhoneOtp).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Email address")).toBeNull();

    await act(async () => {
      resolveSocial({ idToken: "social-id-token" });
    });
    await waitFor(() => {
      expect(routerReplace).toHaveBeenCalledWith("/");
    });
  });

  // #4430: registration refuses a Google or Facebook login another account
  // already holds with EMAIL_LINK_REQUIRED, which the exchange maps to
  // "phone-link-required". The member is told what happened, not phone copy.
  const PHONE_LINK_COPY =
    "This verified phone number must be linked to an existing account.";
  const heldLoginRefusal = () =>
    Object.assign(new Error(PHONE_LINK_COPY), {
      kind: "phone-link-required",
      status: 401,
    });

  it.each([
    [
      "Google",
      "google",
      "This Google account is already used by a GoGoCash account. Sign in with your original method, then link Google from Profile.",
    ],
    [
      "Facebook",
      "facebook",
      "This Facebook account is already used by a GoGoCash account. Sign in with your original method, then link Facebook from Profile.",
    ],
  ])(
    "#4430 > given the API refuses a %s login another account holds > shows the held-login copy, not the phone copy",
    async (label, providerId, copy) => {
      signInWithSocialProvider.mockResolvedValue({
        idToken: "social-id-token",
      });
      exchangeFirebaseIdToken.mockRejectedValue(heldLoginRefusal());

      render(createElement(CustomerAuthScreen, { mode: "login" }));
      enterPhoneAndConsent({ attestAge: true });
      await act(async () => {});
      fireEvent.click(screen.getByRole("button", { name: label }));

      await waitFor(() => {
        expect(signInWithSocialProvider).toHaveBeenCalledWith(providerId);
      });
      expect((await screen.findAllByText(copy)).length).toBeGreaterThan(0);
      expect(screen.queryAllByText(PHONE_LINK_COPY)).toHaveLength(0);
      expect(persistMobileSession).not.toHaveBeenCalled();
    },
  );

  it("#4430 > given a web redirect returns a Google login another account holds > shows the held-login copy", async () => {
    completeFirebaseSocialRedirect.mockResolvedValue({
      idToken: "redirect-id-token",
    });
    exchangeFirebaseIdToken.mockRejectedValue(heldLoginRefusal());

    render(createElement(CustomerAuthScreen, { mode: "login" }));

    await waitFor(() => {
      expect(exchangeFirebaseIdToken).toHaveBeenCalled();
    });
    expect(
      (
        await screen.findAllByText(
          "This Google account is already used by a GoGoCash account. Sign in with your original method, then link Google from Profile.",
        )
      ).length,
    ).toBeGreaterThan(0);
    expect(screen.queryAllByText(PHONE_LINK_COPY)).toHaveLength(0);
    expect(signInWithSocialProvider).not.toHaveBeenCalled();
  });

  // #4430 pins from the review of #5164 (LOW-1). Each of these held back a
  // mutant that left every other test green: held-login copy for any exchange
  // refusal, and one provider's words for every redirect return.
  const GOOGLE_HELD_COPY =
    "This Google account is already used by a GoGoCash account. Sign in with your original method, then link Google from Profile.";

  it("#4430 > given the API refuses a social sign-in for another reason > shows its own words, never the held-login copy", async () => {
    signInWithSocialProvider.mockResolvedValue({
      idToken: "social-id-token",
    });
    exchangeFirebaseIdToken.mockRejectedValue(
      Object.assign(new Error("This account is disabled. Contact support."), {
        kind: "account-disabled",
        status: 403,
      }),
    );

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    enterPhoneAndConsent({ attestAge: true });
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Google" }));

    expect(
      (await screen.findAllByText("This account is disabled. Contact support."))
        .length,
    ).toBeGreaterThan(0);
    expect(screen.queryAllByText(GOOGLE_HELD_COPY)).toHaveLength(0);
    expect(screen.queryAllByText(PHONE_LINK_COPY)).toHaveLength(0);
  });

  it.each([
    [
      "facebook",
      "This Facebook account is already used by a GoGoCash account. Sign in with your original method, then link Facebook from Profile.",
    ],
    [
      "apple",
      "This sign-in is already used by a GoGoCash account. Sign in with your original method.",
    ],
  ])(
    "#4430 > given a web redirect marked %s returns a login another account holds > shows that provider's held-login copy",
    async (providerId, copy) => {
      markPendingFirebaseSocialRedirect(providerId);
      completeFirebaseSocialRedirect.mockResolvedValue({
        idToken: `${providerId}-redirect-id-token`,
      });
      exchangeFirebaseIdToken.mockRejectedValue(heldLoginRefusal());

      render(createElement(CustomerAuthScreen, { mode: "login" }));

      await waitFor(() => {
        expect(exchangeFirebaseIdToken).toHaveBeenCalled();
      });
      expect(completeFirebaseSocialRedirect).toHaveBeenCalledWith(
        expect.objectContaining({ providerId }),
      );
      expect((await screen.findAllByText(copy)).length).toBeGreaterThan(0);
      expect(screen.queryAllByText(PHONE_LINK_COPY)).toHaveLength(0);
      expect(screen.queryAllByText(GOOGLE_HELD_COPY)).toHaveLength(0);
    },
  );

  // #5166: the screen parks the member's two ticks in pending flags so they
  // cross a redirect (#1009). They only have to live until the attempt ends. A
  // refused or cancelled attempt that leaves them set pre-ticks both boxes for
  // the next person who opens sign-in in this tab or app session.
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
  const SIGNED_IN = {
    access_token: "backend-access-token",
    provider: "firebase",
  };

  it.each([
    ["Google", "google"],
    ["Facebook", "facebook"],
  ])(
    "#5166 > given the API refuses a %s sign-in > both pending flags are dropped, and the next mount shows both boxes unticked",
    async (label, providerId) => {
      signInWithSocialProvider.mockResolvedValue({
        idToken: "social-id-token",
      });
      const seen: PendingConsent[] = [];
      exchangeFirebaseIdToken.mockImplementation(async () => {
        seen.push(pendingConsent());
        throw heldLoginRefusal();
      });

      const { unmount } = render(
        createElement(CustomerAuthScreen, { mode: "login" }),
      );
      enterPhoneAndConsent({ attestAge: true });
      await act(async () => {});
      fireEvent.click(screen.getByRole("button", { name: label }));

      await waitFor(() => {
        expect(exchangeFirebaseIdToken).toHaveBeenCalledOnce();
      });
      expect(signInWithSocialProvider).toHaveBeenCalledWith(providerId);
      // Held while the exchange was answering, or the drop below proves nothing.
      expect(seen).toEqual([HELD]);
      await waitFor(() => {
        expect(pendingConsent()).toEqual(DROPPED);
      });

      unmount();
      render(createElement(CustomerAuthScreen, { mode: "login" }));
      expect(tickedBoxes()).toEqual({ age: "false", privacy: "false" });
    },
  );

  it.each([
    ["the web popup is closed", "auth/popup-closed-by-user"],
    ["the phone's account sheet is dismissed", "auth/user-cancelled"],
  ])(
    "#5166 > given %s > both pending flags are dropped and nothing is said",
    async (_case, code) => {
      const seen: PendingConsent[] = [];
      signInWithSocialProvider.mockImplementation(async () => {
        seen.push(pendingConsent());
        throw Object.assign(new Error("Sign-in cancelled"), { code });
      });

      render(createElement(CustomerAuthScreen, { mode: "login" }));
      enterPhoneAndConsent({ attestAge: true });
      await act(async () => {});
      fireEvent.click(screen.getByRole("button", { name: "Google" }));

      await waitFor(() => {
        expect(signInWithSocialProvider).toHaveBeenCalledWith("google");
      });
      expect(seen).toEqual([HELD]);
      await waitFor(() => {
        expect(pendingConsent()).toEqual(DROPPED);
      });
      expect(screen.queryByTestId("auth-provider-error-banner")).toBeNull();
      expect(exchangeFirebaseIdToken).not.toHaveBeenCalled();
    },
  );

  it("#5166 > after a refusal > this screen keeps its ticks, so the next tap goes straight through with the age attestation", async () => {
    signInWithSocialProvider.mockResolvedValue({
      idToken: "social-id-token",
    });
    exchangeFirebaseIdToken
      .mockRejectedValueOnce(heldLoginRefusal())
      .mockResolvedValueOnce(SIGNED_IN);

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    enterPhoneAndConsent({ attestAge: true });
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Google" }));

    expect(
      (await screen.findAllByText(GOOGLE_HELD_COPY)).length,
    ).toBeGreaterThan(0);
    expect(pendingConsent()).toEqual(DROPPED);
    // The member is still on this screen: only the parked flags went.
    expect(tickedBoxes()).toEqual({ age: "true", privacy: "true" });

    fireEvent.click(screen.getByRole("button", { name: "Google" }));

    await waitFor(() => {
      expect(exchangeFirebaseIdToken).toHaveBeenCalledTimes(2);
    });
    expect(signInWithSocialProvider).toHaveBeenCalledTimes(2);
    expect(exchangeFirebaseIdToken).toHaveBeenLastCalledWith(
      expect.objectContaining({
        ageAttested: true,
        idToken: "social-id-token",
        termsEvidence: TERMS_EVIDENCE,
      }),
    );
    await waitFor(() => {
      expect(readStoredSession()?.access_token).toBe("backend-access-token");
    });
    expect(pendingConsent()).toEqual(DROPPED);
  });

  // The other half of the rule, and the part no screen test held before: a
  // redirect that is starting is not a failure. The flags are what carry the
  // ticks to the document that finishes the sign-in.
  it("#1009 > given the Google redirect starts > both pending flags stay, and the return trip exchanges with the age attestation", async () => {
    signInWithSocialProvider.mockRejectedValue(
      Object.assign(new Error("Redirect pending"), {
        code: "auth/redirect-pending",
      }),
    );

    const { unmount } = render(
      createElement(CustomerAuthScreen, { mode: "login" }),
    );
    enterPhoneAndConsent({ attestAge: true });
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Google" }));

    await waitFor(() => {
      expect(signInWithSocialProvider).toHaveBeenCalledWith("google");
    });
    await act(async () => {});
    expect(pendingConsent()).toEqual(HELD);
    expect(screen.queryByTestId("auth-provider-error-banner")).toBeNull();

    // The return: a fresh document, the redirect marker, Firebase's result.
    unmount();
    markPendingFirebaseSocialRedirect("google");
    completeFirebaseSocialRedirect.mockResolvedValue({
      idToken: "redirect-id-token",
    });
    exchangeFirebaseIdToken.mockResolvedValue(SIGNED_IN);
    render(createElement(CustomerAuthScreen, { mode: "login" }));

    await waitFor(() => {
      expect(exchangeFirebaseIdToken).toHaveBeenCalledWith(
        expect.objectContaining({
          ageAttested: true,
          idToken: "redirect-id-token",
          termsEvidence: TERMS_EVIDENCE,
        }),
      );
    });
    await waitFor(() => {
      expect(readStoredSession()?.access_token).toBe("backend-access-token");
    });
    expect(pendingConsent()).toEqual(DROPPED);
  });

  describe("#5166 > a web redirect returns and the member cannot be signed in", () => {
    // What the document that left for Google left behind: the redirect marker
    // and the two pending flags.
    const arriveFromGoogle = () => {
      setPendingAgeAttestation(true);
      setPendingPrivacyAcceptance(true);
      markPendingFirebaseSocialRedirect("google");
    };

    it("given the API refuses the exchange > both pending flags are dropped, and the next mount shows both boxes unticked", async () => {
      arriveFromGoogle();
      completeFirebaseSocialRedirect.mockResolvedValue({
        idToken: "redirect-id-token",
      });
      const seen: PendingConsent[] = [];
      exchangeFirebaseIdToken.mockImplementation(async () => {
        seen.push(pendingConsent());
        throw heldLoginRefusal();
      });

      const { unmount } = render(
        createElement(CustomerAuthScreen, { mode: "login" }),
      );
      // The return carries the member's ticks onto the fresh screen.
      expect(tickedBoxes()).toEqual({ age: "true", privacy: "true" });

      await waitFor(() => {
        expect(exchangeFirebaseIdToken).toHaveBeenCalledOnce();
      });
      expect(seen).toEqual([HELD]);
      await waitFor(() => {
        expect(pendingConsent()).toEqual(DROPPED);
      });

      unmount();
      completeFirebaseSocialRedirect.mockResolvedValue(null);
      render(createElement(CustomerAuthScreen, { mode: "login" }));
      expect(tickedBoxes()).toEqual({ age: "false", privacy: "false" });
    });

    it("given Firebase returns nothing after the marker > both pending flags are dropped", async () => {
      arriveFromGoogle();
      completeFirebaseSocialRedirect.mockResolvedValue(null);

      render(createElement(CustomerAuthScreen, { mode: "login" }));
      expect(tickedBoxes()).toEqual({ age: "true", privacy: "true" });

      expect(
        (
          await screen.findAllByText(
            "Sign-in did not finish after you chose an account. Please try again. If it keeps happening, contact support.",
          )
        ).length,
      ).toBeGreaterThan(0);
      expect(pendingConsent()).toEqual(DROPPED);
      expect(exchangeFirebaseIdToken).not.toHaveBeenCalled();
    });

    it("given Firebase fails to read the redirect result > both pending flags are dropped", async () => {
      arriveFromGoogle();
      completeFirebaseSocialRedirect.mockRejectedValue(
        new Error("Network request failed"),
      );

      render(createElement(CustomerAuthScreen, { mode: "login" }));
      expect(tickedBoxes()).toEqual({ age: "true", privacy: "true" });

      expect(
        await screen.findByTestId("auth-provider-error-banner"),
      ).toBeTruthy();
      expect(pendingConsent()).toEqual(DROPPED);
      expect(exchangeFirebaseIdToken).not.toHaveBeenCalled();
    });
  });

  it("backend mode > while email sign-in is pending > blocks switching back to phone or starting social auth", async () => {
    let resolveEmail!: (value: { idToken: string }) => void;
    signInWithEmail.mockReturnValue(
      new Promise((resolve) => {
        resolveEmail = resolve;
      }),
    );
    exchangeFirebaseIdToken.mockResolvedValue({ access_token: "email-token" });

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "I have read and understand Privacy Notice and Terms of Service",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Use email instead" }));
    fireEvent.change(screen.getByLabelText("Email address"), {
      target: { value: "user@example.com" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "password123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(signInWithEmail).toHaveBeenCalledWith(
        "user@example.com",
        "password123",
      );
    });
    const phoneSwitch = screen.getByRole("button", {
      name: "Use phone number instead",
    });
    const socialButton = screen.getByRole("button", { name: "Google" });
    expectButtonDisabled(phoneSwitch, true);
    expectButtonDisabled(socialButton, true);

    fireEvent.click(phoneSwitch);
    fireEvent.click(socialButton);
    expect(screen.getByLabelText("Email address")).toBeTruthy();
    expect(screen.queryByPlaceholderText("Phone Number")).toBeNull();
    expect(signInWithSocialProvider).not.toHaveBeenCalled();

    await act(async () => {
      resolveEmail({ idToken: "email-id-token" });
    });
    await waitFor(() => {
      expect(routerReplace).toHaveBeenCalledWith("/");
    });
  });

  it("backend mode > submitting the received code > confirms it, exchanges the Firebase token, persists the session, and navigates", async () => {
    const confirmation = { confirm: vi.fn() };
    sendPhoneOtp.mockResolvedValue(confirmation);
    confirmPhoneOtp.mockResolvedValue({ idToken: "firebase-id-token" });
    exchangeFirebaseIdToken.mockResolvedValue({
      access_token: "backend-access-token",
      provider: "firebase",
    });

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    submitPhone();
    await waitFor(() => {
      expect(screen.getByLabelText("Verification code")).toBeTruthy();
    });

    // A real OTP is whatever Firebase sent — deliberately NOT 123456. Typing it
    // must not flash the demo-stub error.
    fireEvent.change(screen.getByLabelText("Verification code"), {
      target: { value: "654321" },
    });
    expect(screen.queryByText(/verification code is incorrect/i)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    await waitFor(() => {
      expect(confirmPhoneOtp).toHaveBeenCalledWith(confirmation, "654321");
    });
    await waitFor(() => {
      expect(exchangeFirebaseIdToken).toHaveBeenCalledWith({
        ageAttested: true,
        termsEvidence: TERMS_EVIDENCE,
        apiUrl: "https://api-staging.gogocash.co",
        country: "TH",
        idToken: "firebase-id-token",
        intent: "register",
        market: "TH",
      });
    });
    await waitFor(() => {
      expect(readStoredSession()?.access_token).toBe("backend-access-token");
    });
    expect(routerReplace).toHaveBeenCalledWith("/");
  });

  it("backend mode > new user after OTP > still enters the payment-setup funnel", async () => {
    const confirmation = { confirm: vi.fn() };
    sendPhoneOtp.mockResolvedValue(confirmation);
    confirmPhoneOtp.mockResolvedValue({ idToken: "firebase-id-token" });
    exchangeFirebaseIdToken.mockResolvedValue({
      access_token: "new-user-token",
      provider: "firebase",
      is_new_user: true,
    });

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    submitPhone();
    await waitFor(() => {
      expect(screen.getByLabelText("Verification code")).toBeTruthy();
    });
    fireEvent.change(screen.getByLabelText("Verification code"), {
      target: { value: "654321" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    await waitFor(() => {
      expect(routerReplace).toHaveBeenCalledWith("/method/create");
    });
  });

  it("backend mode > while persistence is pending > blocks change-phone and social transitions until the session finishes", async () => {
    let resolvePersist!: () => void;
    persistMobileSession.mockReturnValue(
      new Promise<void>((resolve) => {
        resolvePersist = resolve;
      }),
    );
    confirmPhoneOtp.mockResolvedValue({ idToken: "firebase-id-token" });
    exchangeFirebaseIdToken.mockResolvedValue({
      access_token: "backend-access-token",
      provider: "firebase",
    });

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    submitPhone();
    await waitFor(() => {
      expect(screen.getByLabelText("Verification code")).toBeTruthy();
    });
    fireEvent.change(screen.getByLabelText("Verification code"), {
      target: { value: "654321" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    await waitFor(() => {
      expect(persistMobileSession).toHaveBeenCalledTimes(1);
    });
    const changePhoneButton = screen.getByRole("button", {
      name: "Change phone number",
    });
    const socialButton = screen.getByRole("button", { name: "Google" });
    expectButtonDisabled(changePhoneButton, true);
    expectButtonDisabled(socialButton, true);

    fireEvent.click(changePhoneButton);
    fireEvent.click(socialButton);

    expect(screen.getByLabelText("Verification code")).toBeTruthy();
    expect(screen.queryByPlaceholderText("Phone Number")).toBeNull();
    expect(signInWithSocialProvider).not.toHaveBeenCalled();

    await act(async () => {
      resolvePersist();
    });
    await waitFor(() => {
      expect(routerReplace).toHaveBeenCalledWith("/");
    });
  });

  it("design mix > new user after OTP > lands on the new-member page (/welcome)", async () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "guideNewMember";
    try {
      const confirmation = { confirm: vi.fn() };
      sendPhoneOtp.mockResolvedValue(confirmation);
      confirmPhoneOtp.mockResolvedValue({ idToken: "firebase-id-token" });
      exchangeFirebaseIdToken.mockResolvedValue({
        access_token: "new-user-token",
        provider: "firebase",
        is_new_user: true,
      });

      render(createElement(CustomerAuthScreen, { mode: "login" }));
      submitPhone();
      await waitFor(() => {
        expect(screen.getByLabelText("Verification code")).toBeTruthy();
      });
      fireEvent.change(screen.getByLabelText("Verification code"), {
        target: { value: "654321" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Next" }));

      await waitFor(() => {
        expect(routerReplace).toHaveBeenCalledWith("/welcome");
      });
    } finally {
      process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    }
  });

  it("design mix off > new user after OTP > keeps today's funnel and never writes the new-member latch", async () => {
    // A latch left set beforehand stays as it was: with guideNewMember off the
    // sign-in neither sets nor clears it.
    resetYoureInLatchForTests();
    markYoureInDue();
    try {
      const confirmation = { confirm: vi.fn() };
      sendPhoneOtp.mockResolvedValue(confirmation);
      confirmPhoneOtp.mockResolvedValue({ idToken: "firebase-id-token" });
      exchangeFirebaseIdToken.mockResolvedValue({
        access_token: "new-user-token",
        provider: "firebase",
        is_new_user: true,
      });

      render(createElement(CustomerAuthScreen, { mode: "login" }));
      submitPhone();
      await waitFor(() => {
        expect(screen.getByLabelText("Verification code")).toBeTruthy();
      });
      fireEvent.change(screen.getByLabelText("Verification code"), {
        target: { value: "654321" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Next" }));

      await waitFor(() => {
        expect(routerReplace).toHaveBeenCalledWith("/method/create");
      });
      expect(routerReplace).not.toHaveBeenCalledWith("/welcome");
      expect(peekYoureInDue()).toBe(true);
    } finally {
      resetYoureInLatchForTests();
    }
  });

  async function reachOtpStepAndSubmit(code: string) {
    render(createElement(CustomerAuthScreen, { mode: "login" }));
    submitPhone();
    await waitFor(() => {
      expect(screen.getByLabelText("Verification code")).toBeTruthy();
    });
    // Full 6-digit paste/autofill auto-submits — no Next tap required.
    fireEvent.change(screen.getByLabelText("Verification code"), {
      target: { value: code },
    });
  }

  it("backend mode > given Firebase rejects the code > shows the OTP error, persists nothing, does not navigate", async () => {
    confirmPhoneOtp.mockRejectedValue(
      Object.assign(new Error("invalid"), {
        code: "auth/invalid-verification-code",
      }),
    );

    await reachOtpStepAndSubmit("999999");

    await waitFor(() => {
      expect(screen.getByText(/verification code is incorrect/i)).toBeTruthy();
    });
    expect(exchangeFirebaseIdToken).not.toHaveBeenCalled();
    expect(captureHandledException).not.toHaveBeenCalled();
    expect(readStoredSession()).toBeNull();
    expect(routerPush).not.toHaveBeenCalled();
  });

  // #5166 leftovers: phone never parks the flags itself, but it peeks them and
  // must still drop both when the OTP attempt ends — a prior abandoned social
  // redirect can leave them set in this tab. Seed after the OTP step is open so
  // mount hydration does not change the send path under test.
  it("#5166 > given a refused OTP while pending consent flags are set > both flags are dropped", async () => {
    confirmPhoneOtp.mockRejectedValue(
      Object.assign(new Error("invalid"), {
        code: "auth/invalid-verification-code",
      }),
    );

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    submitPhone();
    await waitFor(() => {
      expect(screen.getByLabelText("Verification code")).toBeTruthy();
    });
    setPendingAgeAttestation(true);
    setPendingPrivacyAcceptance(true);
    fireEvent.change(screen.getByLabelText("Verification code"), {
      target: { value: "999999" },
    });

    await waitFor(() => {
      expect(screen.getByText(/verification code is incorrect/i)).toBeTruthy();
    });
    await waitFor(() => {
      expect(peekPendingAgeAttestation()).toBe(false);
      expect(peekPendingPrivacyAcceptance()).toBe(false);
    });
  });

  it("#5166 > given a successful OTP while pending consent flags are set > both flags are dropped (privacy too)", async () => {
    confirmPhoneOtp.mockResolvedValue({ idToken: "phone-id-token" });
    exchangeFirebaseIdToken.mockResolvedValue({
      access_token: "phone-session",
      provider: "phone",
      is_new_user: true,
      auth_flow: "register",
    });

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    submitPhone();
    await waitFor(() => {
      expect(screen.getByLabelText("Verification code")).toBeTruthy();
    });
    setPendingAgeAttestation(true);
    setPendingPrivacyAcceptance(true);
    fireEvent.change(screen.getByLabelText("Verification code"), {
      target: { value: "654321" },
    });

    await waitFor(() => {
      expect(readStoredSession()?.access_token).toBe("phone-session");
    });
    expect(peekPendingAgeAttestation()).toBe(false);
    expect(peekPendingPrivacyAcceptance()).toBe(false);
  });

  it("backend mode > given Firebase says the code expired > tells the user to Resend, not retype", async () => {
    confirmPhoneOtp.mockRejectedValue(
      Object.assign(new Error("expired"), { code: "auth/code-expired" }),
    );

    await reachOtpStepAndSubmit("654321");

    await waitFor(() => {
      expect(screen.getByText(/verification code has expired/i)).toBeTruthy();
    });
    expect(screen.queryByText(/verification code is incorrect/i)).toBeNull();
    expect(exchangeFirebaseIdToken).not.toHaveBeenCalled();
    expect(captureHandledException).not.toHaveBeenCalled();
    // GH #1157: the copy names Resend as the remedy, so Resend must be tappable
    // right away instead of staying gated behind the 59s countdown.
    expectButtonDisabled(
      screen.getByRole("button", { name: "Resend ?" }),
      false,
    );
  });

  it("backend mode > given the app was backgrounded past the countdown > Resend unlocks on the first tick back (GH #1157)", async () => {
    vi.useFakeTimers();
    sendPhoneOtp.mockResolvedValueOnce({ confirm: vi.fn(), id: "first" });

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    submitPhone();
    await act(async () => {
      await Promise.resolve();
    });

    const resendButton = screen.getByRole("button", { name: "Resend ?" });
    expectButtonDisabled(resendButton, true);

    // Reading the SMS suspends the JS thread: the wall clock moves but no
    // timeout fires. A tick-counting countdown would still report ~59s left.
    act(() => {
      vi.setSystemTime(Date.now() + 60_000);
    });
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expectButtonDisabled(resendButton, false);
    expect(screen.getByText("00:00")).toBeTruthy();
  });

  it("backend mode > given SMS autofill pastes 6 digits > confirms without tapping Next", async () => {
    confirmPhoneOtp.mockResolvedValue({ idToken: "autofill-id-token" });
    exchangeFirebaseIdToken.mockResolvedValue({
      access_token: "autofill-session",
      provider: "firebase",
    });

    await reachOtpStepAndSubmit("654321");

    await waitFor(() => {
      expect(confirmPhoneOtp).toHaveBeenCalledWith(expect.anything(), "654321");
    });
    expect(screen.queryByRole("button", { name: "Next" })).toBeTruthy();
    await waitFor(() => {
      expect(readStoredSession()?.access_token).toBe("autofill-session");
    });
  });

  it("backend mode > given the backend exchange fails > retrying Next reuses the verified ID token", async () => {
    // Issue #250: a correct code failed at the /auth/log-in exchange and the
    // user was told their code was wrong. The exchange step must surface the
    // neutral sign-in failure copy and record which step failed.
    confirmPhoneOtp.mockResolvedValue({ idToken: "firebase-id-token" });
    exchangeFirebaseIdToken
      .mockRejectedValueOnce(new Error("Login failed with status 503."))
      .mockResolvedValueOnce({
        access_token: "retried-token",
        provider: "firebase",
      });

    await reachOtpStepAndSubmit("654321");

    await waitFor(() => {
      expect(
        screen.getByText("Could not sign in. Please try again."),
      ).toBeTruthy();
    });
    expect(screen.queryByText(/verification code is incorrect/i)).toBeNull();
    expect(captureHandledException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ feature: "phone-otp-login", step: "exchange" }),
    );
    expect(readStoredSession()).toBeNull();
    expect(routerPush).not.toHaveBeenCalled();

    // React Native Web copies `disabled` into its press responder in a passive effect a
    // scheduler task after the commit, so Next can look enabled while a click is still
    // ignored (#2219). The waitFor below gives that effect a loop turn before the click.
    const retryButton = screen.getByRole("button", { name: "Next" });
    await waitFor(() => {
      expectButtonDisabled(retryButton, false);
    });
    fireEvent.click(retryButton);

    await waitFor(() => {
      expect(readStoredSession()?.access_token).toBe("retried-token");
    });
    expect(confirmPhoneOtp).toHaveBeenCalledTimes(1);
    expect(exchangeFirebaseIdToken).toHaveBeenCalledTimes(2);
    expect(sendPhoneOtp).toHaveBeenCalledTimes(1);
    expect(signOutRefusedFirebaseSignIn).not.toHaveBeenCalled();
    expect(routerReplace).toHaveBeenCalledWith("/");
  });

  it("#332 > given a verified phone is not linked > shows original-method recovery instead of an OTP or system error", async () => {
    confirmPhoneOtp.mockResolvedValue({ idToken: "verified-phone-token" });
    exchangeFirebaseIdToken.mockRejectedValue(
      Object.assign(new Error("Phone sign-in needs account linking."), {
        kind: "phone-link-required",
        status: 401,
      }),
    );

    await reachOtpStepAndSubmit("654321");

    await waitFor(() => {
      expect(
        screen.getByText(
          "We can't sign you in with this phone number yet. Sign in with the method you used when creating your account, then link your phone from Profile > Verify Phone.",
        ),
      ).toBeTruthy();
    });
    expect(screen.queryByText(/verification code is incorrect/i)).toBeNull();
    expect(
      screen.queryByText("Could not sign in. Please try again."),
    ).toBeNull();
    expect(readStoredSession()).toBeNull();
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it.each([
    [
      "identity-verification",
      "We couldn't verify this sign-in. Please sign in again.",
    ],
    [
      "service-unavailable",
      "Sign-in is temporarily unavailable. Please try again later.",
    ],
  ] as const)(
    "#332 > given a %s exchange failure > shows its distinct recovery copy",
    async (kind, expectedCopy) => {
      confirmPhoneOtp.mockResolvedValue({ idToken: "verified-phone-token" });
      exchangeFirebaseIdToken.mockRejectedValue(
        Object.assign(new Error("safe typed exchange failure"), {
          kind,
          status: kind === "identity-verification" ? 401 : 503,
        }),
      );

      await reachOtpStepAndSubmit("654321");

      await waitFor(() => {
        expect(screen.getByText(expectedCopy)).toBeTruthy();
      });
      expect(
        screen.queryByText("Could not sign in. Please try again."),
      ).toBeNull();
      expect(readStoredSession()).toBeNull();
      expect(routerReplace).not.toHaveBeenCalled();
      // #2816 LOW-1: only an identity-verification refusal signs Firebase out.
      expect(signOutRefusedFirebaseSignIn).toHaveBeenCalledTimes(
        kind === "identity-verification" ? 1 : 0,
      );
      if (kind === "identity-verification") {
        // The refused sign-in is signed out, so Next confirms the code again.
        const retryButton = screen.getByRole("button", { name: "Next" });
        await waitFor(() => {
          expectButtonDisabled(retryButton, false);
        });
        fireEvent.click(retryButton);
        await waitFor(() => {
          expect(confirmPhoneOtp).toHaveBeenCalledTimes(2);
        });
      }
    },
  );

  it("#2816 > given the API says the phone sign-in is stale > asks for a new code, signs Firebase out and never re-sends that token", async () => {
    confirmPhoneOtp
      .mockResolvedValueOnce({ idToken: "stale-phone-token" })
      .mockResolvedValueOnce({ idToken: "new-code-token" });
    exchangeFirebaseIdToken
      .mockRejectedValueOnce(
        Object.assign(new Error("Phone sign-in is stale."), {
          kind: "phone-sign-in-stale",
          status: 401,
        }),
      )
      .mockResolvedValueOnce({
        access_token: "fresh-code-session",
        provider: "firebase",
      });

    await reachOtpStepAndSubmit("654321");

    await waitFor(() => {
      expect(
        screen.getByText(
          "Your phone sign-in has expired. Request a new code and try again.",
        ),
      ).toBeTruthy();
    });
    expect(signOutRefusedFirebaseSignIn).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByText("Could not sign in. Please try again."),
    ).toBeNull();
    // The copy names a new code as the remedy, so Resend is tappable now.
    expectButtonDisabled(
      screen.getByRole("button", { name: "Resend ?" }),
      false,
    );

    const retryButton = screen.getByRole("button", { name: "Next" });
    await waitFor(() => {
      expectButtonDisabled(retryButton, false);
    });
    fireEvent.click(retryButton);

    await waitFor(() => {
      expect(readStoredSession()?.access_token).toBe("fresh-code-session");
    });
    expect(confirmPhoneOtp).toHaveBeenCalledTimes(2);
    expect(exchangeFirebaseIdToken).toHaveBeenCalledTimes(2);
    expect(exchangeFirebaseIdToken).toHaveBeenLastCalledWith(
      expect.objectContaining({ idToken: "new-code-token" }),
    );
  });

  it("#2816 > given the API says the phone is not linked > signs Firebase out and the next Next confirms a code again", async () => {
    confirmPhoneOtp
      .mockResolvedValueOnce({ idToken: "verified-phone-token" })
      .mockResolvedValueOnce({ idToken: "second-phone-token" });
    exchangeFirebaseIdToken.mockRejectedValue(
      Object.assign(new Error("Phone sign-in needs account linking."), {
        kind: "phone-link-required",
        status: 401,
      }),
    );

    await reachOtpStepAndSubmit("654321");

    await waitFor(() => {
      expect(
        screen.getByText(
          "We can't sign you in with this phone number yet. Sign in with the method you used when creating your account, then link your phone from Profile > Verify Phone.",
        ),
      ).toBeTruthy();
    });
    expect(signOutRefusedFirebaseSignIn).toHaveBeenCalledTimes(1);

    const retryButton = screen.getByRole("button", { name: "Next" });
    await waitFor(() => {
      expectButtonDisabled(retryButton, false);
    });
    fireEvent.click(retryButton);

    await waitFor(() => {
      expect(exchangeFirebaseIdToken).toHaveBeenCalledTimes(2);
    });
    expect(confirmPhoneOtp).toHaveBeenCalledTimes(2);
    expect(exchangeFirebaseIdToken).toHaveBeenLastCalledWith(
      expect.objectContaining({ idToken: "second-phone-token" }),
    );
    // Let the second refusal settle before the test ends.
    await waitFor(() => {
      expect(signOutRefusedFirebaseSignIn).toHaveBeenCalledTimes(2);
    });
  });

  it("backend mode > given session persistence fails > retrying Next persists the cached session without reconfirming or re-exchanging", async () => {
    confirmPhoneOtp.mockResolvedValue({ idToken: "firebase-id-token" });
    exchangeFirebaseIdToken.mockResolvedValue({
      access_token: "backend-access-token",
      provider: "firebase",
    });
    persistMobileSession
      .mockRejectedValueOnce(new Error("storage unavailable"))
      .mockImplementationOnce(async (session: Record<string, unknown>) => {
        window.localStorage.setItem(
          mobileSessionStorageKey,
          JSON.stringify(session),
        );
      });

    await reachOtpStepAndSubmit("654321");

    await waitFor(() => {
      expect(
        screen.getByText("Could not sign in. Please try again."),
      ).toBeTruthy();
    });
    expect(captureHandledException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ feature: "phone-otp-login", step: "persist" }),
    );

    // React Native Web copies `disabled` into its press responder in a passive
    // effect a scheduler task after the commit, so Next can look enabled while a
    // click is still ignored (#2219). Settle before the retry click.
    const retryButton = screen.getByRole("button", { name: "Next" });
    await waitFor(() => {
      expectButtonDisabled(retryButton, false);
    });
    await act(async () => {});
    fireEvent.click(retryButton);

    await waitFor(() => {
      expect(readStoredSession()?.access_token).toBe("backend-access-token");
    });
    expect(confirmPhoneOtp).toHaveBeenCalledTimes(1);
    expect(exchangeFirebaseIdToken).toHaveBeenCalledTimes(1);
    expect(persistMobileSession).toHaveBeenCalledTimes(2);
  });

  it("backend mode > given confirm fails for a non-code reason (network) > shows the sign-in failure copy, not 'code incorrect', and files no error", async () => {
    confirmPhoneOtp.mockRejectedValue(
      Object.assign(new Error("network down"), {
        code: "auth/network-request-failed",
      }),
    );

    await reachOtpStepAndSubmit("654321");

    await waitFor(() => {
      expect(
        screen.getByText("Could not sign in. Please try again."),
      ).toBeTruthy();
    });
    expect(screen.queryByText(/verification code is incorrect/i)).toBeNull();
    // Founder decision (2026-10-23, option B): a dropped connection is not a
    // defect, so it stays out of Error Tracking; login_failed still counts it.
    expect(captureHandledException).not.toHaveBeenCalled();
    expect(readStoredSession()).toBeNull();
  });

  it("backend mode > given confirm fails for a non-code, non-network reason > then the failure is still filed", async () => {
    confirmPhoneOtp.mockRejectedValue(
      Object.assign(new Error("internal"), { code: "auth/internal-error" }),
    );

    await reachOtpStepAndSubmit("654321");

    await waitFor(() => {
      expect(
        screen.getByText("Could not sign in. Please try again."),
      ).toBeTruthy();
    });
    expect(captureHandledException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ feature: "phone-otp-login", step: "confirm" }),
    );
  });

  it("backend mode > resend waits for the countdown and ignores a second click while sending", async () => {
    vi.useFakeTimers();
    const firstConfirmation = { confirm: vi.fn(), id: "first" };
    const secondConfirmation = { confirm: vi.fn(), id: "second" };
    let resolveResend!: (confirmation: typeof secondConfirmation) => void;
    sendPhoneOtp.mockResolvedValueOnce(firstConfirmation);
    confirmPhoneOtp.mockResolvedValue({ idToken: "firebase-id-token" });
    exchangeFirebaseIdToken.mockResolvedValue({
      access_token: "t",
      provider: "firebase",
    });

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    submitPhone();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByLabelText("Verification code")).toBeTruthy();

    const resendButton = screen.getByRole("button", { name: "Resend ?" });
    expectButtonDisabled(resendButton, true);
    fireEvent.click(resendButton);
    expect(sendPhoneOtp).toHaveBeenCalledTimes(1);

    advanceResendCountdown();
    expectButtonDisabled(resendButton, false);

    sendPhoneOtp.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveResend = resolve;
      }),
    );
    fireEvent.click(resendButton);
    fireEvent.click(resendButton);

    // A fresh OTP goes to the same normalized number…
    expect(sendPhoneOtp).toHaveBeenCalledTimes(2);
    expectButtonDisabled(resendButton, true);
    expect(sendPhoneOtp).toHaveBeenLastCalledWith("+66812346789");

    await act(async () => {
      resolveResend(secondConfirmation);
    });
    vi.useRealTimers();

    // …and the replacement confirmation is what the next submit verifies against.
    fireEvent.change(screen.getByLabelText("Verification code"), {
      target: { value: "654321" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => {
      expect(confirmPhoneOtp).toHaveBeenCalledWith(
        secondConfirmation,
        "654321",
      );
    });
  });

  it("backend mode > a rate-limited resend > shows the error on the OTP step and blocks more sends", async () => {
    vi.useFakeTimers();
    sendPhoneOtp
      .mockResolvedValueOnce({ confirm: vi.fn() })
      .mockRejectedValueOnce(
        Object.assign(new Error("blocked"), { code: "auth/too-many-requests" }),
      );

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    submitPhone();
    await act(async () => {
      await Promise.resolve();
    });
    const resendButton = screen.getByRole("button", { name: "Resend ?" });
    advanceResendCountdown();

    fireEvent.click(resendButton);
    await act(async () => {
      await Promise.resolve();
    });

    expect(
      screen.getByText("Too many attempts. Please try again later."),
    ).toBeTruthy();
    expect(screen.getByText("05:00")).toBeTruthy();
    expectButtonDisabled(resendButton, true);
    fireEvent.click(resendButton);
    expect(sendPhoneOtp).toHaveBeenCalledTimes(2);
  });

  it("backend mode > a failed security check on resend > shows a 15 second retry gate", async () => {
    vi.useFakeTimers();
    sendPhoneOtp
      .mockResolvedValueOnce({ confirm: vi.fn(), id: "first" })
      .mockRejectedValueOnce(
        Object.assign(new Error("challenge failed"), {
          code: "auth/captcha-check-failed",
        }),
      )
      .mockResolvedValueOnce({ confirm: vi.fn(), id: "third" });

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    submitPhone();
    await act(async () => {
      await Promise.resolve();
    });
    const resendButton = screen.getByRole("button", { name: "Resend ?" });
    advanceResendCountdown();

    fireEvent.click(resendButton);
    await act(async () => {
      await Promise.resolve();
    });

    expect(
      screen.getByText(
        "Security check failed. Please close and reopen the app, then try again.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("00:15")).toBeTruthy();
    expectButtonDisabled(resendButton, true);
    fireEvent.click(resendButton);
    expect(sendPhoneOtp).toHaveBeenCalledTimes(2);

    advanceSeconds(14);
    expect(screen.getByText("00:01")).toBeTruthy();
    expectButtonDisabled(resendButton, true);

    advanceSeconds(1);
    expectButtonDisabled(resendButton, false);
    fireEvent.click(resendButton);
    expect(sendPhoneOtp).toHaveBeenCalledTimes(3);
  });

  it("backend mode > after a verified attempt fails downstream > a fresh resend clears the cached ID token", async () => {
    vi.useFakeTimers();
    const firstConfirmation = { confirm: vi.fn(), id: "first" };
    const secondConfirmation = { confirm: vi.fn(), id: "second" };
    sendPhoneOtp
      .mockResolvedValueOnce(firstConfirmation)
      .mockResolvedValueOnce(secondConfirmation);
    confirmPhoneOtp.mockResolvedValue({ idToken: "firebase-id-token" });
    exchangeFirebaseIdToken
      .mockRejectedValueOnce(new Error("temporary backend failure"))
      .mockResolvedValueOnce({ access_token: "t", provider: "firebase" });

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    submitPhone();
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.change(screen.getByLabelText("Verification code"), {
      target: { value: "654321" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(confirmPhoneOtp).toHaveBeenCalledTimes(1);

    advanceResendCountdown();
    fireEvent.click(screen.getByRole("button", { name: "Resend ?" }));
    await act(async () => {
      await Promise.resolve();
    });
    vi.useRealTimers();

    fireEvent.change(screen.getByLabelText("Verification code"), {
      target: { value: "123123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => {
      expect(confirmPhoneOtp).toHaveBeenCalledWith(
        secondConfirmation,
        "123123",
      );
    });
    expect(confirmPhoneOtp).toHaveBeenCalledTimes(2);
    expect(sendPhoneOtp).toHaveBeenCalledTimes(2);
  });
});
