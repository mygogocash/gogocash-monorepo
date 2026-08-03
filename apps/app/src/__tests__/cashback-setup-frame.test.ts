import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const screensDir = path.resolve(testDir, "../screens");

function readScreen(fileName: string) {
  return fs.readFileSync(path.join(screensDir, fileName), "utf8");
}

const cashbackSetupScreens = [
  "CustomerMyCashbackSetupScreen.tsx",
  "CustomerLinkCashbackScreen.tsx",
  "CustomerMyCashbackSignInScreen.tsx",
] as const;

describe("MyCashBack setup frame consistency (#1338)", () => {
  it.each(cashbackSetupScreens)(
    "%s uses Profile's shared AccountPageShell instead of standalone page chrome",
    (fileName) => {
      const source = readScreen(fileName);

      expect(source).toContain('from "@mobile/components/AccountPageShell"');
      expect(source).toMatch(/<AccountPageShell[\s\S]*?showProfileRail/);
      expect(source).not.toContain("CustomerDesktopHeader");
      expect(source).not.toContain("CustomerDesktopFooterSlot");
      expect(source).not.toContain("styles.phoneFrame");
    },
  );

  it("keeps the sign-in form keyboard-aware inside the shared frame", () => {
    const source = readScreen("CustomerMyCashbackSignInScreen.tsx");

    expect(source).toContain('from "@mobile/components/KeyboardAwareScreen"');
    expect(source).toContain("<KeyboardAwareScreen");
  });

  it("allows the MyCashBack setup heading to shrink inside compact phone frames", () => {
    const source = fs.readFileSync(
      path.resolve(testDir, "../components/ProfileMyCashbackLinkSection.tsx"),
      "utf8",
    );
    const questionStyle =
      source.match(/myCashbackQuestion:\s*\{[^}]*\}/)?.[0] ?? "";

    expect(questionStyle).toContain("minWidth: 0");
    expect(questionStyle).not.toMatch(/minWidth:\s*[1-9]/);
  });
});
