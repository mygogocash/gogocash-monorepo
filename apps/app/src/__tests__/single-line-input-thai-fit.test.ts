import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Founder report 2026-10-24 (iPhone, Thai): the Wallet coupon field's
 * placeholder "กรอกรหัสคูปอง" sat on the bottom edge of its box, its lower
 * vowels cut off by the border.
 *
 * Since the new design reached phones (2026-10-23) Thai renders in the
 * system font, whose Thai glyphs need more height than the line iOS measures
 * for a field with no line height of its own. With 8pt of vertical padding
 * the text started near the middle of the 44 row and ran out of the bottom.
 *
 * GuideSearch (the Wallet search on the same phone, which renders Thai
 * correctly) is the working shape: no vertical padding, its own line height,
 * the row owning the height. Source-read, the repo idiom for layout rules:
 * the defect is iOS-only and react-native-web would not show it.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const read = (relativePath: string) => fs.readFileSync(path.resolve(testDir, "..", relativePath), "utf8");

/** The body of `name: { … }` in a StyleSheet factory (one level of braces). */
function styleBlock(source: string, name: string): string {
  const match = source.match(new RegExp(`\\n\\s+${name}: \\{([^}]*)\\}`));
  if (!match) throw new Error(`style "${name}" not found`);
  return match[1];
}

describe("single-line text fields fit Thai on iPhone", () => {
  it("coupon field > given the Wallet coupon box > then it has no vertical padding and its own line height, like GuideSearch", () => {
    const input = styleBlock(read("screens/CustomerWalletCouponsScreen.tsx"), "input");
    expect(input).toMatch(/paddingVertical: 0\b/);
    expect(input).toMatch(/lineHeight: \d+/);
  });

  it("reference > given GuideSearch > then it is still the shape this test copies", () => {
    const guide = read("design/guide/GuideBlocks.tsx");
    expect(guide).toMatch(/lineHeight: 20, minWidth: 0, outlineStyle: "none", paddingVertical: 0/);
  });
});
