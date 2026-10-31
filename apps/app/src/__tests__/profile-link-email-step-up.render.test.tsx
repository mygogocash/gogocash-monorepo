import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #4417: linking an email and password asks for step 1 only when the server
 * does, then sends the same email token and password login with the proof.
 */

const harness = vi.hoisted(() => ({
  linkEmailPassword: vi.fn(),
  replace: vi.fn(),
  requestProof: vi.fn(),
  session: { _id: "member-1", access_token: "backend-jwt", email: "" },
  updateSession: vi.fn(async () => true),
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("expo-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("expo-router")>();
  const router = { ...actual.router, replace: harness.replace };
  return { ...actual, router, useRouter: () => router };
});
vi.mock("../../modules/secure-window/useSecureWindow", () => ({
  useSecureWindow: () => {},
}));
vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api.test",
  }),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => harness.session,
}));
vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({
    getSession: async () => harness.session,
    updateSessionIfAccessTokenMatches: harness.updateSession,
  }),
}));
vi.mock("@mobile/auth/emailPasswordAuth", () => ({
  registerWithEmail: vi.fn(async () => ({ idToken: "pw-token" })),
  signInWithEmail: vi.fn(async () => ({ idToken: "pw-token" })),
}));
vi.mock("@mobile/auth/emailLink", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/auth/emailLink")>();
  return {
    ...actual,
    linkEmailPassword: harness.linkEmailPassword,
    requestEmailOtp: vi.fn(async () => undefined),
    verifyEmailOtp: vi.fn(async () => ({ tempToken: "tmp-new" })),
  };
});
vi.mock("@mobile/screens/guide/profileInfo/useAddSignInStepUp", () => ({
  useAddSignInStepUp: () => ({
    requestProof: harness.requestProof,
    sheet: null,
  }),
}));

import { EmailLinkError } from "@mobile/auth/emailLink";
import { CustomerProfileLinkEmailScreen } from "@mobile/screens/CustomerProfileLinkEmailScreen";

const FIRST = {
  apiUrl: "https://api.test",
  backendAccessToken: "backend-jwt",
  firebaseIdToken: "pw-token",
  tempToken: "tmp-new",
};

async function submit() {
  render(createElement(CustomerProfileLinkEmailScreen));
  fireEvent.change(screen.getByPlaceholderText("Email"), {
    target: { value: "new@example.com" },
  });
  await act(async () => {
    fireEvent.click(screen.getByText("Send code"));
  });
  fireEvent.change(screen.getByPlaceholderText("Verification code"), {
    target: { value: "123456" },
  });
  fireEvent.change(screen.getByPlaceholderText("New password"), {
    target: { value: "secret12" },
  });
  fireEvent.change(screen.getByPlaceholderText("Confirm password"), {
    target: { value: "secret12" },
  });
  await act(async () => {
    fireEvent.click(screen.getByText("Verify and create password"));
  });
  await act(async () => {});
}

describe("link email and password: step 1 (#4417)", () => {
  beforeEach(() => {
    harness.linkEmailPassword.mockReset();
    harness.replace.mockReset();
    harness.requestProof.mockReset();
  });

  it("PIN: the server links at once (switches off) > no step 1, today's request", async () => {
    harness.linkEmailPassword.mockResolvedValueOnce({
      email: "new@example.com",
    });
    await submit();
    expect(harness.requestProof).not.toHaveBeenCalled();
    expect(harness.linkEmailPassword.mock.calls).toEqual([[FIRST]]);
    expect(harness.replace).toHaveBeenCalledWith("/");
  });

  it("the server asks > step 1, then the same token and login again with the proof", async () => {
    harness.linkEmailPassword
      .mockRejectedValueOnce(
        new EmailLinkError("ADD_SIGN_IN_PROOF_REQUIRED", 400),
      )
      .mockResolvedValueOnce({ email: "new@example.com" });
    harness.requestProof.mockResolvedValueOnce("proof-1");
    await submit();
    expect(harness.requestProof).toHaveBeenCalledWith({
      again: false,
      purpose: "email_password_link",
      support: false,
    });
    expect(harness.linkEmailPassword.mock.calls).toEqual([
      [FIRST],
      [{ ...FIRST, reauthProof: "proof-1" }],
    ]);
    expect(harness.replace).toHaveBeenCalledWith("/");
  });

  it("the member closes step 1 > no error, nothing linked, the form stays", async () => {
    harness.linkEmailPassword.mockRejectedValueOnce(
      new EmailLinkError("ADD_SIGN_IN_PROOF_REQUIRED", 400),
    );
    harness.requestProof.mockResolvedValueOnce(null);
    await submit();
    expect(harness.linkEmailPassword).toHaveBeenCalledTimes(1);
    expect(harness.replace).not.toHaveBeenCalled();
    expect(
      screen.queryByText(
        "For your security, confirm it's you first, then try again.",
      ),
    ).toBeNull();
    expect(screen.getByPlaceholderText("New password")).toBeTruthy();
  });

  it("the server says support > the sheet opens on support", async () => {
    harness.linkEmailPassword.mockRejectedValueOnce(
      new EmailLinkError("SUPPORT_REQUIRED", 400),
    );
    harness.requestProof.mockResolvedValueOnce(null);
    await submit();
    expect(harness.requestProof).toHaveBeenCalledWith({
      again: false,
      purpose: "email_password_link",
      support: true,
    });
  });

  it("the proof is refused twice > the step-up words", async () => {
    harness.linkEmailPassword.mockRejectedValue(
      new EmailLinkError("ADD_SIGN_IN_PROOF_REQUIRED", 400),
    );
    harness.requestProof
      .mockResolvedValueOnce("proof-1")
      .mockResolvedValueOnce("proof-2");
    await submit();
    expect(harness.requestProof).toHaveBeenCalledTimes(2);
    expect(harness.linkEmailPassword).toHaveBeenCalledTimes(3);
    expect(
      screen.getByText(
        "For your security, confirm it's you first, then try again.",
      ),
    ).toBeTruthy();
  });

  it("PIN: the proof is refused twice > the second round says again", async () => {
    harness.linkEmailPassword.mockRejectedValue(
      new EmailLinkError("ADD_SIGN_IN_PROOF_REQUIRED", 400),
    );
    harness.requestProof
      .mockResolvedValueOnce("proof-1")
      .mockResolvedValueOnce("proof-2");
    await submit();
    expect(
      harness.requestProof.mock.calls.map(([request]) => request.again),
    ).toEqual([false, true]);
  });

  it("PIN: each round sends its own proof > the third add carries the second proof", async () => {
    harness.linkEmailPassword.mockRejectedValue(
      new EmailLinkError("ADD_SIGN_IN_PROOF_REQUIRED", 400),
    );
    harness.requestProof
      .mockResolvedValueOnce("proof-1")
      .mockResolvedValueOnce("proof-2");
    await submit();
    expect(harness.linkEmailPassword.mock.calls).toEqual([
      [FIRST],
      [{ ...FIRST, reauthProof: "proof-1" }],
      [{ ...FIRST, reauthProof: "proof-2" }],
    ]);
  });
});
