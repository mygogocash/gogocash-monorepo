import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const ageVerificationFile = "src/screens/CustomerAgeVerificationScreen.tsx";

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("customer age verification dark mode surfaces", () => {
  it("shell > given dark theme > then matches other account sub-pages", () => {
    const source = readMobileFile(ageVerificationFile);

    /*
     * The page surface moved into ProfileSubPageFrame on 2026-08-14, so its themed tokens
     * are asserted where they are now drawn. "Matches other account sub-pages" became
     * literal: it is the SAME component, not a copy that happens to use the same tokens.
     */
    const frame = readMobileFile("src/components/ProfileSubPageFrame.tsx");

    expect(source).toContain("ProfileSubPageFrame");
    expect(frame).toMatch(/sheet:[\s\S]*backgroundColor: colors\.card/);
    expect(frame).toMatch(/desktopSurface:[\s\S]*borderColor: colors\.border/);
    // The hardcoded light-mode fill this suite was written to catch stays gone.
    expect(source).not.toMatch(/pickThemed\(colors, "#F3FCF9"/);
  });

  it("birth date field > given dark theme > then uses recessed field surface on card", () => {
    const source = readMobileFile(ageVerificationFile);

    expect(source).toMatch(
      /input:[\s\S]*backgroundColor: pickThemed\(colors, colors\.fieldMuted, colors\.field\)/,
    );
    expect(source).not.toMatch(/input:[\s\S]*backgroundColor: colors\.card/);
    expect(source).toMatch(/input:[\s\S]*borderColor: colors\.controlLine/);
  });

  it("copy and actions > given dark theme > then use themed text and premium outline button", () => {
    const source = readMobileFile(ageVerificationFile);

    expect(source).toMatch(/title:[\s\S]*color: colors\.ink/);
    expect(source).toMatch(/body:[\s\S]*color: colors\.muted/);
    expect(source).toContain("premiumOutlineButtonStyle(colors)");
    /*
     * `iconFrame` was a flat mint square. Founder call 2026-08-14 replaced it with a shield
     * silhouette, so the themed guarantee moves to the emblem: its gradient and its tag
     * both have to come from the palette, not from a hardcoded light-mode green.
     */
    expect(source).toMatch(/securityTagText:[\s\S]*color: colors\.primaryDark/);
    expect(source).toMatch(/securityTag:[\s\S]*pickThemed\(colors,/);
    expect(source).toContain("stopColor={colors.primaryDark}");
    expect(source).toContain("pickThemed(colors, \"#7BE3C0\", colors.accent)");
  });
});
