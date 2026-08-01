// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from "vitest";

import { FIREBASE_NOT_CONFIGURED_CODE } from "@mobile/auth/authSendErrorKind";

const signInWithEmailAndPassword = vi.fn();
const createUserWithEmailAndPassword = vi.fn();
const sendPasswordResetEmail = vi.fn();
const updatePassword = vi.fn();

vi.mock("firebase/auth", () => ({
  signInWithEmailAndPassword: (...args: unknown[]) =>
    signInWithEmailAndPassword(...args),
  createUserWithEmailAndPassword: (...args: unknown[]) =>
    createUserWithEmailAndPassword(...args),
  sendPasswordResetEmail: (...args: unknown[]) =>
    sendPasswordResetEmail(...args),
  updatePassword: (...args: unknown[]) => updatePassword(...args),
}));

const isFirebaseConfigured = vi.fn(() => true);
let currentUser: unknown = null;

vi.mock("@mobile/auth/firebaseClient", () => ({
  getClientAuth: () => ({ kind: "auth", currentUser }),
  isFirebaseConfigured: () => isFirebaseConfigured(),
}));

const credential = {
  user: { getIdToken: vi.fn().mockResolvedValue("email-id-token") },
};

describe("emailPasswordAuth > signInWithEmail", () => {
  beforeEach(() => {
    isFirebaseConfigured.mockReturnValue(true);
    signInWithEmailAndPassword.mockReset().mockResolvedValue(credential);
    createUserWithEmailAndPassword.mockReset().mockResolvedValue(credential);
  });

  it("given valid credentials > then returns the Firebase ID token", async () => {
    const { signInWithEmail } = await import("@mobile/auth/emailPasswordAuth");

    await expect(
      signInWithEmail("user@example.com", "hunter22"),
    ).resolves.toEqual({
      idToken: "email-id-token",
    });
    expect(signInWithEmailAndPassword).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "auth" }),
      "user@example.com",
      "hunter22",
    );
  });

  it("given Firebase is not configured > then throws the configured error code", async () => {
    isFirebaseConfigured.mockReturnValue(false);
    const { signInWithEmail } = await import("@mobile/auth/emailPasswordAuth");

    await expect(
      signInWithEmail("user@example.com", "pw"),
    ).rejects.toMatchObject({
      code: FIREBASE_NOT_CONFIGURED_CODE,
    });
    expect(signInWithEmailAndPassword).not.toHaveBeenCalled();
  });
});

describe("emailPasswordAuth > registerWithEmail", () => {
  beforeEach(() => {
    isFirebaseConfigured.mockReturnValue(true);
    createUserWithEmailAndPassword.mockReset().mockResolvedValue(credential);
  });

  it("given a new account > then creates it and returns the Firebase ID token", async () => {
    const { registerWithEmail } =
      await import("@mobile/auth/emailPasswordAuth");

    await expect(
      registerWithEmail("new@example.com", "hunter22"),
    ).resolves.toEqual({
      idToken: "email-id-token",
    });
    expect(createUserWithEmailAndPassword).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "auth" }),
      "new@example.com",
      "hunter22",
    );
  });
});

describe("emailPasswordAuth > sendEmailPasswordReset", () => {
  beforeEach(() => {
    isFirebaseConfigured.mockReturnValue(true);
    sendPasswordResetEmail.mockReset().mockResolvedValue(undefined);
  });

  it("given an email > then asks Firebase to send a reset link", async () => {
    const { sendEmailPasswordReset } =
      await import("@mobile/auth/emailPasswordAuth");

    await expect(
      sendEmailPasswordReset("locked@example.com"),
    ).resolves.toBeUndefined();
    expect(sendPasswordResetEmail).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "auth" }),
      "locked@example.com",
    );
  });

  it("given Firebase is not configured > then throws before calling Firebase", async () => {
    isFirebaseConfigured.mockReturnValue(false);
    const { sendEmailPasswordReset } =
      await import("@mobile/auth/emailPasswordAuth");

    await expect(
      sendEmailPasswordReset("locked@example.com"),
    ).rejects.toMatchObject({
      code: FIREBASE_NOT_CONFIGURED_CODE,
    });
    expect(sendPasswordResetEmail).not.toHaveBeenCalled();
  });
});

describe("emailPasswordAuth > hasEmailPasswordCredential", () => {
  beforeEach(() => {
    isFirebaseConfigured.mockReturnValue(true);
  });

  it("given a user with a password provider > then true", async () => {
    currentUser = {
      email: "user@example.com",
      providerData: [{ providerId: "password" }],
      uid: "u1",
    };
    const { hasEmailPasswordCredential } =
      await import("@mobile/auth/emailPasswordAuth");
    await expect(hasEmailPasswordCredential()).resolves.toBe(true);
  });

  it("given a phone/social-only user or no user > then false", async () => {
    const { hasEmailPasswordCredential } =
      await import("@mobile/auth/emailPasswordAuth");

    currentUser = { providerData: [{ providerId: "phone" }], uid: "u1" };
    await expect(hasEmailPasswordCredential()).resolves.toBe(false);

    currentUser = null;
    await expect(hasEmailPasswordCredential()).resolves.toBe(false);
  });
});

describe("emailPasswordAuth > changeEmailPassword", () => {
  beforeEach(() => {
    isFirebaseConfigured.mockReturnValue(true);
    updatePassword.mockReset().mockResolvedValue(undefined);
  });

  it("given a signed-in user > then updates the Firebase password", async () => {
    currentUser = { uid: "u1", providerData: [{ providerId: "password" }] };
    const { changeEmailPassword } =
      await import("@mobile/auth/emailPasswordAuth");

    await expect(changeEmailPassword("brand-new-pw")).resolves.toBeUndefined();
    expect(updatePassword).toHaveBeenCalledWith(currentUser, "brand-new-pw");
  });

  it("given no signed-in Firebase user > then throws the no-current-user code", async () => {
    currentUser = null;
    const { changeEmailPassword } =
      await import("@mobile/auth/emailPasswordAuth");
    const { NO_CURRENT_USER_CODE } =
      await import("@mobile/auth/emailAuthErrorKind");

    await expect(changeEmailPassword("brand-new-pw")).rejects.toMatchObject({
      code: NO_CURRENT_USER_CODE,
    });
    expect(updatePassword).not.toHaveBeenCalled();
  });
});

describe("emailAuthErrorKind > toEmailAuthErrorKind", () => {
  it("maps Firebase error codes to screen-facing kinds without leaking account existence", async () => {
    const { toEmailAuthErrorKind, NO_CURRENT_USER_CODE } =
      await import("@mobile/auth/emailAuthErrorKind");
    const err = (code: string) => Object.assign(new Error(code), { code });

    // Wrong password and unknown user collapse into ONE kind — a different
    // message per case would let an attacker probe which emails exist. Migrated
    // accounts with no password credential also land here (Firebase returns
    // invalid-credential), and the copy nudges them to reset.
    expect(toEmailAuthErrorKind(err("auth/wrong-password"))).toBe(
      "invalid-credentials",
    );
    expect(toEmailAuthErrorKind(err("auth/invalid-credential"))).toBe(
      "invalid-credentials",
    );
    expect(toEmailAuthErrorKind(err("auth/user-not-found"))).toBe(
      "invalid-credentials",
    );

    expect(toEmailAuthErrorKind(err("auth/email-already-in-use"))).toBe(
      "email-in-use",
    );
    expect(toEmailAuthErrorKind(err("auth/weak-password"))).toBe(
      "weak-password",
    );
    expect(toEmailAuthErrorKind(err("auth/invalid-email"))).toBe(
      "invalid-email",
    );
    expect(toEmailAuthErrorKind(err("auth/missing-email"))).toBe(
      "invalid-email",
    );
    // Change-password on a stale/absent session routes to a re-auth prompt.
    expect(toEmailAuthErrorKind(err("auth/requires-recent-login"))).toBe(
      "requires-recent-login",
    );
    expect(toEmailAuthErrorKind(err(NO_CURRENT_USER_CODE))).toBe(
      "requires-recent-login",
    );
    expect(toEmailAuthErrorKind(err("auth/too-many-requests"))).toBe(
      "rate-limit",
    );
    expect(toEmailAuthErrorKind(err("auth/anything-else"))).toBe("generic");
    expect(toEmailAuthErrorKind(new Error("no code"))).toBe("generic");
  });
});
