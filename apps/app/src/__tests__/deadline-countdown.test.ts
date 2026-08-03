import { describe, expect, it } from "vitest";

import { secondsUntilDeadline } from "@mobile/auth/useDeadlineCountdown";

// GH #1157: a closed-beta tester saw `00:42` on the OTP step while the provider
// session had already expired, because the countdown counted fired timers rather
// than elapsed time. These pin the wall-clock arithmetic the fix depends on.
describe("secondsUntilDeadline", () => {
  it("reports 0 when no deadline is pending", () => {
    expect(secondsUntilDeadline(null, 1_000_000)).toBe(0);
  });

  it("rounds up so a partial second still renders as remaining", () => {
    expect(secondsUntilDeadline(1_000_500, 1_000_000)).toBe(1);
    expect(secondsUntilDeadline(1_059_000, 1_000_000)).toBe(59);
  });

  it("never goes negative once the deadline has passed", () => {
    expect(secondsUntilDeadline(1_000_000, 1_000_000)).toBe(0);
    expect(secondsUntilDeadline(1_000_000, 9_999_999)).toBe(0);
  });

  it("counts time that elapsed while the JS thread was suspended", () => {
    const deadline = 1_059_000;
    // Backgrounded to read the SMS: no timer fired, but 45s of wall clock passed.
    expect(secondsUntilDeadline(deadline, 1_045_000)).toBe(14);
    expect(secondsUntilDeadline(deadline, 1_120_000)).toBe(0);
  });
});
