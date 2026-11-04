import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const privacyCenterFile = "src/screens/CustomerPrivacyCenterScreen.tsx";

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("customer privacy center dark mode surfaces", () => {
  it("consent preferences shell > given dark theme > then matches other account sub-pages", () => {
    const source = readMobileFile(privacyCenterFile);

    /*
     * The page surface moved into ProfileSubPageFrame on 2026-08-14, so its themed tokens
     * are asserted where they are drawn. "Matches other account sub-pages" became literal:
     * it is the SAME component now, not a copy that happens to use the same tokens.
     */
    const frame = readMobileFile("src/components/ProfileSubPageFrame.tsx");

    expect(source).toContain("ProfileSubPageFrame");
    expect(frame).toMatch(/sheet:[\s\S]*backgroundColor: colors\.card/);
    expect(frame).toMatch(/desktopSurface:[\s\S]*borderColor: colors\.border/);
    // The page wrapper is gone (2026-08-14) — the frame owns the surface, and its own
    // themed tokens are asserted above against ProfileSubPageFrame.
    expect(source).not.toContain("privacyTintShell");
    expect(source).not.toMatch(/privacyTintShell:[\s\S]*pickThemed\(colors, "#F3FCF9"/);
  });

  it("consent preferences cards > given dark theme > then use premium elevated panel surfaces", () => {
    const source = readMobileFile(privacyCenterFile);

    expect(source).not.toContain('backgroundColor: "rgba(243, 252, 249, 0.92)"');
    expect(source).not.toContain('backgroundColor: "rgba(243, 252, 249, 0.72)"');
    expect(source).toContain("premiumPanelCardStyle");
    expect(source).toMatch(/heroCard: premiumPanelCardStyle\(colors/);
    expect(source).toMatch(/optionalCard: premiumPanelCardStyle\(colors/);
    expect(source).toMatch(/requiredCard: premiumPanelCardStyle\(colors/);
  });

  it("consent preferences toggles > given dark theme > then use themed track and badge colors", () => {
    const source = readMobileFile(privacyCenterFile);

    expect(source).toMatch(/toggleTrack:[\s\S]*backgroundColor: colors\.border/);
    expect(source).not.toMatch(/toggleTrack:[\s\S]*backgroundColor: "#E4E4E4"/);
    expect(source).toMatch(/requiredBadge:[\s\S]*backgroundColor: pickThemed\(/);
    // The disabled face is gone: the hero button always has somewhere to go (accept all,
    // or turn all off once everything is on). Its second face is themed instead.
    expect(source).not.toContain("acceptButtonDisabled");
    expect(source).toMatch(/acceptButtonQuiet:[\s\S]*borderColor: colors\.border/);
  });

  it("toggle thumbs > given dark theme > then stay white against the track (privacy)", () => {
    // Regression (user report 2026-07-10): the thumb used colors.field in dark
    // mode — a recessed dark surface — so the knob was invisible on the dark
    // off-track and read black on the mint on-track. A switch knob must
    // contrast with its TRACK, not recede into the card: it stays white in
    // both themes (matching the RN <Switch thumbColor={colors.white}> on the
    // account settings screen). The GoGoTrack permission panel that shared
    // this rule is gone; the GoGoTrack page uses the guide's SettingsSwitch,
    // whose knob is white by day and night.
    for (const file of [privacyCenterFile]) {
      const source = readMobileFile(file);
      expect(source).toMatch(/toggleThumb:[\s\S]*?backgroundColor: colors\.white/);
      expect(source).not.toMatch(
        /toggleThumb:[\s\S]*?backgroundColor: pickThemed\(colors, colors\.white, colors\.field\)/,
      );
    }
  });

  it("consent preferences top bar > given dark theme > then uses themed divider border", () => {
    const source = readMobileFile(privacyCenterFile);

    // The bar is the frame's. It sits on the page background with NO divider — a themed
    // rule there read as a detached strip hovering above the sheet.
    const frame = readMobileFile("src/components/ProfileSubPageFrame.tsx");

    expect(frame).toMatch(/topBar:[\s\S]*backgroundColor: "transparent"/);
    expect(source).not.toContain("topBar:");
    expect(source).not.toContain('borderBottomColor: "rgba(16, 53, 34, 0.12)"');
  });
});
