import { describe, expect, it, vi } from "vitest";

import { playHaptic, type HapticEngine } from "@mobile/lib/hapticMoment";
import { motion } from "@mobile/theme/motion";

/*
 * `motion-haptic-policy.test.ts` pins the TABLE — that segmentChange reads
 * "selection", that scroll reads "none". It can only compare strings, because
 * until now nothing read the table. This pins the READING of it: a call site
 * names the moment, and the policy alone decides whether anything fires.
 *
 * That is what makes "none" a real answer rather than a comment. A call site
 * that reached for `haptics.selection()` directly could not express silence.
 */
function fakeEngine() {
  return {
    error: vi.fn(async () => {}),
    impact: vi.fn(async () => {}),
    light: vi.fn(async () => {}),
    selection: vi.fn(async () => {}),
    success: vi.fn(async () => {}),
  } satisfies HapticEngine;
}

function calls(engine: ReturnType<typeof fakeEngine>) {
  return Object.entries(engine)
    .filter(([, fn]) => fn.mock.calls.length > 0)
    .map(([verb]) => verb);
}

describe("playHaptic", () => {
  it.each([
    ["segmentChange", "selection"],
    ["sheetOpen", "impact"],
    ["primaryPress", "impact"],
    ["saveLanded", "success"],
    ["saveFailed", "error"],
    ["launchIntro", "light"],
  ] as const)("fires %s as %s, and nothing else", (moment, verb) => {
    const engine = fakeEngine();

    playHaptic(moment, engine);

    expect(calls(engine)).toEqual([verb]);
    expect(engine[verb]).toHaveBeenCalledTimes(1);
  });

  it.each(["scroll", "navigate", "listPage"] as const)(
    "stays silent on %s",
    (moment) => {
      const engine = fakeEngine();

      playHaptic(moment, engine);

      expect(calls(engine)).toEqual([]);
    },
  );

  it("covers every moment the policy names", () => {
    // A moment added to the table with no verb the engine has would throw here
    // rather than at a member's thumb.
    const engine = fakeEngine();
    for (const moment of Object.keys(motion.haptic) as Array<
      keyof typeof motion.haptic
    >) {
      expect(() => playHaptic(moment, engine)).not.toThrow();
    }
  });

  it("swallows a failing engine — feedback never breaks the press", async () => {
    const engine = fakeEngine();
    engine.success.mockRejectedValueOnce(new Error("no native module"));

    expect(() => playHaptic("saveLanded", engine)).not.toThrow();
    // An unhandled rejection here would fail the run, which is the point.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
});
