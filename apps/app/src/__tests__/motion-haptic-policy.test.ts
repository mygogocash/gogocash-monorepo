import { describe, expect, it } from "vitest";

import { HAPTIC_KINDS } from "@mobile/lib/haptics";
import { motion } from "@mobile/theme/motion";

/*
 * The haptic language (owner approved 2026-10-22, extended 2026-10-24) has
 * six kinds — valueChanged, press, commit, success, failure, attention — and
 * this table says WHEN each one fires. That is the whole difference between
 * tactile and irritating.
 *
 * The "none" rows carry the most weight. Silence by default, feedback only
 * where something COMMITTED — a haptic on every touch is what makes an app
 * feel cheap rather than expensive.
 */
describe("motion.haptic policy", () => {
  it("fires valueChanged when the member changes what they are looking at, or flips or copies a value", () => {
    expect(motion.haptic.segmentChange).toBe("valueChanged");
    expect(motion.haptic.toggle).toBe("valueChanged");
    expect(motion.haptic.valueCopied).toBe("valueChanged");
  });

  it("fires the light press when something is pressed", () => {
    expect(motion.haptic.primaryPress).toBe("press");
  });

  it("fires press when a held row lifts to drag, and valueChanged as it takes each new slot", () => {
    expect(motion.haptic.dragLift).toBe("press");
    expect(motion.haptic.dragStep).toBe("valueChanged");
  });

  it("fires success and failure only on a committed write", () => {
    expect(motion.haptic.saveLanded).toBe("success");
    expect(motion.haptic.rewardLanded).toBe("success");
    expect(motion.haptic.saveFailed).toBe("failure");
  });

  it("fires the harder commit knock on the tap that confirms an irreversible money step (owner, 2026-10-24)", () => {
    expect(motion.haptic.commit).toBe("commit");
  });

  it("fires the Warning feel when an action is refused short of failure (owner, 2026-10-24)", () => {
    expect(motion.haptic.refused).toBe("attention");
  });

  it("ticks on a refresh, a stepper step, and presses on a long-press menu; warns at a stepper limit (owner, 2026-11-10)", () => {
    expect(motion.haptic.refreshStart).toBe("valueChanged");
    expect(motion.haptic.stepTick).toBe("valueChanged");
    expect(motion.haptic.longPressMenu).toBe("press");
    expect(motion.haptic.stepLimit).toBe("attention");
  });

  // Sheets opening or closing are silent in the language, like navigation; so
  // is signing out (owner, 2026-10-24): leaving is not good news.
  it.each(["scroll", "navigate", "listPage", "sheetOpen", "signedOut"] as const)(
    "stays silent on %s",
    (moment) => {
      expect(motion.haptic[moment]).toBe("none");
    },
  );

  it("names only kinds the wrapper actually plays", () => {
    const kinds = new Set<string>([...HAPTIC_KINDS, "none"]);
    for (const kind of Object.values(motion.haptic)) {
      expect(kinds.has(kind)).toBe(true);
    }
  });
});
