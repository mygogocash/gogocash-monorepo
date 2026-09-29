import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readCustomerQuestSources } from "../test-support/customerQuestSource";
import { readSourceWithSplitModules } from "../test-support/splitScreenSources";

/*
 * Founder call 2026-08-13: the wallet's transaction tabs take the Quest tab strip's
 * design — a bordered track holding pill segments, rather than three top-rounded panels
 * sitting on a rule.
 *
 * Pinned property by property against the Quest screen itself, because "matches" by eye
 * is exactly how corner radii drift (see the recurring miss in the design notes). If
 * Quest's strip is retuned, this fails until the wallet is retuned with it.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

const read = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

/** Pull one `StyleSheet.create` entry's body, comments stripped, for comparison. */
function styleBody(source: string, name: string): string {
  const match = source.match(new RegExp(`\\n\\s*${name}: \\{([\\s\\S]*?)\\n\\s*\\},`));
  if (!match) {
    throw new Error(`style "${name}" not found`);
  }
  return match[1]
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) =>
        line &&
        !line.startsWith("//") &&
        !line.startsWith("*") &&
        !line.startsWith("/*"),
    )
    .sort()
    .join(" ");
}

const TABS = "src/components/CustomerSectionTabs.tsx";

describe("CustomerSectionTabs adopts the Quest tab strip", () => {
  it("track > carries Quest's filled, bordered, rounded rail", () => {
    const tabs = read(TABS);

    // Quest builds its radius from the track padding so the inner pill and the rail
    // stay concentric; a bare literal would be the drifting copy.
    expect(styleBody(tabs, "tabStrip")).toBe(
      [
        "backgroundColor: colors.fieldMuted,",
        "borderColor: colors.border,",
        "borderRadius: radii.sm + SECTION_TAB_TRACK_PADDING,",
        "borderWidth: 1,",
        "flexDirection: \"row\",",
        "gap: SECTION_TAB_TRACK_PADDING,",
        "padding: SECTION_TAB_TRACK_PADDING,",
      ]
        .sort()
        .join(" "),
    );
    expect(tabs).toMatch(/const SECTION_TAB_TRACK_PADDING = 4;/);
  });

  it("track > no longer sits on the old bottom rule", () => {
    // The rule and the top-only radii were the previous design; leaving either behind
    // is the "corner from a removed background" this repo keeps re-learning.
    const track = styleBody(read(TABS), "tabStrip");

    expect(track).not.toContain("borderBottomWidth");
    expect(track).not.toContain("borderTopLeftRadius");
  });

  it("segment > matches Quest's pill, declaration for declaration", () => {
    expect(styleBody(read(TABS), "tabButton")).toBe(
      styleBody(readCustomerQuestSources(mobileRoot), "tabButton"),
    );
  });

  it("selected > is marked by the border Quest relies on, not a fill alone", () => {
    // Quest's comment: the fill is 1.04:1 against the track in both themes, so the
    // border is what actually makes the selection perceptible.
    expect(styleBody(read(TABS), "tabButtonActive")).toBe(
      styleBody(readCustomerQuestSources(mobileRoot), "tabButtonActive"),
    );
  });

  it("labels > the selected tab keeps its full name; the others give up width", () => {
    const tabs = read(TABS);

    // Three long labels cannot all fit at 375pt. Quest's answer is that whatever the
    // full-label segments leave goes to the ones allowed to clip — without it the
    // selected tab truncates too, which is what the founder was looking at.
    expect(styleBody(tabs, "tabSegmentKeepsLabel")).toBe(
      styleBody(readCustomerQuestSources(mobileRoot), "tabSegmentKeepsLabel"),
    );
    expect(styleBody(tabs, "tabSegmentAbsorbs")).toBe(
      styleBody(readCustomerQuestSources(mobileRoot), "tabSegmentAbsorbs"),
    );
    expect(tabs).toContain("selected ? styles.tabSegmentKeepsLabel");
  });

  it("text > takes Quest's muted label and active tint", () => {
    expect(styleBody(read(TABS), "tabText")).toBe(styleBody(readCustomerQuestSources(mobileRoot), "tabText"));
  });

  it("text > the active tint is the same expression Quest resolves to", () => {
    // Quest reads its tint through a local `questActiveTabTint` helper. Rather than
    // export a screen's internals to a shared component — or leave two copies free to
    // drift — this pins BOTH sides: the tabs use the expression, and Quest's helper
    // still returns it. Retuning Quest's tint fails here until the tabs follow.
    const tint = "pickThemed(colors, colors.accent, colors.primaryDark)";

    expect(styleBody(read(TABS), "tabTextActive")).toBe(`color: ${tint},`);
    expect(readCustomerQuestSources(mobileRoot)).toMatch(
      new RegExp(
        `function questActiveTabTint\\(colors: ThemeColors\\): string \\{\\s*return ${tint.replace(
          /[.()]/g,
          "\\$&",
        )};`,
      ),
    );
  });
});

describe("every account tab strip goes through CustomerSectionTabs", () => {
  /*
   * #2758: the payout method switcher was a hand-rolled copy that predated the founder
   * call and was never migrated. Pinning the shared component against Quest only helps
   * the screens that actually render it, so the adopters are enumerated here: a screen
   * that drops back to its own strip fails this test instead of quietly drifting.
   */
  const ADOPTERS = [
    "src/screens/CustomerWalletScreen.tsx",
    "src/screens/CustomerReferralScreen.tsx",
    "src/screens/CustomerMoneyActionScreen.tsx",
  ] as const;

  for (const screen of ADOPTERS) {
    it(`${screen} renders the shared strip and owns no tablist of its own`, () => {
      const code = read(screen)
        .replace(/\/\/.*$/gm, "")
        .replace(/\/\*[\s\S]*?\*\//g, "");

      expect(code).toContain("<CustomerSectionTabs");
      // A split screen's extracted modules must not own a tablist either.
      const allCode = readSourceWithSplitModules(mobileRoot, screen)
        .replace(/\/\/.*$/gm, "")
        .replace(/\/\*[\s\S]*?\*\//g, "");
      expect(allCode).not.toContain('accessibilityRole="tablist"');
    });
  }
});
