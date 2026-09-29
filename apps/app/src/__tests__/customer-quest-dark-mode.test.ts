import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readCustomerQuestSources } from "../test-support/customerQuestSource";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("customer quest dark mode surfaces", () => {
  it("quest leaderboard accents > given dark theme > then use themed primary tokens", () => {
    const source = readCustomerQuestSources(mobileRoot);

    expect(source).toMatch(/historyDaysLeftText:[\s\S]*color: colors\.primaryDark/);
    expect(source).not.toMatch(/historyDaysLeftText:[\s\S]*color: "#007D5E"/);
    /*
     * `rankViewText` was the leaderboard's other themed accent. The founder's 2026-08-14
     * resize removed the "View" button it belonged to — the row itself is the control on
     * Quest History now, and GoGoQuest's rows are display-only.
     *
     * The rank BADGE inherited that job: it is the accent on every row, and it is the one
     * that has to survive dark mode, so the guarantee moves rather than disappears.
     */
    expect(source).not.toContain("rankViewText");
    expect(source).toMatch(/rankBadgeTextPodium:[\s\S]*color: colors\.primaryDark/);
    expect(source).toMatch(/rankBadgePodium:[\s\S]*backgroundColor: colors\.primarySoft/);
    expect(source).not.toMatch(/rankBadgeTextPodium:[\s\S]*color: "#00AA80"/);
  });

  it("quest explore shops > given remote logos > then the shared tile owns the card-background + contain behavior", () => {
    // 2026-07-11 tile convergence: quest renders the shared BrandCard, whose
    // BrandLogoTile switches card background vs tint and renders expo-image
    // with contentFit=contain — pinned at the tile, once, for every surface.
    const source = readCustomerQuestSources(mobileRoot);
    expect(source).toContain("<ExploreOtherShopsSection");
    const section = readMobileFile("src/screens/ExploreOtherShopsSection.tsx");
    expect(section).toContain("<BrandCard");

    const tile = readMobileFile("src/components/BrandLogoTile.tsx");
    expect(tile).toContain("showImage ? styles.tileCardBackground.backgroundColor : tint");
    expect(tile).toContain('contentFit="contain"');
  });
});
