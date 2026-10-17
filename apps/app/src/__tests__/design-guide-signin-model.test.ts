import { describe, expect, it } from "vitest";

import {
  acceptAllFlips,
  isSignInAgreed,
} from "@mobile/screens/guide/signin/signInGuideModel";

describe("sign-in guide · the 2 required ticks", () => {
  it("isSignInAgreed > given only one box ticked > is not agreed", () => {
    expect(isSignInAgreed({ ageAttested: false, privacyAccepted: true })).toBe(
      false,
    );
    expect(isSignInAgreed({ ageAttested: true, privacyAccepted: false })).toBe(
      false,
    );
  });

  it("isSignInAgreed > given both boxes ticked > is agreed", () => {
    expect(isSignInAgreed({ ageAttested: true, privacyAccepted: true })).toBe(
      true,
    );
  });

  it("acceptAllFlips > given nothing ticked > flips both on", () => {
    expect(
      acceptAllFlips({ ageAttested: false, privacyAccepted: false }),
    ).toEqual({ age: true, privacy: true });
  });

  it("acceptAllFlips > given one box ticked > flips only the other one on", () => {
    expect(
      acceptAllFlips({ ageAttested: false, privacyAccepted: true }),
    ).toEqual({ age: true, privacy: false });
    expect(
      acceptAllFlips({ ageAttested: true, privacyAccepted: false }),
    ).toEqual({ age: false, privacy: true });
  });

  it("acceptAllFlips > given both ticked > flips both off", () => {
    expect(
      acceptAllFlips({ ageAttested: true, privacyAccepted: true }),
    ).toEqual({ age: true, privacy: true });
  });
});
