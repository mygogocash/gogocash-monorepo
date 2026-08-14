import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * #1750 — the referral screen was cut off at the right edge on 320pt phones.
 *
 * Measured in the running app at 320x568: the promo pill stating the reward
 * overflowed by 13pt and the referral-code chip by 3pt. The page did not scroll
 * horizontally (`scrollWidth === clientWidth`), so the content was clipped, not
 * reachable — the sentence telling a member what they earn was cut mid-word and
 * the last characters of the code they came to copy sat under the edge.
 *
 * Both held their intrinsic width: the pill because `alignSelf: flex-start`
 * sized it to content while its text was `numberOfLines={1}` and could not
 * wrap, the chip because nothing let it shrink.
 *
 * Clean at 360 and above, so this only ever hit 320-wide devices — but it
 * truncated silently rather than degrading, which is why it is worth a guard.
 */
const source = fs.readFileSync(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../screens/CustomerReferralScreen.tsx",
  ),
  "utf8",
);

function styleBlock(name: string): string {
  const start = source.indexOf(`${name}: {`);
  if (start === -1) throw new Error(`style "${name}" not found`);
  return source.slice(start, source.indexOf("\n  },", start));
}

describe("#1750 — the reward sentence stays readable at 320pt", () => {
  it("lets the promo text wrap instead of pinning it to one line", () => {
    // The single line was what forced the pill past the edge.
    expect(source).not.toMatch(/numberOfLines=\{1\}\s*style=\{styles\.rewardPillText\}/);
  });

  it("stops the pill growing past the column it sits in", () => {
    const pill = styleBlock("rewardPill");
    expect(pill).toContain('alignSelf: "flex-start"');
    expect(pill).toContain('maxWidth: "100%"');
  });

  it("lets the pill's text shrink rather than push the box wider", () => {
    const text = styleBlock("rewardPillText");
    expect(text).toContain("flexShrink: 1");
    expect(text).toContain("minWidth: 0");
  });
});

describe("#1750 — the referral code stays inside the screen", () => {
  it("lets the code chip shrink", () => {
    const chip = styleBlock("copyField");
    expect(chip).toContain("flexShrink: 1");
    expect(chip).toContain("minWidth: 0");
    expect(chip).toContain('maxWidth: "100%"');
  });

  it("lets the copy row's flex child shrink too", () => {
    // Without minWidth:0 a flex child keeps its intrinsic width and the end of
    // the invite link lands under the right edge.
    // The row is the field itself now; its VALUE is the flex child that has to shrink, or a
    // long invite link pushes the copy icon off the edge at 320pt.
    expect(styleBlock("copyFieldValue")).toContain("minWidth: 0");

  });
});
