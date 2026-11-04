import { describe, expect, it, vi } from "vitest";

import { holdAnimationCallbacks, resetAnimationCallbacksForTests, withTiming } from "@mobile/test-support/reanimatedStub";

// A test that holds animation callbacks and then fails before its flush must
// not leave every later test's animations "running" (review, 2026-10-23).
describe("reanimated stub held callbacks", () => {
  it("reset > given a hold that was never flushed > then the next animation finishes at once", () => {
    holdAnimationCallbacks();
    resetAnimationCallbacksForTests();
    const done = vi.fn();
    withTiming(1, {}, done);
    expect(done).toHaveBeenCalledWith(true);
  });
});
