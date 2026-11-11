import { createElement, type ReactNode } from "react";
import {
  cleanup,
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

// Same seam stubs as customer-auth-live.render.test.tsx.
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

// Email auth seam — the screen dynamic-imports the module, so mocking the
// send functions keeps the firebase package out of the render suite. The
// error-kind mapping and copy stay REAL so the rendered copy is under test.
const signInWithEmail = vi.fn();
const registerWithEmail = vi.fn();
const sendEmailPasswordReset = vi.fn();
vi.mock("@mobile/auth/emailPasswordAuth", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/auth/emailPasswordAuth")>();
  return {
    ...actual,
    signInWithEmail: (...args: unknown[]) => signInWithEmail(...args),
    registerWithEmail: (...args: unknown[]) => registerWithEmail(...args),
    sendEmailPasswordReset: (...args: unknown[]) =>
      sendEmailPasswordReset(...args),
  };
});

const exchangeFirebaseIdToken = vi.fn();
vi.mock("@mobile/auth/firebaseLogin", () => ({
  exchangeFirebaseIdToken: (...args: unknown[]) =>
    exchangeFirebaseIdToken(...args),
}));

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";
import { mobileSessionStorageKey } from "@mobile/auth/session";
import { PASSWORD_RESET_COOLDOWN_SECONDS } from "@mobile/auth/otpSendCooldown";
import { authEmailNoticeMessages } from "@mobile/i18n/toastMessages";
import {
  peekPendingAgeAttestation,
  peekPendingPrivacyAcceptance,
  resetPendingAgeAttestationForTests,
  setPendingAgeAttestation,
  setPendingPrivacyAcceptance,
} from "@mobile/auth/pendingAgeAttestation";

const RESET_PANEL_TEST_ID = "reset-email-sent-panel";
const RESET_COOLDOWN_TIMER_TEST_ID = "reset-email-cooldown-timer";

function readStoredSession(): Record<string, unknown> | null {
  const raw = window.localStorage.getItem(mobileSessionStorageKey);
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
}

function openEmailForm() {
  render(createElement(CustomerAuthScreen, { mode: "login" }));
  fireEvent.click(screen.getByText("Use email instead"));
}

function openEmailFormWithToast() {
  render(
    createElement(
      ToastProvider,
      {},
      createElement(CustomerAuthScreen, { mode: "login" }),
    ),
  );
  fireEvent.click(screen.getByText("Use email instead"));
}

function fillEmailForm(email: string, password: string) {
  fireEvent.change(screen.getByPlaceholderText("Email address"), {
    target: { value: email },
  });
  fireEvent.change(screen.getByPlaceholderText("Password"), {
    target: { value: password },
  });
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: "I have read and understand Privacy Notice and Terms of Service",
    }),
  );
}

/**
 * "Forgot password?" opens the reset surface; it no longer sends from the
 * sign-in form. The address is asked for on that surface, which is the whole
 * point of it — the previous flow refused to act until the member had already
 * filled a field on the screen they were leaving.
 */
function openPasswordResetSurface() {
  fireEvent.click(screen.getByRole("button", { name: "Forgot password?" }));
}

async function requestPasswordReset(email: string) {
  openEmailFormWithToast();
  openPasswordResetSurface();
  fireEvent.change(screen.getByPlaceholderText("Email address"), {
    target: { value: email },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
  await waitFor(() => {
    expect(screen.getByTestId(RESET_PANEL_TEST_ID)).toBeTruthy();
  });
}

/** Whole seconds left on the rendered mm:ss reset gate, or 0 when no timer is shown. */
function latchedResetCooldownSeconds(): number {
  const timer = screen.queryByTestId(RESET_COOLDOWN_TIMER_TEST_ID);
  if (!timer) {
    return 0;
  }
  const [minutes, seconds] = (timer.textContent ?? "").split(":");
  return Number(minutes) * 60 + Number(seconds);
}

describe("CustomerAuthScreen — email/password (backend mode)", () => {
  beforeEach(() => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://api-staging.gogocash.co");
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPendingAgeAttestationForTests();
    routerReplace.mockClear();
    signInWithEmail.mockReset();
    registerWithEmail.mockReset();
    sendEmailPasswordReset.mockReset().mockResolvedValue(undefined);
    exchangeFirebaseIdToken.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPendingAgeAttestationForTests();
  });

  it("phone step > offers a concise email entry that switches to the email form", () => {
    openEmailForm();

    expect(screen.getByPlaceholderText("Email address")).toBeTruthy();
    expect(screen.getByPlaceholderText("Password")).toBeTruthy();
    // The phone field is gone while the email form is active.
    expect(screen.queryByPlaceholderText("Phone Number")).toBeNull();
  });

  it("email sign-in > exchanges the Firebase token, persists the session, and navigates", async () => {
    signInWithEmail.mockResolvedValue({ idToken: "email-id-token" });
    exchangeFirebaseIdToken.mockResolvedValue({
      access_token: "backend-access-token",
      provider: "password",
    });

    openEmailForm();
    fillEmailForm("user@example.com", "hunter22");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(signInWithEmail).toHaveBeenCalledWith(
        "user@example.com",
        "hunter22",
      );
    });
    await waitFor(() => {
      expect(exchangeFirebaseIdToken).toHaveBeenCalledWith({
        apiUrl: "https://api-staging.gogocash.co",
        country: "TH",
        idToken: "email-id-token",
        intent: "login",
        market: "TH",
      });
    });
    await waitFor(() => {
      expect(readStoredSession()?.access_token).toBe("backend-access-token");
    });
    expect(routerReplace).toHaveBeenCalledWith("/");
  });

  it("email sign-in > given wrong credentials > shows one non-probing error, persists nothing", async () => {
    signInWithEmail.mockRejectedValue(
      Object.assign(new Error("bad"), { code: "auth/wrong-password" }),
    );

    openEmailForm();
    fillEmailForm("user@example.com", "wrong");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(screen.getByText(/Email or password is incorrect/)).toBeTruthy();
    });
    expect(exchangeFirebaseIdToken).not.toHaveBeenCalled();
    expect(readStoredSession()).toBeNull();
    expect(routerReplace).not.toHaveBeenCalled();
  });

  // #5166 leftovers: email does not park the flags, but a refused attempt must
  // still drop leftovers from an abandoned social redirect in this tab. Seed
  // after the form is open so mount hydration does not change the path.
  it("#5166 > given a refused email sign-in while pending consent flags are set > both flags are dropped", async () => {
    signInWithEmail.mockRejectedValue(
      Object.assign(new Error("bad"), { code: "auth/wrong-password" }),
    );

    openEmailForm();
    fillEmailForm("user@example.com", "wrong");
    setPendingAgeAttestation(true);
    setPendingPrivacyAcceptance(true);
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(screen.getByText(/Email or password is incorrect/)).toBeTruthy();
    });
    await waitFor(() => {
      expect(peekPendingAgeAttestation()).toBe(false);
      expect(peekPendingPrivacyAcceptance()).toBe(false);
    });
  });

  it("create-account mode > registers the account then exchanges and navigates", async () => {
    registerWithEmail.mockResolvedValue({ idToken: "new-id-token" });
    exchangeFirebaseIdToken.mockResolvedValue({
      access_token: "new-backend-token",
      provider: "password",
    });

    openEmailForm();
    fireEvent.click(screen.getByText("New to GoGoCash? Create an account"));
    fillEmailForm("new@example.com", "hunter22");
    // Terms §3.1 — Thai majority (≥20) attestation required before register submit.
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "I confirm I am at least 20 years of age and have legal capacity to enter into a binding contract under Thai law.",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    await waitFor(() => {
      expect(registerWithEmail).toHaveBeenCalledWith(
        "new@example.com",
        "hunter22",
      );
    });
    expect(exchangeFirebaseIdToken).toHaveBeenCalledWith({
      ageAttested: true,
      termsEvidence: TERMS_EVIDENCE,
      apiUrl: "https://api-staging.gogocash.co",
      country: "TH",
      idToken: "new-id-token",
      intent: "register",
      market: "TH",
    });
    await waitFor(() => {
      expect(readStoredSession()?.access_token).toBe("new-backend-token");
    });
    expect(signInWithEmail).not.toHaveBeenCalled();
  });

  it("sign-in form > 'Forgot password?' opens a reset surface that asks for the address", async () => {
    openEmailForm();
    openPasswordResetSurface();

    // The surface asks one question. Offering the password here is what let the
    // old flow dead-end, so its absence is part of the contract.
    expect(screen.queryByPlaceholderText("Password")).toBeNull();
    // An empty address cannot send — the member is asked, not scolded.
    expect(
      screen
        .getByRole("button", { name: "Send reset link" })
        .getAttribute("disabled"),
    ).not.toBeNull();

    fireEvent.change(screen.getByPlaceholderText("Email address"), {
      target: { value: "locked@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));

    await waitFor(() => {
      expect(sendEmailPasswordReset).toHaveBeenCalledWith("locked@example.com");
    });
    // Recovery must never sign the user in or exchange a token.
    expect(exchangeFirebaseIdToken).not.toHaveBeenCalled();
    expect(readStoredSession()).toBeNull();
  });

  // #1220 — unknown-email must resolve to the SAME neutral notice as success.
  // A distinct "email not found" toast would let an attacker probe which emails
  // have accounts (enumeration). Migrated lockouts also land here when Firebase
  // collapses missing credentials into auth/user-not-found / invalid-credential.
  it("Forgot password > given unknown email > then shows the same neutral reset notice as success", async () => {
    sendEmailPasswordReset.mockRejectedValue(
      Object.assign(new Error("missing"), { code: "auth/user-not-found" }),
    );

    openEmailFormWithToast();
    openPasswordResetSurface();
    fireEvent.change(screen.getByPlaceholderText("Email address"), {
      target: { value: "nobody@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));

    await waitFor(() => {
      expect(
        screen.getByText(authEmailNoticeMessages.resetEmailSent),
      ).toBeTruthy();
    });
    expect(
      screen.queryByText(/not found|doesn't exist|no account/i),
    ).toBeNull();
    expect(exchangeFirebaseIdToken).not.toHaveBeenCalled();
    expect(readStoredSession()).toBeNull();
  });

  // #1865 — a 2.5s toast is gone before the member has switched to their mail
  // app. The confirmation has to survive the trip to the inbox and back.
  it("Forgot password > then a persistent panel echoes the masked address and inbox guidance", async () => {
    await requestPasswordReset("locked@example.com");

    const panel = screen.getByTestId(RESET_PANEL_TEST_ID);
    expect(panel.textContent).toContain(authEmailNoticeMessages.resetEmailSent);
    expect(panel.textContent).toContain(
      authEmailNoticeMessages.resetEmailInboxHint,
    );
    // The echo is masked even though the member typed it themselves — the panel
    // is shoulder-surfable on a shared screen and the mask costs nothing.
    expect(panel.textContent).toContain("l***@example.com");
    expect(panel.textContent).not.toContain("locked@example.com");
    // No invented TTL: the Firebase reset-link expiry is a console setting that
    // exists nowhere in this repo, so no number may be promised here.
    expect(panel.textContent).not.toMatch(/\d+\s*(hour|minute|day)/i);
  });

  /*
   * #1865 / #1220 — ENUMERATION. If the cooldown latched on the success branch
   * only, "did a countdown appear?" would answer "does this email have an
   * account?" just as loudly as a distinct error message would. Both branches
   * must gate identically.
   */
  it("Forgot password > then latches the same cooldown for a registered and an unknown email", async () => {
    await requestPasswordReset("known@example.com");
    const registeredCooldown = latchedResetCooldownSeconds();
    const registeredPanelText =
      screen.getByTestId(RESET_PANEL_TEST_ID).textContent ?? "";
    cleanup();

    sendEmailPasswordReset.mockRejectedValue(
      Object.assign(new Error("missing"), { code: "auth/user-not-found" }),
    );
    await requestPasswordReset("known@example.com");
    const unknownCooldown = latchedResetCooldownSeconds();
    const unknownPanelText =
      screen.getByTestId(RESET_PANEL_TEST_ID).textContent ?? "";

    expect(registeredCooldown).toBeGreaterThan(0);
    expect(unknownCooldown).toBeGreaterThan(0);
    // Same gate, not merely "a gate on both": a shorter latch is still an oracle.
    expect(Math.abs(registeredCooldown - unknownCooldown)).toBeLessThanOrEqual(
      2,
    );
    expect(registeredCooldown).toBeLessThanOrEqual(
      PASSWORD_RESET_COOLDOWN_SECONDS,
    );
    expect(registeredCooldown).toBeGreaterThan(
      PASSWORD_RESET_COOLDOWN_SECONDS - 3,
    );
    // And the rendered response stays byte-identical between the two branches.
    expect(unknownPanelText).toBe(registeredPanelText);
  });

  it("Forgot password > then the countdown is announced as a timer and blocks a second send", async () => {
    await requestPasswordReset("locked@example.com");

    const timer = screen.getByTestId(RESET_COOLDOWN_TIMER_TEST_ID);
    expect(timer.getAttribute("role")).toBe("timer");
    expect(timer.textContent).toMatch(/^\d{2}:\d{2}$/);

    // Still on the reset surface, so the second attempt is the send control
    // itself — the cooldown has to gate the button the member can actually
    // reach, not one they navigated away from.
    const sendAgain = screen.getByRole("button", { name: "Send reset link" });
    expect(sendAgain.getAttribute("disabled")).not.toBeNull();
    fireEvent.click(sendAgain);
    await waitFor(() => {
      expect(screen.getByTestId(RESET_PANEL_TEST_ID)).toBeTruthy();
    });
    expect(sendEmailPasswordReset).toHaveBeenCalledTimes(1);
  });

  it("create-account mode > hides the 'Forgot password?' link", () => {
    openEmailForm();
    fireEvent.click(screen.getByText("New to GoGoCash? Create an account"));
    expect(
      screen.queryByRole("button", { name: "Forgot password?" }),
    ).toBeNull();
  });

  it("email form > 'Use phone number instead' returns to the phone step", () => {
    openEmailForm();
    fireEvent.click(screen.getByText("Use phone number instead"));

    expect(screen.getByPlaceholderText("Phone Number")).toBeTruthy();
    expect(screen.queryByPlaceholderText("Email address")).toBeNull();
  });
});
