import { afterEach, describe, expect, it } from "vitest";

import {
  isDeadLinkError,
  isLongEnough,
  readResetLink,
} from "@mobile/screens/guide/resetLink/resetLinkModel";
import {
  handOverToSignIn,
  peekSignInHandoff,
  spendSignInHandoff,
} from "@mobile/screens/guide/resetLink/signInHandoff";

/*
 * The page a reset email's button opens (owner picked A, 2026-10-09; canvas
 * "ลิงก์ตั้งรหัสผ่านใหม่ · แบบใหม่" A1–A2 + the shared old-link page).
 */

afterEach(() => spendSignInHandoff());

describe("reset link · model", () => {
  it("readResetLink > given a password-reset link > returns its code", () => {
    expect(readResetLink({ mode: "resetPassword", oobCode: "CODE-1" })).toBe(
      "CODE-1",
    );
  });

  it("readResetLink > given another kind of link, or no code > returns null", () => {
    expect(readResetLink({ mode: "verifyEmail", oobCode: "CODE-1" })).toBeNull();
    expect(readResetLink({ mode: "resetPassword" })).toBeNull();
    expect(readResetLink({ mode: "resetPassword", oobCode: "" })).toBeNull();
    expect(
      readResetLink({ mode: "resetPassword", oobCode: ["A", "B"] }),
    ).toBeNull();
  });

  it("isDeadLinkError > given an expired, used or orphaned link > true", () => {
    for (const code of [
      "auth/expired-action-code",
      "auth/invalid-action-code",
      "auth/user-disabled",
      "auth/user-not-found",
    ]) {
      expect(isDeadLinkError({ code })).toBe(true);
    }
  });

  it("isDeadLinkError > given a weak password or a network failure > false", () => {
    expect(isDeadLinkError({ code: "auth/weak-password" })).toBe(false);
    expect(isDeadLinkError({ code: "auth/network-request-failed" })).toBe(
      false,
    );
    expect(isDeadLinkError(new Error("boom"))).toBe(false);
  });

  it("isLongEnough > given 5 then 6 characters > false then true", () => {
    expect(isLongEnough("12345")).toBe(false);
    expect(isLongEnough("123456")).toBe(true);
  });

  it("handoff > given a hand-over > is there until spent, then gone", () => {
    expect(peekSignInHandoff()).toBeNull();

    handOverToSignIn({ email: "malee@example.com", then: "signIn" });
    expect(peekSignInHandoff()).toEqual({
      email: "malee@example.com",
      then: "signIn",
    });
    expect(peekSignInHandoff()).not.toBeNull();

    spendSignInHandoff();
    expect(peekSignInHandoff()).toBeNull();
  });
});
