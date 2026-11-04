import { describe, expect, it, vi } from "vitest";

import { playHaptic, type HapticEngine } from "@mobile/lib/hapticMoment";
import { motion } from "@mobile/theme/motion";

/*
 * `motion-haptic-policy.test.ts` pins the TABLE — that segmentChange reads
 * "valueChanged", that scroll reads "none". It can only compare strings. This
 * pins the READING of it: a call site names the moment, and the policy alone
 * decides whether anything fires, and which kind.
 *
 * That is what makes "none" a real answer rather than a comment. A call site
 * that reached for `haptics.selection()` directly could not express silence.
 */
function fakeEngine() {
  return {
    moment: vi.fn(async (_kind: string) => {}),
  } satisfies HapticEngine;
}

describe("playHaptic", () => {
  it.each([
    ["segmentChange", "valueChanged"],
    ["primaryPress", "press"],
    ["commit", "commit"],
    ["saveLanded", "success"],
    ["saveFailed", "failure"],
    ["refused", "attention"],
    ["valueCopied", "valueChanged"],
    ["toggle", "valueChanged"],
    ["rewardLanded", "success"],
    ["dragLift", "press"],
    ["dragStep", "valueChanged"],
  ] as const)("fires %s as %s, once", (moment, kind) => {
    const engine = fakeEngine();

    playHaptic(moment, engine);

    expect(engine.moment.mock.calls).toEqual([[kind]]);
  });

  it.each(["scroll", "navigate", "listPage", "sheetOpen", "signedOut"] as const)(
    "stays silent on %s",
    (moment) => {
      const engine = fakeEngine();

      playHaptic(moment, engine);

      expect(engine.moment).not.toHaveBeenCalled();
    },
  );

  it("covers every moment the policy names", () => {
    // A moment added to the table must be pinned above, so its kind is a
    // decision rather than an accident; and it must never throw at a thumb.
    const pinned = new Set([
      "segmentChange",
      "primaryPress",
      "commit",
      "saveLanded",
      "saveFailed",
      "refused",
      "valueCopied",
      "toggle",
      "rewardLanded",
      "dragLift",
      "dragStep",
      "scroll",
      "navigate",
      "listPage",
      "sheetOpen",
      "signedOut",
    ]);
    const engine = fakeEngine();
    for (const moment of Object.keys(motion.haptic) as Array<
      keyof typeof motion.haptic
    >) {
      expect(pinned.has(moment), moment).toBe(true);
      expect(() => playHaptic(moment, engine)).not.toThrow();
    }
  });

  it("swallows a failing engine — feedback never breaks the press", async () => {
    const engine = fakeEngine();
    engine.moment.mockRejectedValueOnce(new Error("no native module"));

    expect(() => playHaptic("saveLanded", engine)).not.toThrow();
    // An unhandled rejection here would fail the run, which is the point.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it("swallows an engine that throws before returning a promise", () => {
    const engine = {
      moment: vi.fn(() => {
        throw new Error("engine missing");
      }),
    } as unknown as HapticEngine;

    expect(() => playHaptic("primaryPress", engine)).not.toThrow();
  });
});
