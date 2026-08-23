import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Founder call 2026-08-13: "Language & Country" sat loose on the Account Settings page
 * while the section beside it — Personal Information's social-link block — carried the
 * card. Two sections a scroll apart, one framed and one not, read as different kinds of
 * content rather than the same kind twice.
 *
 * The reference is ProfileInfoPanel's `linkSectionCard`, the exact card pointed at.
 * Source-read suite: the repo idiom for layout parity (see profile-subpage-frame).
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function read(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

/** Pull one `StyleSheet.create` entry's body so the two files can be compared. */
function styleBody(source: string, name: string): string {
  const match = source.match(new RegExp(`\\n\\s*${name}: \\{([\\s\\S]*?)\\n\\s*\\},`));
  if (!match) {
    throw new Error(`style "${name}" not found`);
  }
  return match[1]
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("//") && !line.startsWith("*") && !line.startsWith("/*"))
    .sort()
    .join(" ");
}

/** Sections the founder has framed so far, and the style each one's wrapper uses. */
const FRAMED_SECTIONS = [
  {
    name: "Language & Country",
    file: "src/components/LanguageRegionSection.tsx",
    style: "section",
  },
  {
    name: "Appearance",
    file: "src/components/AppearanceSection.tsx",
    style: "section",
  },
  {
    name: "Navigation bar",
    file: "src/components/NavigationBarSection.tsx",
    style: "section",
  },
  {
    name: "Receive Notifications about Updates",
    file: "src/screens/CustomerAccountSettingsScreen.tsx",
    style: "sectionCard",
  },
] as const;

describe("Account Settings — framed sections match the reference card", () => {
  it.each(FRAMED_SECTIONS)(
    "$name > carries the reference card, declaration for declaration",
    ({ file, style }) => {
      const reference = styleBody(
        read("src/components/ProfileInfoPanel.tsx"),
        "linkSectionCard",
      );

      // Byte-for-byte the same declarations, so the cards cannot drift apart by
      // someone tuning one of them.
      expect(styleBody(read(file), style)).toBe(reference);
    },
  );

  it("notifications > given the shared section style > then only this one was framed", () => {
    // `styles.section` in the settings screen is shared with Change Password,
    // Subscription and Community. Adding the card THERE would frame all four at once —
    // wider than was asked for. `sectionCard` is the opt-in, so the untouched sections
    // stay untouched until the founder asks for them.
    const settings = read("src/screens/CustomerAccountSettingsScreen.tsx");

    expect(styleBody(settings, "section")).toBe("gap: spacing.md,");
    expect(settings.match(/<View style=\{styles\.sectionCard\}>/g)).toHaveLength(1);
  });

  it("given the settings page's unused `surface` style > then it is still not the card", () => {
    // CustomerAccountSettingsScreen carries a dormant `surface` with a boxShadow. It is
    // the desktop treatment; adopting it here would put a drop shadow on a phone card
    // that the reference does not have.
    const settings = read("src/screens/CustomerAccountSettingsScreen.tsx");

    expect(styleBody(settings, "surface")).toContain("boxShadow");
    expect(styleBody(read("src/components/LanguageRegionSection.tsx"), "section")).not.toContain(
      "boxShadow",
    );
  });
});
