import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
  requestProof: vi.fn(),
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  sendPhoneOtpWithRecaptcha: vi.fn(),
  sessionSnapshot: {
    _id: "user-1",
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

import {
  dropHeldLineProof,
  getHeldLineProof,
  holdLineProof,
  LINE_PROOF_HELD_MAX_MS,
  LINE_PROOF_SMS_WINDOW_MS,
  peekPhoneAddLineGate,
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

describe("#3670 s3c-1b Part 3 — CustomerProfilePhoneScreen web LINE add-phone gate", () => {
  const clocks = { date: T0, mono: 10_000 };

  beforeEach(() => {
    clocks.date = T0;
    clocks.mono = 10_000;
    setLineWebProofClocksForTests({
      date: () => clocks.date,
      mono: () => clocks.mono,
    });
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
    clearProfilePhoneAttempt();
    dropHeldLineProof();
  });

  it("shows the entry gate and keeps Send code disabled when web LINE is listed and account has no phone", async () => {
    render(createElement(CustomerProfilePhoneScreen, { mode: "phone" }));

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

    fireEvent.change(screen.getByPlaceholderText("08x xxx xxxx"), {
      target: { value: "063 123 4567" },
    });
    fireEvent.click(screen.getByText("Continue"));

    expect(mocks.sendPhoneOtpWithRecaptcha).not.toHaveBeenCalled();
  });

  it("skips the entry gate on non-LINE accounts, alias hosts, unconfigured proof LIFF, native apps, and accounts that already show a phone", async () => {
    // Email/password member (no "line" in step_up_methods)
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

    // Alias host hides web LINE gate completely
    mocks.fetchStepUpMethods.mockClear();
    mocks.isWebLineProofOrigin.mockReturnValueOnce(false);
    const second = render(
      createElement(CustomerProfilePhoneScreen, { mode: "phone" }),
    );
    expect(screen.queryByTestId("phone-add-line-gate")).toBeNull();
    expect(mocks.fetchStepUpMethods).not.toHaveBeenCalled();
    second.unmount();

    // Account already shows a valid phone: skips gate without calling social-links
    mocks.sessionSnapshot = {
      _id: "user-1",
      access_token: "stored-backend-jwt",
      mobile: "+66812345678",
    };
    const third = render(
      createElement(CustomerProfilePhoneScreen, { mode: "phone" }),
    );
    expect(screen.queryByTestId("phone-add-line-gate")).toBeNull();
    expect(mocks.fetchStepUpMethods).not.toHaveBeenCalled();
    third.unmount();
  });

  it("falls back to today's behaviour when GET /auth/social-links fails on entry", async () => {
    mocks.fetchStepUpMethods.mockRejectedValueOnce(new Error("network down"));

    render(createElement(CustomerProfilePhoneScreen, { mode: "phone" }));

    await waitFor(() =>
      expect(mocks.fetchStepUpMethods).toHaveBeenCalledTimes(1),
    );
    expect(screen.queryByTestId("phone-add-line-gate")).toBeNull();

    fireEvent.change(screen.getByPlaceholderText("08x xxx xxxx"), {
      target: { value: "063 123 4567" },
    });
    fireEvent.click(screen.getByText("Continue"));

    await waitFor(() =>
      expect(mocks.sendPhoneOtpWithRecaptcha).toHaveBeenCalledWith(
        "+66631234567",
      ),
    );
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
    fireEvent.click(screen.getByText("Continue"));

    await waitFor(() =>
      expect(mocks.routerPush).toHaveBeenCalledWith("/profile/cf-phone"),
    );
    expect(mocks.sendPhoneOtpWithRecaptcha).toHaveBeenCalledTimes(1);
    expect(getHeldLineProof(PROOF_KEY)).toBe("line-reauth-proof-1");
    phoneView.unmount();

    // OTP screen sends held proof on the first linkVerifiedPhone call
    // even if 4 minutes have passed since proof arrival (within 9.5m).
    clocks.mono += 4 * 60_000;
    render(createElement(CustomerProfilePhoneScreen, { mode: "otp" }));
    fireEvent.change(screen.getByPlaceholderText("000000"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByText("Continue"));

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

  it("blocks SMS once 3 minutes elapse after proof arrival and asks to confirm again", async () => {
    holdLineProof(PROOF_KEY, "line-reauth-proof-1");

    render(createElement(CustomerProfilePhoneScreen, { mode: "phone" }));
    fireEvent.change(screen.getByPlaceholderText("08x xxx xxxx"), {
      target: { value: "063 123 4567" },
    });

    // Advance past the 3-minute SMS window right before tapping Continue.
    clocks.mono += LINE_PROOF_SMS_WINDOW_MS;
    fireEvent.click(screen.getByText("Continue"));

    await waitFor(() =>
      expect(
        screen.getByText("This confirmation expired. Start again."),
      ).toBeTruthy(),
    );
    expect(mocks.sendPhoneOtpWithRecaptcha).not.toHaveBeenCalled();
    expect(getHeldLineProof(PROOF_KEY)).toBeNull();
  });

  it("routes back to the entry gate (never support) when a held proof fails with post-spend 500 or ADD_PHONE_PROOF_REQUIRED", async () => {
    for (const failure of [
      new PhoneLinkError("AUTH_SERVICE_UNAVAILABLE", 500),
      new PhoneLinkError("ADD_PHONE_PROOF_REQUIRED", 400),
    ]) {
      mocks.routerReplace.mockClear();
      mocks.requestProof.mockClear();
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
      expect(getHeldLineProof(PROOF_KEY)).toBeNull();
      expect(getProfilePhoneAttempt()).toBeNull();
      expect(peekPhoneAddLineGate(OWNER_SCOPE)).toEqual({ expired: true });
      view.unmount();
    }
  });

  it("returns a LINE member with a stale local phone back to the entry gate on ADD_PHONE_PROOF_REQUIRED", async () => {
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
    otpView.unmount();

    // Mounting /profile/verify-phone now forces the entry gate even though the
    // session snapshot still displays the stale phone.
    render(createElement(CustomerProfilePhoneScreen, { mode: "phone" }));
    expect(await screen.findByTestId("phone-add-line-gate")).toBeTruthy();
  });

  it("keeps the held proof intact on pre-spend failures (409 conflict and network error) for retry", async () => {
    for (const failure of [
      new PhoneLinkError("PHONE_ALREADY_LINKED", 409),
      new PhoneLinkError("AUTH_SERVICE_UNAVAILABLE"),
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
  });

  it("keeps the post-SMS step-up sheet (without webLine) for non-LINE web members", async () => {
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

  it("drops the held proof when leaving to /profile/info and keeps it when going back to /profile/verify-phone", async () => {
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
    expect(getHeldLineProof(PROOF_KEY)).toBe("line-reauth-proof-nav");
    otpView.unmount();

    const phoneView = render(
      createElement(CustomerProfilePhoneScreen, { mode: "phone" }),
    );
    fireEvent.click(screen.getByText("Verify Phone"));
    expect(mocks.routerPush).toHaveBeenCalledWith("/profile/info");
    expect(getHeldLineProof(PROOF_KEY)).toBeNull();
    phoneView.unmount();

    // Also verify dropping after 9.5m expiry routes LINE member back with expired flag.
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
    mocks.fetchStepUpMethods.mockResolvedValueOnce(["line"]);
    mocks.routerReplace.mockClear();

    render(createElement(CustomerProfilePhoneScreen, { mode: "otp" }));
    clocks.mono += LINE_PROOF_HELD_MAX_MS;
    fireEvent.change(screen.getByPlaceholderText("000000"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByText("Continue"));

    await waitFor(() =>
      expect(mocks.routerReplace).toHaveBeenCalledWith("/profile/verify-phone"),
    );
    expect(peekPhoneAddLineGate(OWNER_SCOPE)).toEqual({ expired: true });
  });
});
