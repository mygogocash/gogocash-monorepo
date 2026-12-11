import { StrictMode, createElement } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  confirmPhoneOtp: vi.fn(),
  fetchStepUpMethods: vi.fn(),
  getSession: vi.fn(),
  isLineInAppBrowser: vi.fn(() => false),
  isLineProofConfigured: vi.fn(() => true),
  isRestrictedInAppBrowser: vi.fn(() => false),
  isWebLineProofOrigin: vi.fn(() => true),
  linkVerifiedPhone: vi.fn(),
  pathname: "/profile/verify-phone",
  requestProof: vi.fn(),
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  sendPhoneOtpWithRecaptcha: vi.fn(),
  sessionSnapshot: {
    _id: "user-1" as string | undefined,
    access_token: "stored-backend-jwt",
    mobile: undefined as string | undefined,
  },
  updateSessionIfAccessTokenMatches: vi.fn(),
}));

const platformState = vi.hoisted(() => ({ OS: "web" as string }));

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    get Platform() {
      return { ...actual.Platform, OS: platformState.OS };
    },
  };
});

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("expo-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("expo-router")>();
  const mockedRouter = {
    ...actual.router,
    push: mocks.routerPush,
    replace: mocks.routerReplace,
  };
  return {
    ...actual,
    router: mockedRouter,
    usePathname: () => mocks.pathname,
    useRouter: () => mockedRouter,
  };
});

vi.mock("@mobile/account/socialLinkInAppBrowser", () => ({
  isRestrictedInAppBrowser: mocks.isRestrictedInAppBrowser,
}));

vi.mock("@mobile/auth/addSignInProof", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/auth/addSignInProof")>();
  return {
    ...actual,
    fetchStepUpMethods: mocks.fetchStepUpMethods,
  };
});

vi.mock("@mobile/auth/lineLogin", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/auth/lineLogin")>();
  return {
    ...actual,
    isLineProofConfigured: mocks.isLineProofConfigured,
  };
});

vi.mock("@mobile/auth/lineMiniApp", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/auth/lineMiniApp")>();
  return {
    ...actual,
    isLineInAppBrowser: mocks.isLineInAppBrowser,
  };
});

vi.mock("@mobile/auth/lineProofFlow", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/auth/lineProofFlow")>();
  return {
    ...actual,
    isWebLineProofOrigin: mocks.isWebLineProofOrigin,
  };
});

vi.mock("@mobile/auth/useFirebasePhoneRecaptcha", () => ({
  useFirebasePhoneRecaptcha: () => ({
    recaptchaModal: null,
    sendPhoneOtpWithRecaptcha: mocks.sendPhoneOtpWithRecaptcha,
  }),
}));

vi.mock("@mobile/auth/firebasePhoneAuth", () => ({
  confirmPhoneOtp: mocks.confirmPhoneOtp,
}));

vi.mock("@mobile/auth/phoneLink", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/auth/phoneLink")>();
  return {
    ...actual,
    linkVerifiedPhone: mocks.linkVerifiedPhone,
  };
});

vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({
    getSession: mocks.getSession,
    setSession: vi.fn(),
    updateSessionIfAccessTokenMatches: mocks.updateSessionIfAccessTokenMatches,
  }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => mocks.sessionSnapshot,
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api-staging.gogocash.co",
    appEnv: "staging",
    frontendUrl: "https://app-staging.gogocash.co",
    posthogHost: "",
    posthogKey: "",
    sentryDsn: "",
  }),
}));

vi.mock("@mobile/screens/guide/profileInfo/useAddSignInStepUp", () => ({
  useAddSignInStepUp: () => ({
    requestProof: mocks.requestProof,
    sheet: null,
  }),
}));

import { StepUpError } from "@mobile/auth/addSignInProof";
import {
  dropHeldLineProof,
  getHeldLineProof,
  holdLineProof,
  LINE_PROOF_HELD_MAX_MS,
  LINE_PROOF_SMS_WINDOW_MS,
  peekPhoneAddLineGate,
  requestPhoneAddLineGate,
  setLineWebProofClocksForTests,
} from "@mobile/auth/lineWebProof";
import { PhoneLinkError } from "@mobile/auth/phoneLink";
import {
  clearProfilePhoneAttempt,
  getProfilePhoneAttempt,
  setProfilePhoneAttempt,
} from "@mobile/auth/profilePhoneAttempt";
import { resolveMobileSessionAccountScope } from "@mobile/auth/session";
import { CustomerProfilePhoneScreen } from "@mobile/screens/CustomerProfilePhoneScreen";

const OWNER_SCOPE = resolveMobileSessionAccountScope({
  accessToken: "stored-backend-jwt",
  accountId: "user-1",
})!;

const PROOF_KEY = {
  addId: "phone_add",
  ownerScope: OWNER_SCOPE,
  purpose: "phone_add" as const,
};

const T0 = 1_760_000_000_000;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, reject, resolve };
}

describe("#3670 s3c-1b Part 3 — CustomerProfilePhoneScreen web LINE add-phone gate", () => {
  const clocks = { date: T0, mono: 10_000 };

  beforeEach(() => {
    clocks.date = T0;
    clocks.mono = 10_000;
    setLineWebProofClocksForTests({
      date: () => clocks.date,
      mono: () => clocks.mono,
    });
    window.history.replaceState(null, "", "/profile/verify-phone");
    mocks.pathname = "/profile/verify-phone";
    clearProfilePhoneAttempt();
    dropHeldLineProof();
    platformState.OS = "web";

    mocks.confirmPhoneOtp.mockReset();
    mocks.fetchStepUpMethods.mockReset();
    mocks.getSession.mockReset();
    mocks.isLineInAppBrowser.mockReset().mockReturnValue(false);
    mocks.isLineProofConfigured.mockReset().mockReturnValue(true);
    mocks.isRestrictedInAppBrowser.mockReset().mockReturnValue(false);
    mocks.isWebLineProofOrigin.mockReset().mockReturnValue(true);
    mocks.linkVerifiedPhone.mockReset();
    mocks.requestProof.mockReset().mockResolvedValue(null);
    mocks.routerPush.mockReset();
    mocks.routerReplace.mockReset();
    mocks.sendPhoneOtpWithRecaptcha.mockReset();
    mocks.updateSessionIfAccessTokenMatches.mockReset().mockResolvedValue(true);

    mocks.sessionSnapshot = {
      _id: "user-1",
      access_token: "stored-backend-jwt",
      mobile: undefined,
    };
    mocks.getSession.mockResolvedValue({
      _id: "user-1",
      access_token: "stored-backend-jwt",
      provider: "line",
      session_realm: "normal",
    });
    mocks.fetchStepUpMethods.mockResolvedValue(["line"]);
    mocks.sendPhoneOtpWithRecaptcha.mockResolvedValue({ confirm: vi.fn() });
    mocks.confirmPhoneOtp.mockResolvedValue({ idToken: "firebase-phone-token" });
    mocks.linkVerifiedPhone.mockResolvedValue({ mobile: "+66631234567" });
  });

  afterEach(() => {
    setLineWebProofClocksForTests(null);
    window.history.replaceState(null, "", "/");
    clearProfilePhoneAttempt();
    dropHeldLineProof();
  });

  it("blocks SMS while GET /auth/social-links is in flight, then shows the entry gate when LINE is listed", async () => {
    const methodsDeferred = deferred<string[]>();
    mocks.fetchStepUpMethods.mockReturnValueOnce(methodsDeferred.promise);

    render(createElement(CustomerProfilePhoneScreen, { mode: "phone" }));

    // While checking, Continue must refuse to send SMS.
    fireEvent.change(screen.getByPlaceholderText("08x xxx xxxx"), {
      target: { value: "063 123 4567" },
    });
    fireEvent.click(screen.getByText("Continue"));
    expect(mocks.sendPhoneOtpWithRecaptcha).not.toHaveBeenCalled();

    await act(async () => {
      methodsDeferred.resolve(["line"]);
      await methodsDeferred.promise;
    });

    expect(await screen.findByTestId("phone-add-line-gate")).toBeTruthy();
    expect(mocks.requestProof).toHaveBeenCalledWith({
      again: false,
      purpose: "phone_add",
      support: false,
      webLine: {
        addId: "phone_add",
        returnPath: "/profile/verify-phone",
      },
    });

    fireEvent.click(screen.getByText("Continue"));
    expect(mocks.sendPhoneOtpWithRecaptcha).not.toHaveBeenCalled();
  });

  it("skips the entry gate on non-LINE accounts, alias hosts, unconfigured proof LIFF, restricted non-LINE browsers, native apps, and accounts that already show a phone", async () => {
    // 1. Non-LINE account
    mocks.fetchStepUpMethods.mockResolvedValueOnce(["password"]);
    const first = render(
      createElement(CustomerProfilePhoneScreen, { mode: "phone" }),
    );
    await waitFor(() =>
      expect(mocks.fetchStepUpMethods).toHaveBeenCalledTimes(1),
    );
    expect(screen.queryByTestId("phone-add-line-gate")).toBeNull();
    fireEvent.change(screen.getByPlaceholderText("08x xxx xxxx"), {
      target: { value: "063 123 4567" },
    });
    fireEvent.click(screen.getByText("Continue"));
    await waitFor(() =>
      expect(mocks.sendPhoneOtpWithRecaptcha).toHaveBeenCalledTimes(1),
    );
    first.unmount();

    // 2. Alias host
    mocks.fetchStepUpMethods.mockClear();
    mocks.isWebLineProofOrigin.mockReturnValueOnce(false);
    render(createElement(CustomerProfilePhoneScreen, { mode: "phone" })).unmount();
    expect(mocks.fetchStepUpMethods).not.toHaveBeenCalled();

    // 3. Unconfigured proof LIFF id
    mocks.isLineProofConfigured.mockReturnValueOnce(false);
    render(createElement(CustomerProfilePhoneScreen, { mode: "phone" })).unmount();
    expect(mocks.fetchStepUpMethods).not.toHaveBeenCalled();

    // 4. Restricted non-LINE in-app browser (e.g. Facebook WebView)
    mocks.isRestrictedInAppBrowser.mockReturnValueOnce(true);
    mocks.isLineInAppBrowser.mockReturnValueOnce(false);
    render(createElement(CustomerProfilePhoneScreen, { mode: "phone" })).unmount();
    expect(mocks.fetchStepUpMethods).not.toHaveBeenCalled();

    // 5. Native apps (iOS and Android)
    for (const os of ["ios", "android"]) {
      platformState.OS = os;
      render(createElement(CustomerProfilePhoneScreen, { mode: "phone" })).unmount();
      expect(mocks.fetchStepUpMethods).not.toHaveBeenCalled();
    }
    platformState.OS = "web";

    // 6. Account already shows a valid phone
    mocks.sessionSnapshot = {
      _id: "user-1",
      access_token: "stored-backend-jwt",
      mobile: "+66812345678",
    };
    render(createElement(CustomerProfilePhoneScreen, { mode: "phone" })).unmount();
    expect(mocks.fetchStepUpMethods).not.toHaveBeenCalled();
  });

  it("does not deadlock in checking for a legacy opaque backend session with no resolvable ownerScope", async () => {
    mocks.sessionSnapshot = {
      _id: undefined,
      access_token: "opaque-legacy-token",
      mobile: undefined,
    };
    mocks.getSession.mockResolvedValue({
      access_token: "opaque-legacy-token",
      provider: "line",
      session_realm: "normal",
    });

    render(createElement(CustomerProfilePhoneScreen, { mode: "phone" }));
    fireEvent.change(screen.getByPlaceholderText("08x xxx xxxx"), {
      target: { value: "063 123 4567" },
    });
    fireEvent.click(screen.getByText("Continue"));

    await waitFor(() =>
      expect(mocks.sendPhoneOtpWithRecaptcha).toHaveBeenCalledWith(
        "+66631234567",
      ),
    );
    expect(mocks.fetchStepUpMethods).not.toHaveBeenCalled();
  });

  it("falls back to today's behaviour when GET /auth/social-links fails on first arrival, but keeps gate locked if forcedGate was set", async () => {
    mocks.fetchStepUpMethods.mockRejectedValueOnce(new Error("network down"));

    const first = render(
      createElement(CustomerProfilePhoneScreen, { mode: "phone" }),
    );
    await waitFor(() =>
      expect(mocks.fetchStepUpMethods).toHaveBeenCalledTimes(1),
    );
    expect(screen.queryByTestId("phone-add-line-gate")).toBeNull();
    fireEvent.change(screen.getByPlaceholderText("08x xxx xxxx"), {
      target: { value: "063 123 4567" },
    });
    fireEvent.click(screen.getByText("Continue"));
    await waitFor(() =>
      expect(mocks.sendPhoneOtpWithRecaptcha).toHaveBeenCalledTimes(1),
    );
    first.unmount();

    // When forcedGate was set by PhoneOtpScreen, a transient social-links error
    // keeps the entry gate active so another SMS is never wasted.
    mocks.sendPhoneOtpWithRecaptcha.mockClear();
    requestPhoneAddLineGate(OWNER_SCOPE, { expired: true });
    mocks.fetchStepUpMethods.mockRejectedValueOnce(new Error("network down"));
    render(createElement(CustomerProfilePhoneScreen, { mode: "phone" }));

    expect(await screen.findByTestId("phone-add-line-gate")).toBeTruthy();
    expect(
      screen.getByText("This confirmation expired. Start again."),
    ).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("08x xxx xxxx"), {
      target: { value: "063 123 4567" },
    });
    fireEvent.click(screen.getByText("Continue"));
    expect(mocks.sendPhoneOtpWithRecaptcha).not.toHaveBeenCalled();
  });

  it("happy path: fresh held proof enables ONE SMS and sends reauthProof on the first linkVerifiedPhone call, then drops it", async () => {
    holdLineProof(PROOF_KEY, "line-reauth-proof-1");

    const phoneView = render(
      createElement(CustomerProfilePhoneScreen, { mode: "phone" }),
    );
    expect(
      screen.getByText("Confirmed with LINE. Add your number now."),
    ).toBeTruthy();
    expect(mocks.requestProof).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText("08x xxx xxxx"), {
      target: { value: "063 123 4567" },
    });
    // Same-frame double-tap sends at most ONE SMS.
    const continueButton = screen.getByText("Continue");
    fireEvent.click(continueButton);
    fireEvent.click(continueButton);

    await waitFor(() =>
      expect(mocks.routerPush).toHaveBeenCalledWith("/profile/cf-phone"),
    );
    expect(mocks.sendPhoneOtpWithRecaptcha).toHaveBeenCalledTimes(1);

    // Navigating to /profile/cf-phone keeps the held proof alive on unmount.
    window.history.replaceState(null, "", "/profile/cf-phone");
    mocks.pathname = "/profile/cf-phone";
    phoneView.unmount();
    expect(getHeldLineProof(PROOF_KEY)).toBe("line-reauth-proof-1");

    // OTP screen sends held proof on the first linkVerifiedPhone call
    // even if 4 minutes have passed since proof arrival (within 9.5m).
    clocks.mono += 4 * 60_000;
    render(createElement(CustomerProfilePhoneScreen, { mode: "otp" }));
    fireEvent.change(screen.getByPlaceholderText("000000"), {
      target: { value: "123456" },
    });
    const otpContinue = screen.getByText("Continue");
    fireEvent.click(otpContinue);
    fireEvent.click(otpContinue);

    await waitFor(() =>
      expect(mocks.routerReplace).toHaveBeenCalledWith("/profile/info"),
    );
    expect(mocks.linkVerifiedPhone).toHaveBeenCalledTimes(1);
    expect(mocks.linkVerifiedPhone).toHaveBeenCalledWith({
      apiUrl: "https://api-staging.gogocash.co",
      backendAccessToken: "stored-backend-jwt",
      firebaseIdToken: "firebase-phone-token",
      reauthProof: "line-reauth-proof-1",
    });
    expect(mocks.requestProof).not.toHaveBeenCalled();
    expect(getHeldLineProof(PROOF_KEY)).toBeNull();
  });

  it("blocks SMS once 3 minutes elapse after proof arrival and preserves expired gate under React StrictMode", async () => {
    holdLineProof(PROOF_KEY, "line-reauth-proof-1");

    const first = render(
      createElement(CustomerProfilePhoneScreen, { mode: "phone" }),
    );
    fireEvent.change(screen.getByPlaceholderText("08x xxx xxxx"), {
      target: { value: "063 123 4567" },
    });
    clocks.mono += LINE_PROOF_SMS_WINDOW_MS;
    fireEvent.click(screen.getByText("Continue"));

    await waitFor(() =>
      expect(
        screen.getByText("This confirmation expired. Start again."),
      ).toBeTruthy(),
    );
    expect(mocks.sendPhoneOtpWithRecaptcha).not.toHaveBeenCalled();
    expect(getHeldLineProof(PROOF_KEY)).toBeNull();
    first.unmount();

    // Returning to /profile/verify-phone under StrictMode with an aged 3m-9.5m
    // proof (even with a stale local phone) keeps the gate locked & expired.
    mocks.sessionSnapshot = {
      _id: "user-1",
      access_token: "stored-backend-jwt",
      mobile: "+66812345678",
    };
    holdLineProof(PROOF_KEY, "line-reauth-proof-aged");
    clocks.mono += LINE_PROOF_SMS_WINDOW_MS + 10_000;

    render(
      createElement(
        StrictMode,
        null,
        createElement(CustomerProfilePhoneScreen, { mode: "phone" }),
      ),
    );
    expect(await screen.findByTestId("phone-add-line-gate")).toBeTruthy();
    expect(
      screen.getByText("This confirmation expired. Start again."),
    ).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("08x xxx xxxx"), {
      target: { value: "063 123 4567" },
    });
    fireEvent.click(screen.getByText("Continue"));
    expect(mocks.sendPhoneOtpWithRecaptcha).not.toHaveBeenCalled();
  });

  it("routes back to the entry gate (never support) on post-spend 500, ADD_PHONE_PROOF_REQUIRED, or aged >9.5m held proof without needing social-links", async () => {
    window.history.replaceState(null, "", "/profile/cf-phone");
    mocks.pathname = "/profile/cf-phone";

    for (const failure of [
      new PhoneLinkError("AUTH_SERVICE_UNAVAILABLE", 500),
      new PhoneLinkError("ADD_PHONE_PROOF_REQUIRED", 400),
    ]) {
      mocks.routerReplace.mockClear();
      mocks.requestProof.mockClear();
      mocks.fetchStepUpMethods.mockClear();
      holdLineProof(PROOF_KEY, "line-reauth-proof-spent");
      setProfilePhoneAttempt({
        confirmation: { confirm: vi.fn() },
        maskedDestination: "+66 ••• ••• 4567",
        ownerIdentity: {
          accessToken: "stored-backend-jwt",
          accountId: "user-1",
        },
        phoneE164: "+66631234567",
      });
      mocks.linkVerifiedPhone.mockRejectedValueOnce(failure);

      const view = render(
        createElement(CustomerProfilePhoneScreen, { mode: "otp" }),
      );
      fireEvent.change(screen.getByPlaceholderText("000000"), {
        target: { value: "123456" },
      });
      fireEvent.click(screen.getByText("Continue"));

      await waitFor(() =>
        expect(mocks.routerReplace).toHaveBeenCalledWith(
          "/profile/verify-phone",
        ),
      );
      expect(mocks.requestProof).not.toHaveBeenCalled();
      expect(mocks.fetchStepUpMethods).not.toHaveBeenCalled();
      expect(getHeldLineProof(PROOF_KEY)).toBeNull();
      expect(getProfilePhoneAttempt()).toBeNull();
      expect(peekPhoneAddLineGate(OWNER_SCOPE)).toEqual({ expired: true });
      view.unmount();
    }

    // Proof aged past 9.5m on OTP screen: routes back to entry gate even if
    // fetchStepUpMethods would fail (never sends to support).
    mocks.routerReplace.mockClear();
    mocks.fetchStepUpMethods.mockRejectedValueOnce(new Error("503"));
    holdLineProof(PROOF_KEY, "line-reauth-proof-expiring");
    setProfilePhoneAttempt({
      confirmation: { confirm: vi.fn() },
      maskedDestination: "+66 ••• ••• 4567",
      ownerIdentity: {
        accessToken: "stored-backend-jwt",
        accountId: "user-1",
      },
      phoneE164: "+66631234567",
    });
    mocks.linkVerifiedPhone.mockRejectedValueOnce(
      new PhoneLinkError("ADD_PHONE_PROOF_REQUIRED", 400),
    );

    render(createElement(CustomerProfilePhoneScreen, { mode: "otp" }));
    clocks.mono += LINE_PROOF_HELD_MAX_MS;
    fireEvent.change(screen.getByPlaceholderText("000000"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByText("Continue"));

    await waitFor(() =>
      expect(mocks.routerReplace).toHaveBeenCalledWith("/profile/verify-phone"),
    );
    expect(mocks.fetchStepUpMethods).not.toHaveBeenCalled();
    expect(mocks.requestProof).not.toHaveBeenCalled();
    expect(peekPhoneAddLineGate(OWNER_SCOPE)).toEqual({ expired: true });
  });

  it("never routes a LINE member to Support when fetchStepUpMethods fails after ADD_PHONE_PROOF_REQUIRED on PhoneOtpScreen", async () => {
    window.history.replaceState(null, "", "/profile/cf-phone");
    mocks.pathname = "/profile/cf-phone";

    for (const [err, expectedText] of [
      [
        new StepUpError("SESSION_REAUTH_REQUIRED", 401),
        "Your sign-in session expired. Sign in again with your original method, then return to Profile > Verify Phone.",
      ],
      [
        new StepUpError("AUTH_SERVICE_UNAVAILABLE", 503),
        "We couldn't finish linking your phone. Please try again. Your original sign-in still works.",
      ],
    ] as const) {
      mocks.requestProof.mockClear();
      setProfilePhoneAttempt({
        confirmation: { confirm: vi.fn() },
        maskedDestination: "+66 ••• ••• 4567",
        ownerIdentity: {
          accessToken: "stored-backend-jwt",
          accountId: "user-1",
        },
        phoneE164: "+66631234567",
      });
      mocks.linkVerifiedPhone.mockRejectedValueOnce(
        new PhoneLinkError("ADD_PHONE_PROOF_REQUIRED", 400),
      );
      mocks.fetchStepUpMethods.mockRejectedValueOnce(err);

      const view = render(
        createElement(CustomerProfilePhoneScreen, { mode: "otp" }),
      );
      fireEvent.change(screen.getByPlaceholderText("000000"), {
        target: { value: "123456" },
      });
      fireEvent.click(screen.getByText("Continue"));

      expect(await screen.findByText(expectedText)).toBeTruthy();
      expect(mocks.requestProof).not.toHaveBeenCalled();
      view.unmount();
    }
  });

  it("returns a LINE member with a stale local phone back to the entry gate on ADD_PHONE_PROOF_REQUIRED", async () => {
    window.history.replaceState(null, "", "/profile/cf-phone");
    mocks.pathname = "/profile/cf-phone";
    mocks.sessionSnapshot = {
      _id: "user-1",
      access_token: "stored-backend-jwt",
      mobile: "+66812345678",
    };
    setProfilePhoneAttempt({
      confirmation: { confirm: vi.fn() },
      maskedDestination: "+66 ••• ••• 4567",
      ownerIdentity: {
        accessToken: "stored-backend-jwt",
        accountId: "user-1",
      },
      phoneE164: "+66631234567",
    });
    mocks.linkVerifiedPhone.mockRejectedValueOnce(
      new PhoneLinkError("ADD_PHONE_PROOF_REQUIRED", 400),
    );
    mocks.fetchStepUpMethods.mockResolvedValue(["line"]);

    const otpView = render(
      createElement(CustomerProfilePhoneScreen, { mode: "otp" }),
    );
    fireEvent.change(screen.getByPlaceholderText("000000"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByText("Continue"));

    await waitFor(() =>
      expect(mocks.routerReplace).toHaveBeenCalledWith("/profile/verify-phone"),
    );
    expect(mocks.requestProof).not.toHaveBeenCalled();
    window.history.replaceState(null, "", "/profile/verify-phone");
    mocks.pathname = "/profile/verify-phone";
    otpView.unmount();

    render(createElement(CustomerProfilePhoneScreen, { mode: "phone" }));
    expect(await screen.findByTestId("phone-add-line-gate")).toBeTruthy();
  });

  it("keeps the held proof intact on pre-spend failures (409, network, 503) and drops it on terminal CURRENT_PHONE_PROOF_REQUIRED", async () => {
    window.history.replaceState(null, "", "/profile/cf-phone");
    mocks.pathname = "/profile/cf-phone";

    for (const failure of [
      new PhoneLinkError("PHONE_ALREADY_LINKED", 409),
      new PhoneLinkError("AUTH_SERVICE_UNAVAILABLE"),
      new PhoneLinkError("AUTH_SERVICE_UNAVAILABLE", 503),
    ]) {
      mocks.routerReplace.mockClear();
      holdLineProof(PROOF_KEY, "line-reauth-proof-keep");
      setProfilePhoneAttempt({
        confirmation: { confirm: vi.fn() },
        maskedDestination: "+66 ••• ••• 4567",
        ownerIdentity: {
          accessToken: "stored-backend-jwt",
          accountId: "user-1",
        },
        phoneE164: "+66631234567",
      });
      mocks.linkVerifiedPhone.mockRejectedValueOnce(failure);

      const view = render(
        createElement(CustomerProfilePhoneScreen, { mode: "otp" }),
      );
      fireEvent.change(screen.getByPlaceholderText("000000"), {
        target: { value: "123456" },
      });
      fireEvent.click(screen.getByText("Continue"));

      await waitFor(() =>
        expect(mocks.linkVerifiedPhone).toHaveBeenCalled(),
      );
      expect(mocks.routerReplace).not.toHaveBeenCalled();
      expect(getHeldLineProof(PROOF_KEY)).toBe("line-reauth-proof-keep");
      view.unmount();
    }

    // Terminal CURRENT_PHONE_PROOF_REQUIRED drops the unusable held proof.
    holdLineProof(PROOF_KEY, "line-reauth-proof-terminal");
    setProfilePhoneAttempt({
      confirmation: { confirm: vi.fn() },
      maskedDestination: "+66 ••• ••• 4567",
      ownerIdentity: {
        accessToken: "stored-backend-jwt",
        accountId: "user-1",
      },
      phoneE164: "+66631234567",
    });
    mocks.linkVerifiedPhone.mockRejectedValueOnce(
      new PhoneLinkError("CURRENT_PHONE_PROOF_REQUIRED", 400),
    );
    render(createElement(CustomerProfilePhoneScreen, { mode: "otp" }));
    fireEvent.change(screen.getByPlaceholderText("000000"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByText("Continue"));
    await waitFor(() => expect(getHeldLineProof(PROOF_KEY)).toBeNull());
  });

  it("keeps the post-SMS step-up sheet (without webLine) for non-LINE web members", async () => {
    window.history.replaceState(null, "", "/profile/cf-phone");
    mocks.pathname = "/profile/cf-phone";
    mocks.fetchStepUpMethods.mockResolvedValueOnce(["password"]);
    setProfilePhoneAttempt({
      confirmation: { confirm: vi.fn() },
      maskedDestination: "+66 ••• ••• 4567",
      ownerIdentity: {
        accessToken: "stored-backend-jwt",
        accountId: "user-1",
      },
      phoneE164: "+66631234567",
    });
    mocks.linkVerifiedPhone
      .mockRejectedValueOnce(
        new PhoneLinkError("ADD_PHONE_PROOF_REQUIRED", 400),
      )
      .mockResolvedValueOnce({ mobile: "+66631234567" });
    mocks.requestProof.mockResolvedValueOnce("password-proof-1");

    render(createElement(CustomerProfilePhoneScreen, { mode: "otp" }));
    fireEvent.change(screen.getByPlaceholderText("000000"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByText("Continue"));

    await waitFor(() =>
      expect(mocks.routerReplace).toHaveBeenCalledWith("/profile/info"),
    );
    expect(mocks.requestProof).toHaveBeenCalledWith({
      again: false,
      purpose: "phone_add",
      support: false,
    });
  });

  it("drops the held proof on every exit path (top bar, Back button, browser Back / SPA nav, account mismatch) and never resurrects after unmount", async () => {
    // 1. Moving /profile/cf-phone -> /profile/verify-phone keeps proof
    window.history.replaceState(null, "", "/profile/cf-phone");
    mocks.pathname = "/profile/cf-phone";
    holdLineProof(PROOF_KEY, "line-reauth-proof-nav");
    setProfilePhoneAttempt({
      confirmation: { confirm: vi.fn() },
      maskedDestination: "+66 ••• ••• 4567",
      ownerIdentity: {
        accessToken: "stored-backend-jwt",
        accountId: "user-1",
      },
      phoneE164: "+66631234567",
    });
    const otpView = render(
      createElement(CustomerProfilePhoneScreen, { mode: "otp" }),
    );
    fireEvent.click(screen.getByText("Back"));
    expect(mocks.routerPush).toHaveBeenCalledWith("/profile/verify-phone");
    window.history.replaceState(null, "", "/profile/verify-phone");
    mocks.pathname = "/profile/verify-phone";
    otpView.unmount();
    expect(getHeldLineProof(PROOF_KEY)).toBe("line-reauth-proof-nav");

    // 2. Top bar exit to /profile/info drops proof
    const phoneView1 = render(
      createElement(CustomerProfilePhoneScreen, { mode: "phone" }),
    );
    fireEvent.click(screen.getByText("Verify Phone"));
    expect(mocks.routerPush).toHaveBeenCalledWith("/profile/info");
    expect(getHeldLineProof(PROOF_KEY)).toBeNull();
    phoneView1.unmount();

    // 3. Real SPA arrival from /auth/line-callback (window.location.pathname
    // still trails behind Expo Router) under StrictMode keeps the proof on
    // mount, and unmounting via browser Back / router.back() drops it in the
    // microtask even if window.location.pathname has not settled yet.
    window.history.replaceState(null, "", "/auth/line-callback");
    mocks.pathname = "/profile/verify-phone";
    holdLineProof(PROOF_KEY, "line-reauth-proof-browser-back");
    const phoneView2 = render(
      createElement(
        StrictMode,
        null,
        createElement(CustomerProfilePhoneScreen, { mode: "phone" }),
      ),
    );
    await Promise.resolve();
    expect(getHeldLineProof(PROOF_KEY)).toBe("line-reauth-proof-browser-back");
    phoneView2.unmount();
    await Promise.resolve();
    expect(getHeldLineProof(PROOF_KEY)).toBeNull();

    // 4. Account mismatch on PhoneOtpScreen drops held proof
    window.history.replaceState(null, "", "/profile/cf-phone");
    mocks.pathname = "/profile/cf-phone";
    holdLineProof(PROOF_KEY, "line-reauth-proof-wrong-user");
    setProfilePhoneAttempt({
      confirmation: { confirm: vi.fn() },
      maskedDestination: "+66 ••• ••• 4567",
      ownerIdentity: {
        accessToken: "stored-backend-jwt",
        accountId: "user-1",
      },
      phoneE164: "+66631234567",
    });
    mocks.sessionSnapshot = {
      _id: "user-2",
      access_token: "other-jwt",
      mobile: undefined,
    };
    const wrongUserOtp = render(
      createElement(CustomerProfilePhoneScreen, { mode: "otp" }),
    );
    await waitFor(() => expect(getHeldLineProof(PROOF_KEY)).toBeNull());
    wrongUserOtp.unmount();

    // 5. Post-unmount proof-resurrection guard on openEntryGateSheet
    window.history.replaceState(null, "", "/profile/verify-phone");
    mocks.pathname = "/profile/verify-phone";
    mocks.sessionSnapshot = {
      _id: "user-1",
      access_token: "stored-backend-jwt",
      mobile: undefined,
    };
    const proofDeferred = deferred<string | null>();
    const sessionDeferred = deferred<Record<string, unknown>>();
    mocks.requestProof.mockReturnValueOnce(proofDeferred.promise);
    mocks.getSession
      .mockResolvedValueOnce({
        _id: "user-1",
        access_token: "stored-backend-jwt",
        provider: "line",
        session_realm: "normal",
      })
      .mockResolvedValueOnce({
        _id: "user-1",
        access_token: "stored-backend-jwt",
        provider: "line",
        session_realm: "normal",
      })
      .mockReturnValueOnce(sessionDeferred.promise);

    const raceView = render(
      createElement(CustomerProfilePhoneScreen, { mode: "phone" }),
    );
    await screen.findByTestId("phone-add-line-gate");
    await act(async () => {
      proofDeferred.resolve("late-proof");
    });
    // Exit to /profile/info while store.getSession() inside openEntryGateSheet is pending.
    window.history.replaceState(null, "", "/profile/info");
    raceView.unmount();
    await act(async () => {
      sessionDeferred.resolve({
        _id: "user-1",
        access_token: "stored-backend-jwt",
        provider: "line",
        session_realm: "normal",
      });
      await sessionDeferred.promise;
    });
    expect(getHeldLineProof(PROOF_KEY)).toBeNull();
  });
});
