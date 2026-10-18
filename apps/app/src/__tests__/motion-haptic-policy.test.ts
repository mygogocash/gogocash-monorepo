import { describe, expect, it } from "vitest";

import { haptics } from "@mobile/lib/haptics";
import { motion } from "@mobile/theme/motion";

/*
 * The four verbs already ship. What did not exist is WHEN to fire which, and
 * that is the whole difference between tactile and irritating.
 *
 * The "none" rows carry the most weight. Silence by default, feedback only
 * where something COMMITTED — a haptic on every touch is what makes an app
 * feel cheap rather than expensive.
 */
describe("motion.haptic policy", () => {
  it("fires selection when the member changes what they are looking at", () => {
    expect(motion.haptic.segmentChange).toBe("selection");
  });

  it("fires impact when something is raised or pressed", () => {
    expect(motion.haptic.sheetOpen).toBe("impact");
    expect(motion.haptic.primaryPress).toBe("impact");
  });

  it("fires impact when a held row lifts to drag, and selection as it takes each new slot", () => {
    expect(motion.haptic.dragLift).toBe("impact");
    expect(motion.haptic.dragStep).toBe("selection");
  });

  it("fires success and error only on a committed write", () => {
    expect(motion.haptic.saveLanded).toBe("success");
    expect(motion.haptic.saveFailed).toBe("error");
  });

  it.each(["scroll", "navigate", "listPage"] as const)(
    "stays silent on %s",
    (moment) => {
      expect(motion.haptic[moment]).toBe("none");
    },
  );

  it("names only verbs the wrapper actually has", () => {
    const verbs = new Set([...Object.keys(haptics), "none"]);
    for (const verb of Object.values(motion.haptic)) {
      expect(verbs.has(verb)).toBe(true);
    }
  });
});
