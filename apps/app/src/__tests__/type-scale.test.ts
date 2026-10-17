import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { typography } from "@mobile/theme/tokens";
import {
  ALLOWED_FONT_SIZES,
  remapFontSize,
  remapLineHeight,
} from "@mobile/theme/typeScale";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const srcRoot = path.join(mobileRoot, "src");

function collectSourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "test-support") {
        return [];
      }
      return collectSourceFiles(entryPath);
    }
    if (!/\.(ts|tsx)$/.test(entry.name)) {
      return [];
    }
    return [entryPath];
  });
}

describe("customer type scale (#2747)", () => {
  it("remapFontSize > given the measured 33-size soup > then each band lands on an Apple text style", () => {
    const cases: Array<[number, number]> = [
      [9, 13],
      [9.5, 13],
      [10, 13],
      [11, 13],
      [11.5, 13],
      [11.7, 13],
      [12, 13],
      [12.5, 13],
      [13, 15],
      [13.5, 15],
      [14, 15],
      [14.5, 15],
      [15, 17],
      [16, 17],
      [17, 20],
      [17.5, 20],
      [18, 20],
      [19, 20],
      [20, 22],
      [21, 22],
      [22, 22],
      [24, 28],
      [25, 28],
      [26, 28],
      [26.4, 28],
      [28, 28],
      [29, 28],
      [30, 28],
      [32, 34],
      [34, 34],
      [40, 40],
      [42, 42],
      [44, 44],
      [56, 56],
      [72, 72],
      [180, 180],
    ];
    for (const [from, to] of cases) {
      expect(remapFontSize(from), `${from} → ${to}`).toBe(to);
    }
  });

  it("remapLineHeight > given a line box shorter than the new size > then it uses the Apple line for that rung", () => {
    expect(remapLineHeight(9, 11, 13)).toBe(18);
    expect(remapLineHeight(15, 23, 17)).toBe(23);
    expect(remapLineHeight(16, undefined, 17)).toBeUndefined();
  });

  it("tokens > given the shared scale > then named rungs match the Apple remap, not the old 15pt body", () => {
    expect(typography.caption).toBe(13);
    expect(typography.captionLineHeight).toBe(18);
    expect(typography.label).toBe(15);
    expect(typography.body).toBe(17);
    expect(typography.action).toBe(17);
    expect(typography.title).toBe(22);
    expect(typography.sectionTitle).toBe(28);
    expect(typography.headline).toBe(28);
    expect(typography.pageTitle).toBe(34);
    expect(typography.pageTitleLineHeight).toBe(41);
    expect(typography.display.size).toBeGreaterThan(typography.pageTitle);
  });

  it("source > given a fontSize literal > then it is on the working scale (or an allowlisted hero numeral)", () => {
    // Design mix pieces (off on every release lane): the guide's even sizes, off
    // this scale on purpose. Listed one by one so any other off-scale size still
    // fails. Grows as each design PR lands.
    // Local design mix pieces (dev builds only, owner 2026-10-07): the Thai
    // bank apps' even sizes, off this scale on purpose. Listed one by one so
    // any other off-scale size still fails.
    const DESIGN_MIX_ONLY_BLOCKS = new Set([
      // Local design mix pieces (owner 2026-10-07): the Thai bank apps' even
      // sizes for the dock words.
      "src/components/CustomerMobileBottomNav.tsx → bottomNavLabelPhoneDock",
      "src/components/CustomerMobileBottomNav.tsx → bottomNavLabelDockBank",
      "src/components/CustomerMobileBottomNav.tsx → bottomNavProfileInitialsTextPhoneDock",
      "src/screens/guide/newMember/NewMemberGuide.tsx → input",
      "src/components/v2/ServiceTile.tsx → labelBank",
      "src/screens/home/HomeBankHeaderTop.tsx → subcopy",
      "src/screens/home/HomeFavoriteShopsRow.tsx → chipLabel",
      "src/screens/home/HomeFavoriteShopsRow.tsx → emptyTitle",
      "src/screens/home/HomeFavoriteShopsRow.tsx → emptyBody",
      "src/screens/guide/signin/SignInEmailFields.tsx → input",
      "src/screens/guide/method/MethodFields.tsx → input",
      "src/screens/guide/shops/ShopsGuide.tsx → searchInput",
    ]);
    const STYLE_BLOCK = /\n([ \t]*)(\w+): \{([\s\S]*?)\n\1\},(?=\n)/g;
    const offenders: string[] = [];
    let scanned = 0;

    const files = [
      ...collectSourceFiles(srcRoot),
      ...collectSourceFiles(path.join(mobileRoot, "app")),
    ];

    for (const file of files) {
      const source = fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      const withoutLineComments = source.replace(/^\s*\/\/.*$/gm, "");
      STYLE_BLOCK.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = STYLE_BLOCK.exec(withoutLineComments))) {
        const name = match[2];
        const body = match[3];
        const declared = /fontSize:\s*([^,\n]+)/.exec(body);
        if (!declared) continue;
        scanned += 1;
        const expression = declared[1].trim();
        if (!/^[\d.]+$/.test(expression)) continue;
        const size = Number(expression);
        if (ALLOWED_FONT_SIZES.has(size)) continue;
        const rel = path.relative(mobileRoot, file);
        if (DESIGN_MIX_ONLY_BLOCKS.has(`${rel} → ${name}`)) continue;
        offenders.push(`${rel} → ${name} (${size})`);
      }
    }

    expect(scanned).toBeGreaterThan(300);
    expect(offenders).toEqual([]);
  });
});
