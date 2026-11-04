import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const phoneFlowMocks = vi.hoisted(() => ({
  confirmPhoneOtp: vi.fn(),
  getSession: vi.fn(),
  linkVerifiedPhone: vi.fn(),
  requestProof: vi.fn(),
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  sendPhoneOtpWithRecaptcha: vi.fn(),
  sessionSnapshot: {
    _id: "user-1",
    access_token: "stored-backend-jwt",
  },
  setSession: vi.fn(),
  updateSessionIfAccessTokenMatches: vi.fn(),
}));

// The screen reads Platform.OS to decide whether the add-phone flow is on.
// Default "web" keeps every existing case unchanged; the #3669 cases below
// switch it to the phone apps.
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

// CustomerProfilePhoneScreen -> AccountPageShell -> CustomerDesktopHeader ->
// CustomerLocaleRegionControl -> i18n/LocaleProvider pulls in expo-localization
// (-> expo-modules-core), which reaches for the native `expo` global that does
// not exist under happy-dom (`__DEV__ is not defined`). Device locale is not the
// behavior under test, so mock the module at the seam — the same pattern the
// customer-auth render test uses.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("expo-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("expo-router")>();
  const mockedRouter = {
    ...actual.router,
    push: phoneFlowMocks.routerPush,
    replace: phoneFlowMocks.routerReplace,
  };
  return {
    ...actual,
    router: mockedRouter,
    useRouter: () => mockedRouter,
  };
});

vi.mock("@mobile/auth/useFirebasePhoneRecaptcha", () => ({
  useFirebasePhoneRecaptcha: () => ({
    recaptchaModal: null,
    sendPhoneOtpWithRecaptcha: phoneFlowMocks.sendPhoneOtpWithRecaptcha,
  }),
}));

vi.mock("@mobile/auth/firebasePhoneAuth", () => ({
  confirmPhoneOtp: phoneFlowMocks.confirmPhoneOtp,
}));

vi.mock("@mobile/auth/phoneLink", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/auth/phoneLink")>();
  return {
    ...actual,
    linkVerifiedPhone: phoneFlowMocks.linkVerifiedPhone,
  };
});

vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({
    getSession: phoneFlowMocks.getSession,
    setSession: phoneFlowMocks.setSession,
    updateSessionIfAccessTokenMatches:
      phoneFlowMocks.updateSessionIfAccessTokenMatches,
  }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => phoneFlowMocks.sessionSnapshot,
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
    requestProof: phoneFlowMocks.requestProof,
    sheet: null,
  }),
}));

import { CustomerProfilePhoneScreen } from "@mobile/screens/CustomerProfilePhoneScreen";
import {
  clearProfilePhoneAttempt,
  getProfilePhoneAttempt,
  setProfilePhoneAttempt as setRawProfilePhoneAttempt,
  type ProfilePhoneAttempt,
} from "@mobile/auth/profilePhoneAttempt";
import { PhoneLinkError } from "@mobile/auth/phoneLink";

const setProfilePhoneAttempt = (
  attempt: Omit<ProfilePhoneAttempt, "ownerIdentity">,
) =>
  setRawProfilePhoneAttempt({
    ...attempt,
    ownerIdentity: {
      accessToken: "stored-backend-jwt",
      accountId: "user-1",
    },
  });

// Wave B (B2 — Profile & account hub) per-screen UX adoption for the phone-change
// FORM (current mobile number entry + OTP verify). This is the RENDER suite: it
// MOUNTS both screen modes (react-native -> react-native-web, happy-dom) to prove
// the forms still render after wrapping, AND reads the screen source to assert a
// behavior/source signal for each applied Wave A foundation:
//   - KeyboardAwareScreen wraps the inputs so the soft keyboard never covers the
//     focused field (the main fix for a form screen),
//   - haptic moments fire on the verify/submit path (saveLanded when the server
//     sends/confirms the code, saveFailed when it refuses),
//   - hitSlop expands the small text-only Back buttons + the chevron link toward
//     the 44px tap target.
// Skeleton / RefreshControl are intentionally NOT adopted here — this is a form,
// not a data list. useReducedMotion is also out of scope: this screen has no
// Animated timelines / MotionPressable to gate (unlike B1's OTP-cell animation).
const phoneSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../screens/CustomerProfilePhoneScreen.tsx",
  ),
  "utf8",
);

describe("CustomerProfilePhoneScreen (render)", () => {
  beforeEach(() => {
    clearProfilePhoneAttempt();
    phoneFlowMocks.confirmPhoneOtp.mockReset();
    phoneFlowMocks.getSession.mockReset();
    phoneFlowMocks.linkVerifiedPhone.mockReset();
    phoneFlowMocks.requestProof.mockReset();
    phoneFlowMocks.routerPush.mockReset();
    phoneFlowMocks.routerReplace.mockReset();
    phoneFlowMocks.sendPhoneOtpWithRecaptcha.mockReset();
    phoneFlowMocks.setSession.mockReset();
    phoneFlowMocks.updateSessionIfAccessTokenMatches.mockReset();
    phoneFlowMocks.sessionSnapshot = {
      _id: "user-1",
      access_token: "stored-backend-jwt",
    };
    platformState.OS = "web";

    phoneFlowMocks.confirmPhoneOtp.mockResolvedValue({
      idToken: "firebase-phone-token",
    });
    phoneFlowMocks.getSession.mockResolvedValue({
      _id: "user-1",
      access_token: "stored-backend-jwt",
      provider: "line",
      session_realm: "normal",
    });
    phoneFlowMocks.linkVerifiedPhone.mockResolvedValue({
      mobile: "+66631234567",
    });
    phoneFlowMocks.sendPhoneOtpWithRecaptcha.mockResolvedValue({
      confirm: vi.fn(),
    });
    phoneFlowMocks.setSession.mockResolvedValue(undefined);
    phoneFlowMocks.updateSessionIfAccessTokenMatches.mockResolvedValue(true);
  });

  it("mounts the phone-number form without throwing", () => {
    expect(() =>
      render(createElement(CustomerProfilePhoneScreen, { mode: "phone" })),
    ).not.toThrow();
    expect(
      screen.getAllByText("Link Your Phone Number").length,
    ).toBeGreaterThan(0);
  });

  it("shows a fail-closed recovery state when the OTP route has no in-memory attempt", () => {
    expect(() =>
      render(createElement(CustomerProfilePhoneScreen, { mode: "otp" })),
    ).not.toThrow();
    expect(screen.getAllByText("Verification Code").length).toBeGreaterThan(0);
    expect(
      screen.getByText(
        "This verification attempt expired. Start phone verification again.",
      ),
    ).toBeTruthy();
    expect(screen.queryByPlaceholderText("000000")).toBeNull();
  });

  it("renders the mobile-number field so the keyboard-avoidance wrapper has a focusable target", () => {
    render(createElement(CustomerProfilePhoneScreen, { mode: "phone" }));
    // The phone TextInput's placeholder doubles as a focus target for the keyboard.
    expect(
      screen.getAllByPlaceholderText("08x xxx xxxx").length,
    ).toBeGreaterThan(0);
  });

  it("sends OTP to the canonical Thai number and keeps the credential out of route state", async () => {
    render(createElement(CustomerProfilePhoneScreen, { mode: "phone" }));

    fireEvent.change(screen.getByPlaceholderText("08x xxx xxxx"), {
      target: { value: "063 123 4567" },
    });
    fireEvent.click(screen.getByText("Continue"));

    await waitFor(() => {
      expect(phoneFlowMocks.sendPhoneOtpWithRecaptcha).toHaveBeenCalledWith(
        "+66631234567",
      );
    });
    expect(getProfilePhoneAttempt()).toMatchObject({
      maskedDestination: "+66 ••• ••• 4567",
      phoneE164: "+66631234567",
    });
    expect(phoneFlowMocks.routerPush).toHaveBeenCalledWith("/profile/cf-phone");
    expect(phoneFlowMocks.routerPush.mock.calls.flat().join(" ")).not.toContain(
      "631234567",
    );
  });

  it("#1057 > rejects a too-short Thai number before calling Firebase", () => {
    render(createElement(CustomerProfilePhoneScreen, { mode: "phone" }));

    fireEvent.change(screen.getByPlaceholderText("08x xxx xxxx"), {
      target: { value: "081234678" },
    });
    fireEvent.click(screen.getByText("Continue"));

    expect(phoneFlowMocks.sendPhoneOtpWithRecaptcha).not.toHaveBeenCalled();
    expect(screen.getByText("Invalid phone number")).toBeTruthy();
  });

  it("confirms OTP, links with the stored backend JWT, and preserves the original provider session", async () => {
    const confirmation = { confirm: vi.fn() };
    setProfilePhoneAttempt({
      confirmation,
      maskedDestination: "+66 ••• ••• 4567",
      phoneE164: "+66631234567",
    });

    render(createElement(CustomerProfilePhoneScreen, { mode: "otp" }));
    fireEvent.change(screen.getByPlaceholderText("000000"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByText("Continue"));

    await waitFor(() => {
      expect(phoneFlowMocks.confirmPhoneOtp).toHaveBeenCalledWith(
        confirmation,
        "123456",
      );
    });
    expect(phoneFlowMocks.linkVerifiedPhone).toHaveBeenCalledWith({
      apiUrl: "https://api-staging.gogocash.co",
      backendAccessToken: "stored-backend-jwt",
      firebaseIdToken: "firebase-phone-token",
    });
    expect(
      phoneFlowMocks.updateSessionIfAccessTokenMatches,
    ).toHaveBeenCalledWith("stored-backend-jwt", {
      mobile: "+66631234567",
    });
    expect(phoneFlowMocks.setSession).not.toHaveBeenCalled();
    expect(getProfilePhoneAttempt()).toBeNull();
    expect(phoneFlowMocks.routerReplace).toHaveBeenCalledWith("/profile/info");
  });

  it("keeps an invalid or expired OTP distinct from account-link failures", async () => {
    setProfilePhoneAttempt({
      confirmation: { confirm: vi.fn() },
      maskedDestination: "+66 ••• ••• 4567",
      phoneE164: "+66631234567",
    });
    phoneFlowMocks.confirmPhoneOtp.mockRejectedValue(
      Object.assign(new Error("internal Firebase detail"), {
        code: "auth/invalid-verification-code",
      }),
    );

    render(createElement(CustomerProfilePhoneScreen, { mode: "otp" }));
    fireEvent.change(screen.getByPlaceholderText("000000"), {
      target: { value: "111111" },
    });
    fireEvent.click(screen.getByText("Continue"));

    expect(
      await screen.findByText(
        "That code is invalid or expired. Check the code or request a new one.",
      ),
    ).toBeTruthy();
    expect(phoneFlowMocks.linkVerifiedPhone).not.toHaveBeenCalled();
    expect(phoneFlowMocks.setSession).not.toHaveBeenCalled();
  });

  it("does not overwrite a newer session when the phone-link response for the old account arrives late", async () => {
    setProfilePhoneAttempt({
      confirmation: { confirm: vi.fn() },
      maskedDestination: "+66 ••• ••• 4567",
      phoneE164: "+66631234567",
    });
    phoneFlowMocks.updateSessionIfAccessTokenMatches.mockResolvedValue(false);

    render(createElement(CustomerProfilePhoneScreen, { mode: "otp" }));
    fireEvent.change(screen.getByPlaceholderText("000000"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByText("Continue"));

    expect(
      await screen.findByText(
        "Your sign-in session expired. Sign in again with your original method, then return to Profile > Verify Phone.",
      ),
    ).toBeTruthy();
    expect(
      phoneFlowMocks.updateSessionIfAccessTokenMatches,
    ).toHaveBeenCalledWith("stored-backend-jwt", {
      mobile: "+66631234567",
    });
    expect(phoneFlowMocks.routerReplace).not.toHaveBeenCalled();
  });

  it("does not send A's verified phone proof when B replaces A during OTP confirmation", async () => {
    phoneFlowMocks.sessionSnapshot = {
      _id: "user-a",
      access_token: "backend-user-a",
    };
    setRawProfilePhoneAttempt({
      confirmation: { confirm: vi.fn() },
      maskedDestination: "+66 ••• ••• 4567",
      ownerIdentity: {
        accessToken: "backend-user-a",
        accountId: "user-a",
      },
      phoneE164: "+66631234567",
    });
    phoneFlowMocks.getSession
      .mockResolvedValueOnce({
        _id: "user-a",
        access_token: "backend-user-a",
        provider: "line",
        session_realm: "normal",
      })
      .mockResolvedValueOnce({
        _id: "user-b",
        access_token: "backend-user-b",
        provider: "google",
        session_realm: "normal",
      });

    render(createElement(CustomerProfilePhoneScreen, { mode: "otp" }));
    fireEvent.change(screen.getByPlaceholderText("000000"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByText("Continue"));

    expect(
      await screen.findByText(
        "Your sign-in session expired. Sign in again with your original method, then return to Profile > Verify Phone.",
      ),
    ).toBeTruthy();
    expect(phoneFlowMocks.linkVerifiedPhone).not.toHaveBeenCalled();
    expect(
      phoneFlowMocks.updateSessionIfAccessTokenMatches,
    ).not.toHaveBeenCalled();
    expect(phoneFlowMocks.routerReplace).not.toHaveBeenCalled();
  });

  it("accepts a same-account token refresh while the phone-link request is in flight", async () => {
    phoneFlowMocks.sessionSnapshot = {
      _id: "user-a",
      access_token: "old-user-a-token",
    };
    setRawProfilePhoneAttempt({
      confirmation: { confirm: vi.fn() },
      maskedDestination: "+66 ••• ••• 4567",
      ownerIdentity: {
        accessToken: "old-user-a-token",
        accountId: "user-a",
      },
      phoneE164: "+66631234567",
    });
    phoneFlowMocks.getSession
      .mockResolvedValueOnce({
        _id: "user-a",
        access_token: "old-user-a-token",
        provider: "line",
        session_realm: "normal",
      })
      .mockResolvedValueOnce({
        _id: "user-a",
        access_token: "old-user-a-token",
        provider: "line",
        session_realm: "normal",
      })
      .mockResolvedValueOnce({
        _id: "user-a",
        access_token: "refreshed-user-a-token",
        provider: "line",
        session_realm: "normal",
      });

    render(createElement(CustomerProfilePhoneScreen, { mode: "otp" }));
    fireEvent.change(screen.getByPlaceholderText("000000"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByText("Continue"));

    await waitFor(() => {
      expect(
        phoneFlowMocks.updateSessionIfAccessTokenMatches,
      ).toHaveBeenCalledWith("refreshed-user-a-token", {
        mobile: "+66631234567",
      });
    });
    expect(phoneFlowMocks.linkVerifiedPhone).toHaveBeenCalledWith({
      apiUrl: "https://api-staging.gogocash.co",
      backendAccessToken: "old-user-a-token",
      firebaseIdToken: "firebase-phone-token",
    });
    expect(phoneFlowMocks.routerReplace).toHaveBeenCalledWith("/profile/info");
  });

  it.each([
    [
      new PhoneLinkError("PHONE_ALREADY_LINKED", 409),
      "This phone number is already linked to another account. Keep using your original sign-in method or contact support.",
    ],
    [
      new PhoneLinkError("PHONE_LINK_FAILED", 422),
      "We couldn't link this phone to your account. Keep using your original sign-in method and try again, or contact support.",
    ],
    [
      new PhoneLinkError("AUTH_SERVICE_UNAVAILABLE", 503),
      "We couldn't finish linking your phone. Please try again. Your original sign-in still works.",
    ],
    [
      new PhoneLinkError("PHONE_VERIFICATION_REQUIRED", 401),
      "That code is invalid or expired. Check the code or request a new one.",
    ],
    [
      new PhoneLinkError("SESSION_REAUTH_REQUIRED", 401),
      "Your sign-in session expired. Sign in again with your original method, then return to Profile > Verify Phone.",
    ],
    // #3665: a member with a verified phone cannot swap it from this page.
    [
      new PhoneLinkError("CURRENT_PHONE_PROOF_REQUIRED", 400),
      "This account already has a phone number. To change it, we must first send a code to your current number. Contact support if you no longer have that number.",
    ],
  ])(
    "shows actionable link/system recovery without replacing the original session",
    async (failure, expectedCopy) => {
      setProfilePhoneAttempt({
        confirmation: { confirm: vi.fn() },
        maskedDestination: "+66 ••• ••• 4567",
        phoneE164: "+66631234567",
      });
      phoneFlowMocks.linkVerifiedPhone.mockRejectedValue(failure);

      render(createElement(CustomerProfilePhoneScreen, { mode: "otp" }));
      fireEvent.change(screen.getByPlaceholderText("000000"), {
        target: { value: "123456" },
      });
      fireEvent.click(screen.getByText("Continue"));

      expect(await screen.findByText(expectedCopy)).toBeTruthy();
      expect(phoneFlowMocks.setSession).not.toHaveBeenCalled();
      expect(
        phoneFlowMocks.updateSessionIfAccessTokenMatches,
      ).not.toHaveBeenCalled();
      expect(phoneFlowMocks.routerReplace).not.toHaveBeenCalled();
    },
  );

  // #3669 — the phone apps send the code themselves instead of pointing the
  // member at the web app.
  it.each(["ios", "android"])(
    "sends the code from the %s app instead of sending the member to the browser",
    async (platform) => {
      platformState.OS = platform;
      render(createElement(CustomerProfilePhoneScreen, { mode: "phone" }));

      expect(
        screen.queryByText(
          "Phone verification isn't available in this app build yet. Open GoGoCash in your web browser to link your number.",
        ),
      ).toBeNull();

      fireEvent.change(screen.getByPlaceholderText("08x xxx xxxx"), {
        target: { value: "063 123 4567" },
      });
      fireEvent.click(screen.getByText("Continue"));

      await waitFor(() => {
        expect(phoneFlowMocks.sendPhoneOtpWithRecaptcha).toHaveBeenCalledWith(
          "+66631234567",
        );
      });
      expect(phoneFlowMocks.routerPush).toHaveBeenCalledWith(
        "/profile/cf-phone",
      );
    },
  );

  // The code step signs in to Firebase as a phone user. What keeps the member
  // on their own account is that the app sends that proof with the stored
  // backend session and only patches `mobile` on it; it never stores a new
  // session.
  it.each(["ios", "android"])(
    "links the verified number on %s to the signed-in account without starting a new session",
    async (platform) => {
      platformState.OS = platform;
      const confirmation = {
        confirm: vi.fn(),
        phoneE164: "+66631234567",
        verificationId: "native-verification-id",
      };
      setProfilePhoneAttempt({
        confirmation,
        maskedDestination: "+66 ••• ••• 4567",
        phoneE164: "+66631234567",
      });

      render(createElement(CustomerProfilePhoneScreen, { mode: "otp" }));
      fireEvent.change(screen.getByPlaceholderText("000000"), {
        target: { value: "123456" },
      });
      fireEvent.click(screen.getByText("Continue"));

      await waitFor(() => {
        expect(phoneFlowMocks.routerReplace).toHaveBeenCalledWith(
          "/profile/info",
        );
      });
      expect(phoneFlowMocks.confirmPhoneOtp).toHaveBeenCalledWith(
        confirmation,
        "123456",
      );
      expect(phoneFlowMocks.linkVerifiedPhone).toHaveBeenCalledWith({
        apiUrl: "https://api-staging.gogocash.co",
        backendAccessToken: "stored-backend-jwt",
        firebaseIdToken: "firebase-phone-token",
      });
      expect(
        phoneFlowMocks.updateSessionIfAccessTokenMatches,
      ).toHaveBeenCalledWith("stored-backend-jwt", {
        mobile: "+66631234567",
      });
      expect(phoneFlowMocks.setSession).not.toHaveBeenCalled();
    },
  );

  it("keeps Send code off on a platform with no code-sending path", () => {
    platformState.OS = "windows";
    render(createElement(CustomerProfilePhoneScreen, { mode: "phone" }));

    expect(
      screen.getAllByText(
        "Phone verification isn't available in this app build yet. Open GoGoCash in your web browser to link your number.",
      ).length,
    ).toBeGreaterThan(0);
    fireEvent.change(screen.getByPlaceholderText("08x xxx xxxx"), {
      target: { value: "063 123 4567" },
    });
    fireEvent.click(screen.getByText("Continue"));

    expect(phoneFlowMocks.sendPhoneOtpWithRecaptcha).not.toHaveBeenCalled();
  });
});

describe("CustomerProfilePhoneScreen — Wave B foundations adopted (source signals)", () => {
  it("guards the real OTP send behind the platform profile-link capability", () => {
    expect(phoneSource).toContain("isProfilePhoneLinkSupported(Platform.OS)");
    const handlerStart = phoneSource.indexOf("const handleSendCode");
    const nativeGuard = phoneSource.indexOf(
      "if (!isPhoneLinkSupported)",
      handlerStart,
    );
    const otpSend = phoneSource.indexOf(
      "sendPhoneOtpWithRecaptcha(phoneE164)",
      handlerStart,
    );
    expect(nativeGuard).toBeGreaterThan(handlerStart);
    expect(otpSend).toBeGreaterThan(nativeGuard);
  });

  it("wraps the form in KeyboardAwareScreen so the keyboard never covers the focused field", () => {
    expect(phoneSource).toContain(
      'from "@mobile/components/KeyboardAwareScreen"',
    );
    expect(phoneSource).toContain("<KeyboardAwareScreen");
  });

  it("plays saveLanded on a sent/confirmed code + saveFailed on a failed one; an invalid number/code is silent", () => {
    expect(phoneSource).toContain('from "@mobile/lib/hapticMoment"');
    expect(phoneSource).not.toContain('from "@mobile/lib/haptics"');
    expect(phoneSource).toContain('playHaptic("saveLanded")');
    expect(phoneSource).toContain('playHaptic("saveFailed")');
    // Checked on the device before any request (haptic language, 2026-10-22).
    expect(phoneSource).not.toMatch(/if \(!isValid\) playHaptic\(/);
    expect(phoneSource).not.toMatch(/if \(!canSubmit\) playHaptic\(/);
  });

  it("gives the small icon/text-only buttons a hitSlop so the tap target reaches ~44px", () => {
    // The chevron back-link (icon-only) plus the two text-only "Back" buttons are
    // shorter than 44px; hitSlop expands the tappable area.
    const hitSlopCount = (phoneSource.match(/hitSlop=\{/g) ?? []).length;
    expect(hitSlopCount).toBeGreaterThanOrEqual(2);
  });
});

describe("CustomerProfilePhoneScreen: a first phone and step 1 (#3670)", () => {
  const FIRST = {
    apiUrl: "https://api-staging.gogocash.co",
    backendAccessToken: "stored-backend-jwt",
    firebaseIdToken: "firebase-phone-token",
  };
  const STEP_UP_WORDS =
    "For your security, confirm it's you first, then try again.";

  async function submitCode() {
    setProfilePhoneAttempt({
      confirmation: { confirm: vi.fn() },
      maskedDestination: "+66 ••• ••• 4567",
      phoneE164: "+66631234567",
    });
    render(createElement(CustomerProfilePhoneScreen, { mode: "otp" }));
    fireEvent.change(screen.getByPlaceholderText("000000"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByText("Continue"));
    await waitFor(() =>
      expect(phoneFlowMocks.linkVerifiedPhone).toHaveBeenCalled(),
    );
  }

  beforeEach(() => {
    clearProfilePhoneAttempt();
    platformState.OS = "web";
    phoneFlowMocks.sessionSnapshot = {
      _id: "user-1",
      access_token: "stored-backend-jwt",
    };
    phoneFlowMocks.linkVerifiedPhone.mockReset();
    phoneFlowMocks.requestProof.mockReset();
    phoneFlowMocks.routerReplace.mockReset();
    phoneFlowMocks.confirmPhoneOtp.mockResolvedValue({
      idToken: "firebase-phone-token",
    });
    phoneFlowMocks.getSession.mockResolvedValue({
      _id: "user-1",
      access_token: "stored-backend-jwt",
      provider: "line",
      session_realm: "normal",
    });
    phoneFlowMocks.updateSessionIfAccessTokenMatches.mockResolvedValue(true);
  });

  it("the server asks > step 1 for phone_add, then the same phone sign-in again with the proof", async () => {
    phoneFlowMocks.linkVerifiedPhone
      .mockRejectedValueOnce(
        new PhoneLinkError("ADD_PHONE_PROOF_REQUIRED", 400),
      )
      .mockResolvedValueOnce({ mobile: "+66631234567" });
    phoneFlowMocks.requestProof.mockResolvedValueOnce("proof-1");
    await submitCode();
    await waitFor(() =>
      expect(phoneFlowMocks.routerReplace).toHaveBeenCalledWith(
        "/profile/info",
      ),
    );
    expect(phoneFlowMocks.requestProof).toHaveBeenCalledWith({
      again: false,
      purpose: "phone_add",
      support: false,
    });
    expect(phoneFlowMocks.linkVerifiedPhone.mock.calls).toEqual([
      [FIRST],
      [{ ...FIRST, reauthProof: "proof-1" }],
    ]);
  });

  it("the member closes step 1 > nothing linked, no error", async () => {
    phoneFlowMocks.linkVerifiedPhone.mockRejectedValueOnce(
      new PhoneLinkError("ADD_PHONE_PROOF_REQUIRED", 400),
    );
    phoneFlowMocks.requestProof.mockResolvedValueOnce(null);
    await submitCode();
    await waitFor(() =>
      expect(phoneFlowMocks.requestProof).toHaveBeenCalledTimes(1),
    );
    expect(phoneFlowMocks.linkVerifiedPhone).toHaveBeenCalledTimes(1);
    expect(phoneFlowMocks.routerReplace).not.toHaveBeenCalled();
    expect(screen.queryByText(STEP_UP_WORDS)).toBeNull();
  });

  it("the server says support > the sheet opens on support", async () => {
    phoneFlowMocks.linkVerifiedPhone.mockRejectedValueOnce(
      new PhoneLinkError("SUPPORT_REQUIRED", 400),
    );
    phoneFlowMocks.requestProof.mockResolvedValueOnce(null);
    await submitCode();
    await waitFor(() =>
      expect(phoneFlowMocks.requestProof).toHaveBeenCalledWith({
        again: false,
        purpose: "phone_add",
        support: true,
      }),
    );
  });

  it("the proof is refused twice > the step-up words", async () => {
    phoneFlowMocks.linkVerifiedPhone.mockRejectedValue(
      new PhoneLinkError("ADD_PHONE_PROOF_REQUIRED", 400),
    );
    phoneFlowMocks.requestProof
      .mockResolvedValueOnce("proof-1")
      .mockResolvedValueOnce("proof-2");
    await submitCode();
    await waitFor(() => expect(screen.getByText(STEP_UP_WORDS)).toBeTruthy());
    expect(phoneFlowMocks.linkVerifiedPhone).toHaveBeenCalledTimes(3);
    expect(phoneFlowMocks.requestProof).toHaveBeenLastCalledWith({
      again: true,
      purpose: "phone_add",
      support: false,
    });
  });
});
