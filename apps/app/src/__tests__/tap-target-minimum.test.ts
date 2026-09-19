import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  MINIMUM_TAP_TARGET,
  TAP_TARGET_HIT_SLOP,
  minimumTapTargetStyle,
} from "@mobile/theme/tapTarget";
import { premiumCompactOutlineButtonStyle } from "@mobile/theme/premiumPanelCard";
import { lightColors } from "@mobile/theme/colorPalettes";

/**
 * #1749 — ten controls painted boxes under the 24pt WCAG 2.2 SC 2.5.8 floor,
 * measured in the running app at 320, 360, 390 and 430 (the sizes made no
 * difference; these are size-independent):
 *
 *   "View all →"          72 x 20   Home, Quest, Membership, Subscription,
 *                                   GoGoTrack, Pricing, Login, Register,
 *                                   MyCashback, Link MyCashback
 *   FAQ question rows    226 x 21   Missing Orders
 *   "Link Email"          64 x 19   Personal Information
 *   "Link Phone Number"  126 x 19   Personal Information
 *   copy control          14 x 14   Wallet
 *
 * react-native-web implements `hitSlop` only on the legacy `Touchable`, so on
 * web the painted box IS the target — there is no invisible margin making these
 * bigger. On native they were also under the 44pt HIG target with no slop.
 *
 * This suite reads sources rather than mounting ten screens: the defect is a
 * missing style at a call site, which is exactly what a source signal catches.
 * The live measurement in the browser is the acceptance check.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

/** Every call site the audit measured under the floor. */
const FIXED_SITES = [
  "screens/home/PromoSection.tsx",
  "screens/home/TopBrandSection.tsx",
  "screens/ExploreOtherShopsSection.tsx",
  "screens/CustomerMissingOrdersScreen.tsx",
  "screens/CustomerWalletScreen.tsx",
  "components/ProfileInfoPanel.tsx",
] as const;

describe("#1749 — the shared floor", () => {
  it("is the WCAG 2.2 SC 2.5.8 minimum", () => {
    expect(MINIMUM_TAP_TARGET).toBe(24);
    expect(minimumTapTargetStyle.minHeight).toBe(24);
  });

  it("reaches the 44pt native target once slop is added", () => {
    expect(MINIMUM_TAP_TARGET + TAP_TARGET_HIT_SLOP * 2).toBeGreaterThanOrEqual(44);
  });

  it("centres the label so the taller box does not shift the text", () => {
    expect(minimumTapTargetStyle.justifyContent).toBe("center");
  });
});

describe("#1749 — every measured call site adopts it", () => {
  it.each(FIXED_SITES)("%s uses the shared floor", (file) => {
    const source = read(file);
    expect(source, `${file} does not import the shared floor`).toContain(
      "@mobile/theme/tapTarget",
    );
  });

  /**
   * Everywhere there is a Pressable to hang it on. ProfileInfoPanel is `Link
   * asChild` over a Text — no Pressable — so its painted 24pt box carries the
   * whole target and native does not get the extra 20pt. 24 is the floor and
   * is met; restructuring that grid for the HIG ideal is not worth the churn.
   */
  it.each(FIXED_SITES.filter((f) => f !== "components/ProfileInfoPanel.tsx"))(
    "%s restores the native target with hitSlop",
    (file) => {
      expect(read(file)).toContain("TAP_TARGET_HIT_SLOP");
    },
  );

  it("the Wallet copy control is no longer a 14pt glyph in a 14pt box", () => {
    const source = read("screens/CustomerWalletScreen.tsx");
    // The icon may stay small; the CONTROL may not.
    expect(source).toContain("minimumTapTargetStyle");
  });
});

describe("UX-04 — the shared compact outline button keeps the 44 floor", () => {
  it("resolves minHeight 44 so every consumer inherits it", () => {
    expect(premiumCompactOutlineButtonStyle(lightColors).minHeight).toBe(44);
    expect(
      premiumCompactOutlineButtonStyle(lightColors, { minHeight: 44 }).minHeight,
    ).toBe(44);
  });

  it("the OS-grant Open Settings button rides that style (UX-04-AC01)", () => {
    // #2669 adjacent: the checklist's recovery CTA must not regress to a
    // sub-floor painted box. (The 36pt button in that issue is the GoGoSpend
    // slip-media surface — out of scope for the UX plan, tracked there.)
    const source = read("components/OsGrantChecklistSection.tsx");
    expect(source).toContain("premiumCompactOutlineButtonStyle");
    expect(source).toContain("styles.openButton");
  });
});

describe("#1749 — the inline exception is honoured, not forgotten", () => {
  it("leaves legal prose links alone", () => {
    // SC 2.5.8 exempts a target inline in a sentence, sized by the line-height
    // of the text around it. Padding these would break the paragraph.
    const legal = read("legal/legalMarkdown.tsx");
    expect(legal).not.toContain("minimumTapTargetStyle");
    expect(legal).toContain("legalLink");
  });
});
