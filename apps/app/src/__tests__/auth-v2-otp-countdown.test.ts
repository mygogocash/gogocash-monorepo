import { describe, expect, it } from "vitest";

import {
  otpCountdownFraction,
  otpRingDashOffset,
  otpRingGeometry,
} from "@mobile/screens/v2/auth/otpCountdown";

/*
 * v2 OTP resend ring (Gojek P7). The ring never owns a timer; it only turns the
 * screen's own countdown into how much arc to draw, so the maths is pinned here.
 */
describe("otpCountdownFraction", () => {
  it("given a fresh 59s lock > then the ring is full", () => {
    expect(otpCountdownFraction(59, 59)).toBe(1);
  });

  it("given part of the lock left > then it is the share still to run", () => {
    expect(otpCountdownFraction(30, 60)).toBe(0.5);
    expect(otpCountdownFraction(43, 59)).toBeCloseTo(43 / 59, 10);
  });

  it("given the lock has run out > then the ring is empty", () => {
    expect(otpCountdownFraction(0, 59)).toBe(0);
  });

  it("given a value outside the lock > then it clamps to 0..1", () => {
    expect(otpCountdownFraction(90, 59)).toBe(1);
    expect(otpCountdownFraction(-3, 59)).toBe(0);
  });

  it("given a zero or negative total > then the ring is empty instead of dividing by zero", () => {
    expect(otpCountdownFraction(10, 0)).toBe(0);
    expect(otpCountdownFraction(0, 0)).toBe(0);
    expect(otpCountdownFraction(10, -5)).toBe(0);
  });

  it("given a non-finite input > then the ring is empty", () => {
    expect(otpCountdownFraction(Number.NaN, 59)).toBe(0);
    expect(otpCountdownFraction(10, Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe("otp ring geometry", () => {
  it("given the 16dp ring at a 2.5dp stroke > then the stroke stays inside the box", () => {
    const { center, radius, circumference } = otpRingGeometry(16, 2.5);
    expect(center).toBe(8);
    expect(radius).toBe(6.75);
    expect(circumference).toBeCloseTo(2 * Math.PI * 6.75, 10);
    expect(radius + 2.5 / 2).toBeLessThanOrEqual(8);
  });

  it("given a fraction > then the dash offset hides the spent share", () => {
    expect(otpRingDashOffset(100, 1)).toBe(0);
    expect(otpRingDashOffset(100, 0.25)).toBe(75);
    expect(otpRingDashOffset(100, 0)).toBe(100);
    expect(otpRingDashOffset(100, 4)).toBe(0);
    expect(otpRingDashOffset(100, Number.NaN)).toBe(100);
  });
});
