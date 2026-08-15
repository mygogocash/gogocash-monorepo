import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const favoriteBrandsFile = "src/screens/CustomerFavoriteBrandsScreen.tsx";

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("customer favorite brands dark mode surfaces", () => {
  it("favorite brands shell > given dark theme > then matches other account sub-pages", () => {
    const source = readMobileFile(favoriteBrandsFile);

    /*
     * The surface and the top bar moved into ProfileSubPageFrame on 2026-08-14, so the
     * themed tokens they carried are asserted where they now live — this page draws
     * neither any more. "Matches other account sub-pages" became literal: it is the
     * SAME component, not a copy that happens to use the same tokens.
     */
    const frame = readMobileFile("src/components/ProfileSubPageFrame.tsx");

    expect(source).toContain("ProfileSubPageFrame");
    expect(frame).toMatch(/sheet:[\s\S]*backgroundColor: colors\.card/);
    expect(frame).toMatch(/desktopSurface:[\s\S]*borderColor: colors\.border/);
    // The frame's bar sits on the page background with NO divider — a themed rule there
    // read as a detached strip hovering above the sheet.
    expect(frame).toMatch(/topBar:[\s\S]*backgroundColor: "transparent"/);
    // The hardcoded light-mode rule this suite was written to catch stays gone.
    expect(source).not.toContain('borderBottomColor: "rgba(16, 53, 34, 0.12)"');
    expect(frame).not.toContain('borderBottomColor: "rgba(16, 53, 34, 0.12)"');
  });

  it("section headers > given dark theme > then use readable ink tokens", () => {
    const source = readMobileFile(favoriteBrandsFile);

    expect(source).toMatch(/pageTitle: \{\n    color: colors\.ink/);
    // Section headings delegate to the shared themed header style — the old
    // greedy regex was actually satisfied by the (now-removed) bespoke
    // empty-state title further down the file, not by sectionTitle itself.
    expect(source).toMatch(/sectionTitle: sectionHeaderStyle\(colors\)/);
    expect(source).not.toMatch(/pageTitle:[\s\S]*color: "#3A4B61"/);
    expect(source).not.toMatch(/sectionTitle:[\s\S]*color: "#3A4B61"/);
    // #1864: the empty-state title/body are drawn by the shared CustomerRouteState
    // (colors.ink / colors.muted), so the screen can no longer hardcode them.
    expect(source).toContain("<CustomerRouteState");
    expect(source).not.toContain("favoritesEmptyTitle:");
  });

  it("hero and nested controls > given dark theme > then use themed surfaces and muted body copy", () => {
    const source = readMobileFile(favoriteBrandsFile);

    // Hero extracted 2026-07-11 — its themed surfaces live in the component.
    const heroSource = readMobileFile("src/components/FavoriteBrandsHero.tsx");
    expect(heroSource).toMatch(/heroCard: \{[\s\S]*?backgroundColor: pickThemed\(/);
    expect(heroSource).toMatch(/heroCard: \{[\s\S]*?borderColor: pickThemed\(/);
    expect(heroSource).toMatch(/heroDescription: \{[\s\S]*?color: colors\.muted/);
    expect(heroSource).not.toMatch(/heroDescription:[\s\S]*color: "#3A4B61"/);
    // The search box became the shared `ListFilterBar` on 2026-08-14 — one locked design
    // for this page and the claim list — so its themed fill is asserted where it is drawn.
    // `colors.card` rather than `colors.field`: that is the locked pill, and it is now the
    // same surface on both pages instead of two tokens that happened to match in light.
    const filterBar = readMobileFile("src/components/ListFilterBar.tsx");
    expect(filterBar).toMatch(/searchPill:[\s\S]*backgroundColor: colors\.card/);
    expect(filterBar).toMatch(/searchInput:[\s\S]*color: colors\.ink/);
    // #1864: the empty card surface is the shared CustomerRouteState card
    // (colors.card); only the founder-approved heart badge stays local, on its
    // themed soft-primary chip.
    expect(source).toMatch(/favoritesEmptyHeart:[\s\S]*backgroundColor: colors\.primarySoft/);
  });
});
