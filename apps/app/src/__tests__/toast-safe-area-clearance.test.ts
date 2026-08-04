import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  getToastBottomClearance,
  mobileShellLayout,
} from "@mobile/design/webDesignParity";

const toastSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../components/Toast.tsx"),
  "utf8",
);

/*
 * #1421 — the toast overlapped the bottom nav on notched devices.
 *
 * The overlay used a STATIC `mobileShellLayout.bottomNavClearance` (108). A
 * constant cannot know the device's safe-area inset, and the nav's own height
 * is inset-dependent: the pill is `minHeight: 86` and #1456 sets its bottom
 * padding to `max(edgeGap, inset)`. So the space the nav actually occupies,
 * measured from the physical bottom edge, is:
 *
 *     86 + max(16, inset)
 *
 * | inset | occupied | static 108 |
 * | ---   | ---      | ---        |
 * | 0  (3-button)          | 102 | fits, 6pt to spare |
 * | 24 (Android gesture)   | 110 | 2pt UNDER the nav  |
 * | 34 (iPhone indicator)  | 120 | 12pt UNDER the nav |
 * | 48 (large indicator)   | 134 | 26pt UNDER the nav |
 *
 * The contrast half of #1421 already shipped in #1449; this is the remaining
 * half, and it is the one the original screenshot actually shows.
 */
describe("getToastBottomClearance", () => {
  const NAV_HEIGHT = mobileShellLayout.bottomNavMinHeight;
  const EDGE_GAP = mobileShellLayout.bottomNavEdgeGap;
  const occupied = (inset: number) => NAV_HEIGHT + Math.max(EDGE_GAP, inset);

  it.each([0, 16, 24, 34, 48])(
    "given a %ipt bottom inset > then the toast clears the nav entirely",
    (inset) => {
      expect(getToastBottomClearance(inset)).toBeGreaterThanOrEqual(
        occupied(inset),
      );
    },
  );

  it("given no inset > then it does not change what non-notched devices already show", () => {
    // Regression guard: the static 108 was correct at inset 0, so this fix must
    // not nudge the toast on 3-button-nav devices. Only notched ones move.
    expect(getToastBottomClearance(0)).toBe(
      mobileShellLayout.bottomNavClearance,
    );
  });

  it("given a growing inset > then clearance never shrinks", () => {
    const values = [0, 16, 24, 34, 48].map(getToastBottomClearance);
    const sorted = [...values].sort((a, b) => a - b);
    expect(values).toEqual(sorted);
  });

  it("given a nonsense inset > then it degrades to the safe floor rather than lifting the toast off-screen", () => {
    // react-native-safe-area-context can report 0 before first layout, and a
    // negative value would otherwise compute a clearance below the nav.
    expect(getToastBottomClearance(-40)).toBe(
      mobileShellLayout.bottomNavClearance,
    );
  });
});

describe("Toast overlay", () => {
  it("derives its bottom clearance from the live safe-area inset", () => {
    expect(toastSource).toContain("useSafeAreaInsets");
    expect(toastSource).toContain("getToastBottomClearance");
  });

  it("no longer hardcodes the static nav clearance in the overlay style", () => {
    // The whole defect: a constant standing in for a device measurement.
    expect(toastSource).not.toMatch(
      /paddingBottom:\s*mobileShellLayout\.bottomNavClearance/,
    );
  });
});
