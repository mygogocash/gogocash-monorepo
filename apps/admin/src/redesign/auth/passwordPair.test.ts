/**
 * The new password and its confirmation (Reset password, Accept invite): the
 * first thing wrong, in field order (#5705 P2-18, review r1 L3).
 */
import { describe, expect, it } from "vitest";

import { MIN_PASSWORD, passwordPairProblem } from "./passwordPair";

describe("passwordPairProblem", () => {
  it("given 7 characters > short; given exactly 8, confirmed > nothing wrong", () => {
    expect(MIN_PASSWORD).toBe(8);
    expect(passwordPairProblem("1234567", "1234567")).toBe("short");
    expect(passwordPairProblem("12345678", "12345678")).toBeNull();
  });

  it("given a short password and no confirmation > the password comes first", () => {
    expect(passwordPairProblem("", "")).toBe("short");
  });

  it("given a long enough password > an empty confirmation, then a different one", () => {
    expect(passwordPairProblem("password1", "")).toBe("confirmEmpty");
    expect(passwordPairProblem("password1", "password2")).toBe("mismatch");
    expect(passwordPairProblem("password1", "password1")).toBeNull();
  });
});
