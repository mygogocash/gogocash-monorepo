import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Founder call 2026-08-14: the Invitation tabs take the Quest tab strip's design — a
 * bordered track holding pill segments — instead of three top-rounded panels on a rule.
 *
 * ADOPTED, NOT COPIED: `CustomerSectionTabs` already IS that design. It was extracted for the
 * wallet on 2026-08-13 and is pinned property-by-property against Quest by
 * `section-tabs-quest-parity`. Restyling this page by hand would have made a third copy of
 * the same pill — which is precisely the drift that test exists to stop.
 *
 * Founder answers that shaped this: labels only, no icons (these labels are far longer than
 * Quest's and icons would eat the width they need); and Quest's clipping trick is kept, so
 * the selected tab always shows its full name while the others give up width.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

const SCREEN = "src/screens/CustomerReferralScreen.tsx";
const source = read(SCREEN);
// Line comments first — a `/*` inside one opens a fake block comment and swallows the code.
const code = source
  .replace(/\/\/.*$/gm, "")
  .replace(/\/\*[\s\S]*?\*\//g, "");

describe("the Invitation tabs", () => {
  it("render the shared section tabs, not a third hand-rolled strip", () => {
    expect(code).toContain("<CustomerSectionTabs");
    expect(code).not.toMatch(/function ReferralInvitationTabs\(/);
  });

  it("leave no trace of the old top-rounded panels on a rule", () => {
    // The rule and the top-only radii were the previous design. Leaving either behind is
    // the "corner from a removed background" this repo keeps re-learning.
    for (const dead of [
      "styles.tabs",
      "styles.tabButton",
      "styles.tabButtonActive",
      "styles.tabButtonInactive",
      "styles.tabText",
    ]) {
      expect(code, `${dead} should be gone`).not.toContain(dead);
    }
    expect(code).not.toContain('accessibilityRole="tablist"');
  });

  it("pass labels only — no icons, per the founder", () => {
    const call = code.slice(
      code.indexOf("<CustomerSectionTabs"),
      code.indexOf("/>", code.indexOf("<CustomerSectionTabs")),
    );

    expect(call).not.toContain("icon:");
  });

  it("keep the labels translated", () => {
    // `tc()` resolves Thai by looking the ENGLISH string up, so dropping it renders English
    // to Thai members with nothing failing.
    expect(code).toMatch(/label: tc\(/);
  });

  it("keep the table filtering off the same tab", () => {
    // The tabs exist to filter the invitation table; the strip is a control, not decoration.
    expect(code).toContain("REFERRAL_TAB_CATEGORIES[activeTab]");
    expect(code).toContain("<ReferralInvitationTable");
  });

  it("give each tab a stable id rather than leaning on array position", () => {
    // The shared control is keyed by id. Position-derived ids would silently repoint every
    // tab if the fixture order ever changed.
    expect(code).toContain("referralInvitationTabIds");
  });
});

describe("the design still comes from one place", () => {
  it("the shared control is what Quest is pinned against", () => {
    // Sanity: this page inherits Quest's strip THROUGH the shared component, so if Quest is
    // retuned, `section-tabs-quest-parity` fails and all three move together.
    const parity = read("src/__tests__/section-tabs-quest-parity.test.ts");

    expect(parity).toContain("src/components/CustomerSectionTabs.tsx");
    // Quest's strip is read through the screen's source helper (screen + customerQuest/).
    expect(parity).toContain("readCustomerQuestSources");
  });
});
