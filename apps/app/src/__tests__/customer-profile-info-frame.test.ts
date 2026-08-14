import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// What is specific to the Personal Information page. The frame it sits in — sheet
// radius, edge-to-edge shell, back-bar spacing, bottom clearance — is shared by all
// four Profile sub-pages and is covered by `profile-subpage-frame` instead; asserting
// it here too would just be a second copy that has to be edited in step.
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("Personal Information page", () => {
  it("page header > given the menu row that opens this page > then the header reuses that label", () => {
    const screenFile = readMobileFile("src/screens/CustomerProfileDetailScreen.tsx");
    const designFile = readMobileFile("src/design/webDesignParity.ts");

    // Tapping a row called "Personal Information" and landing on a page headed "Profile"
    // reads as the wrong page having opened. The header is derived from the SAME
    // constant the menu renders, so renaming the row renames the header with it.
    expect(designFile).toMatch(/label:\s*"Personal Information",\s*href:\s*"\/profile\/info"/);
    expect(screenFile).toContain("profileHubSubNavItems");
    expect(screenFile).toMatch(
      /const PROFILE_INFO_TITLE\s*=\s*[\s\S]*?profileHubSubNavItems\.find/,
    );
    expect(screenFile).toMatch(/title=\{tc\(PROFILE_INFO_TITLE\)\}/);
  });

  it("keyboard > given the only sub-page with text inputs > then it opts into keyboard awareness", () => {
    const screenFile = readMobileFile("src/screens/CustomerProfileDetailScreen.tsx");

    // Without this the on-screen keyboard covers the field being typed into. The three
    // sibling sub-pages that have no inputs deliberately do not pay for it.
    expect(screenFile).toMatch(/<ProfileSubPageFrame[\s\S]*?keyboardAware/);
  });

  it("inner rhythm > given the shared frame owns the spacing > then the page sets none of its own", () => {
    const screenFile = readMobileFile("src/screens/CustomerProfileDetailScreen.tsx");

    // This page's 24/16 became the rhythm for every page on the layout (founder call
    // 2026-08-14), so it now lives in the frame and the page passes nothing at all — it
    // no longer even names a content style. `subpage-content-rhythm` holds the numbers.
    expect(screenFile).not.toContain("profileInfoContent");
    expect(screenFile).not.toContain("contentStyle=");
  });
});
