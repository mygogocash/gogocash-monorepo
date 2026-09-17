import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const referralFile = "src/screens/CustomerReferralScreen.tsx";

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("customer referral dark mode surfaces", () => {
  it("referral shell > given dark theme > then matches other account sub-pages", () => {
    const source = readMobileFile(referralFile);

    /*
     * The sheet and the back bar moved onto ProfileSubPageFrame (founder call 2026-08-14),
     * so their themed borders are asserted where they now live — `profile-subpage-frame`
     * covers the frame itself for all of its pages at once. What stays here is the rule this
     * test was written for: no hardcoded light-mode border may come back on THIS screen.
     */
    expect(source).toContain("<ProfileSubPageFrame");
    expect(source).not.toContain('borderBottomColor: "rgba(16, 53, 34, 0.12)"');
    expect(source).not.toMatch(/backgroundColor: "#FFFFFF"/);
  });

  it("invitation section > given dark theme > then uses readable ink tokens for titles and cells", () => {
    const source = readMobileFile(referralFile);

    expect(source).toMatch(/invitationTitle:[\s\S]*color: colors\.ink/);
    expect(source).not.toMatch(/invitationTitle:[\s\S]*color: "#3A4B61"/);
    /*
     * The four-column table became a mobile list on 2026-08-14, so the cell and header
     * tokens went with it. The rule this guards — themed ink, no hardcoded light values —
     * now applies to the row's two lines.
     *
     * Those three values moved into the shared data-list row on 2026-09-17, when
     * the missing-friend list needed the same shape. The rule did not move: it
     * is asserted where the values now live, and the screen is checked for
     * still taking them from there rather than growing its own again.
     */
    const rowSource = readMobileFile("src/theme/dataListRow.ts");

    expect(rowSource).toMatch(/dataListRowTitleStyle[\s\S]*color: colors\.ink/);
    expect(rowSource).toMatch(/dataListRowMetaStyle[\s\S]*color: colors\.muted/);
    expect(rowSource).toMatch(/dataListRowStyle[\s\S]*borderTopColor: colors\.border/);
    expect(source).toMatch(/inviteUser: dataListRowTitleStyle\(colors\)/);
    expect(source).toMatch(/inviteMeta: dataListRowMetaStyle\(colors\)/);
    expect(source).toMatch(/inviteRow: dataListRowStyle\(colors\)/);
  });

  it("referral code label > given dark theme > then it is readable on its own surface", () => {
    const source = readMobileFile(referralFile);

    /*
     * `codeLabel` became the shared `copyFieldLabel` when both copy controls took the app's
     * default box (founder call 2026-08-14). Same rule, one label style instead of two.
     *
     * It stopped being `colors.muted` on 2026-08-15, when the owner picked the two-tone card
     * and both labels moved onto the painted mint sweep. That sweep is identical in light and
     * dark — artwork, not a theme surface — so a theme-swapping grey has nothing to swap
     * against, and muted measures 2.16:1 there against a 4.5:1 bar. The RULE this test
     * protects is unchanged: the label must be readable in dark theme, and must not be a
     * light-only grey. `referral-earn-card-two-tone` measures the contrast itself.
     *
     * Scoped to the style's own body: an unbounded `[\s\S]*` reaches any later colour in the
     * file, so it would pass on a label that sets no colour at all.
     */
    const labelStyle = source.match(/\n(\s*)copyFieldLabel: \{[\s\S]*?\n\1\},/);
    expect(labelStyle, "copyFieldLabel is declared").not.toBeNull();
    expect(labelStyle![0]).toContain('color: "#0B4A38"');
    expect(source).not.toContain('"#6F7E91"');
  });

  it("social share row > given dark theme > then theme-aware X icon fill on dark card", () => {
    const source = readMobileFile(referralFile);

    expect(source).toContain("resolveReferralSocialIconColor");
    expect(source).toMatch(/resolveReferralSocialIconColor[\s\S]*pickThemed\(colors, link\.color, colors\.white\)/);
    expect(source).toMatch(/SocialIconButton[\s\S]*resolveReferralSocialIconColor/);
  });

  it("referral tabs and FAQ > given dark theme > then use themed borders and chevron ink", () => {
    const source = readMobileFile(referralFile);

    /*
     * The tab strip moved to the shared `CustomerSectionTabs` on 2026-08-14. Its selected
     * state is a per-theme BORDER rather than this page's old bottom rule — deliberately, as
     * the fill is only 1.04:1 against the track in both themes — and that pairing is asserted
     * against Quest in `section-tabs-quest-parity`. What stays here is the FAQ half, plus the
     * rule that no hardcoded light-mode colour returns to this screen.
     */
    expect(source).toContain("<CustomerSectionTabs");
    /*
     * The FAQ card moved into the shared `CustomerFaqAccordion` on 2026-08-14. Its border is
     * themed there — `pickThemed(colors, "#B7E7DB", colors.border)` — which keeps light
     * byte-identical to Missing Orders while giving dark a divider it can actually show.
     * That is the same guarantee this line was written for, asserted where it now lives.
     */
    const accordion = readMobileFile("src/components/CustomerFaqAccordion.tsx");
    expect(accordion).toContain('pickThemed(colors, "#B7E7DB", colors.border)');
    expect(source).not.toContain('borderColor: "#B7E7DB"');
    expect(accordion).toMatch(/ChevronDownIcon[\s\S]{0,80}color=\{colors\.ink\}/);
    expect(source).not.toMatch(/ChevronDownIcon[\s\S]*color="#3B3B3B"/);
  });
});
