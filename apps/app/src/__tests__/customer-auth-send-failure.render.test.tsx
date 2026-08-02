import { createElement, type ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const routerPush = vi.fn();
vi.mock("expo-router", () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  useRouter: () => ({
    push: routerPush,
    replace: vi.fn(),
    back: vi.fn(),
    navigate: vi.fn(),
  }),
  usePathname: () => "/login",
  useLocalSearchParams: () => ({}),
}));

const sendPhoneOtp = vi.fn();
vi.mock("@mobile/auth/firebasePhoneAuth", () => ({
  clearPhoneOtpRecaptcha: vi.fn(),
  sendPhoneOtp: (phoneE164: string) => sendPhoneOtp(phoneE164),
  confirmPhoneOtp: vi.fn(),
}));
const checkPhoneLoginEligibility = vi.fn();
vi.mock("@mobile/auth/phoneLoginEligibility", () => ({
  checkPhoneLoginEligibility: (...args: unknown[]) =>
    checkPhoneLoginEligibility(...args),
}));
vi.mock("@mobile/auth/firebaseLogin", () => ({
  exchangeFirebaseIdToken: vi.fn(),
}));
const captureHandledException = vi.fn();
vi.mock("@mobile/observability/client", () => ({
  captureHandledException: (...args: unknown[]) =>
    captureHandledException(...args),
}));

import {
  authSendErrorMessages,
  toastErrorMessages,
} from "@mobile/i18n/toastMessages";
import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";

function enterPhonePrivacyAndAge() {
  fireEvent.change(screen.getByPlaceholderText("Phone Number"), {
    target: { value: "0812346789" },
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
}

describe("CustomerAuthScreen — live send failure is visible", () => {
  beforeEach(() => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    window.localStorage.clear();
    sendPhoneOtp.mockReset();
    captureHandledException.mockReset();
    checkPhoneLoginEligibility.mockReset();
    checkPhoneLoginEligibility.mockResolvedValue(true);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    window.localStorage.clear();
  });

  it("given sendPhoneOtp rejects without a known code > then shows the request-failed copy and stays on the phone step", async () => {
    sendPhoneOtp.mockRejectedValue(new Error("blocked"));

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    enterPhonePrivacyAndAge();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(screen.getByText(toastErrorMessages.requestFailed)).toBeTruthy();
    });
    expect(captureHandledException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ feature: "phone-otp-login", step: "send" }),
    );
    // Still on the phone step — the OTP input never mounted, nothing navigated.
    expect(screen.queryByLabelText("Verification code")).toBeNull();
    expect(routerPush).not.toHaveBeenCalled();
  });

  it("given sendPhoneOtp rejects with auth/too-many-requests > then shows the rate-limit copy", async () => {
    sendPhoneOtp.mockRejectedValue(
      Object.assign(new Error("blocked"), { code: "auth/too-many-requests" }),
    );

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    enterPhonePrivacyAndAge();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(screen.getByText(authSendErrorMessages.rateLimit)).toBeTruthy();
    });
    expect(screen.queryByText(toastErrorMessages.requestFailed)).toBeNull();
  });

  // #1187 — Firebase's SMS anti-abuse status arrived as the unmapped code
  // `auth/error-code:-39`, so the user got generic copy and Error Tracking got a
  // recurring issue for a provider-side refusal we cannot fix in code.
  it("given sendPhoneOtp rejects with auth/error-code:-39 > then shows the SMS-unavailable copy and skips Error Tracking", async () => {
    sendPhoneOtp.mockRejectedValue(
      Object.assign(new Error("Firebase: Error (auth/error-code:-39)."), {
        code: "auth/error-code:-39",
      }),
    );

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    enterPhonePrivacyAndAge();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(
        screen.getByText(authSendErrorMessages.smsUnavailable),
      ).toBeTruthy();
    });
    // Gated for the full quota window, not retried into the abuse budget.
    expect(screen.getByText("05:00")).toBeTruthy();
    expect(captureHandledException).not.toHaveBeenCalled();
    expect(screen.queryByText(toastErrorMessages.requestFailed)).toBeNull();
    expect(screen.queryByLabelText("Verification code")).toBeNull();
  });

  it("given sendPhoneOtp rejects with auth/invalid-app-credential > then shows the security-check copy", async () => {
    sendPhoneOtp.mockRejectedValue(
      Object.assign(new Error("rejected"), {
        code: "auth/invalid-app-credential",
      }),
    );

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    enterPhonePrivacyAndAge();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(
        screen.getByText(authSendErrorMessages.securityCheck),
      ).toBeTruthy();
    });
    expect(screen.getByText("00:15")).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("Phone Number"), {
      target: { value: "0899999999" },
    });
    expect(screen.getByText("00:15")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Sign in" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(screen.queryByText(toastErrorMessages.requestFailed)).toBeNull();
  });

  it("given sendPhoneOtp rejects with auth/captcha-check-failed > then shows the security-check copy", async () => {
    sendPhoneOtp.mockRejectedValue(
      Object.assign(new Error("rejected"), {
        code: "auth/captcha-check-failed",
      }),
    );

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    enterPhonePrivacyAndAge();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(
        screen.getByText(authSendErrorMessages.securityCheck),
      ).toBeTruthy();
    });
  });

  it("given sendPhoneOtp rejects with auth/invalid-phone-number > then shows the invalid-phone copy", async () => {
    sendPhoneOtp.mockRejectedValue(
      Object.assign(new Error("invalid"), {
        code: "auth/invalid-phone-number",
      }),
    );

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    enterPhonePrivacyAndAge();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(screen.getByText(authSendErrorMessages.invalidPhone)).toBeTruthy();
    });
    expect(captureHandledException).not.toHaveBeenCalled();
  });

  it("given sendPhoneOtp rejects because Firebase is not configured > then shows the not-configured copy", async () => {
    sendPhoneOtp.mockRejectedValue(
      Object.assign(new Error("Firebase is not configured"), {
        code: "gogocash/firebase-not-configured",
      }),
    );

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    enterPhonePrivacyAndAge();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(
        screen.getByText(authSendErrorMessages.notConfigured),
      ).toBeTruthy();
    });
  });

  it("given the user edits the phone after a failure > then the failure notice clears", async () => {
    sendPhoneOtp.mockRejectedValue(new Error("network"));

    render(createElement(CustomerAuthScreen, { mode: "login" }));
    enterPhonePrivacyAndAge();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => {
      expect(screen.getByText(toastErrorMessages.requestFailed)).toBeTruthy();
    });

    fireEvent.change(screen.getByPlaceholderText("Phone Number"), {
      target: { value: "0812346788" },
    });

    expect(screen.queryByText(toastErrorMessages.requestFailed)).toBeNull();
  });
});
