import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Founder call 2026-08-14, option A of three shown in preview, with both copy fields in the
 * same white: the Refer & Earn card aligns to the systems the app already locks.
 *
 * WHAT WAS OFF, measured rather than eyeballed:
 *   · the title was 32/700 — the largest on any page, against the locked section header 22/600
 *   · four type sizes lived in one card (32 / 21 / 21 / 17), none of them the body scale
 *   · the invite link sat in a SOLID GREEN FILL that reads as a primary button but only
 *     copies, at 56 tall — missing the app's default box (44 / r16 / 1.5 / pad 16)
 *   · the card rolled its own shadow instead of the shared panel card
 *
 * The DESIGN changes; the behaviour does not. Both copy controls keep their labels, their
 * hit targets and the transient "Copied!" confirmation.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const SCREEN = "src/screens/CustomerReferralScreen.tsx";
const source = fs.readFileSync(path.join(mobileRoot, SCREEN), "utf8");
const code = source
  .replace(/\/\/.*$/gm, "")
  .replace(/\/\*[\s\S]*?\*\//g, "");

/** Pull one style's body out of the screen's stylesheet. */
function styleBody(name: string): string {
  const match = source.match(new RegExp(`\\n(\\s*)${name}: (?:\\{|premiumPanelCardStyle|sectionHeaderStyle)[\\s\\S]*?\\n\\1\\}\\)?,`));
  expect(match, `${name} is not declared`).not.toBeNull();
  return match![0];
}

describe("the Refer & Earn card, aligned", () => {
  it("uses the shared panel card rather than its own shadow", () => {
    expect(styleBody("earnCard")).toContain("premiumPanelCardStyle(colors");
  });

  it("takes the locked section heading, not a 32pt outlier", () => {
    expect(styleBody("earnTitle")).toContain("sectionHeaderStyle(colors)");
    // The old scale, gone: nothing in this card sets its own oversized type any more.
    expect(source).not.toMatch(/earnTitle:[\s\S]{0,200}fontSize: 32/);
    expect(source).not.toMatch(/earnSubtitle:[\s\S]{0,200}fontSize: 21/);
    expect(source).not.toMatch(/shareTitle:[\s\S]{0,200}fontSize: 21/);
  });

  it("gives BOTH copy controls the app's default box shape", () => {
    const field = styleBody("copyField");

    expect(field).toContain("minHeight: 44");
    expect(field).toContain("borderRadius: 16");
    expect(field).toContain("borderWidth: 1.5");
    expect(field).toContain("paddingHorizontal: 16");
  });

  it("renders them in the SAME white — no tinted second field", () => {
    // Founder call: "the same white color". A second fill would put two different weights on
    // two controls that do the same thing.
    expect(styleBody("copyField")).toContain("backgroundColor: colors.card");
    expect(code).not.toContain("codeChip");
    expect(code).not.toContain("styles.copyButton");
  });

  it("drops the green fill that made a copy control look like a primary button", () => {
    expect(source).not.toMatch(/copyButton:[\s\S]{0,160}backgroundColor: colors\.primaryDark/);
    expect(source).not.toMatch(/minHeight: 56/);
  });

  it("drops the watermark, which was not in the approved design", () => {
    expect(code).not.toContain("referralGiftImage");
    expect(code).not.toContain("styles.giftArt");
  });
});

describe("the card's two body lines", () => {
  /*
   * Founder call 2026-08-14: "For each friend that you invite" goes REGULAR weight, and
   * "Share referral link on social media" becomes the same as it.
   *
   * They are one style rather than two identical ones — a copied pair is how the card ended
   * up with four type sizes in the first place.
   */
  it("share the one style, at regular weight", () => {
    const body = styleBody("earnBodyText");

    expect(body).toContain('fontWeight: "400"');
    expect(body).toContain("fontSize: typography.body");
    expect(body).toContain("color: colors.accentSoft");
  });

  it("are both wired to it, so neither can drift", () => {
    expect(code).not.toContain("styles.earnSubtitle");
    expect(code).not.toContain("styles.socialTitle");
    expect((code.match(/styles\.earnBodyText/g) ?? []).length).toBe(2);
  });
});

describe("the page's sections match every other page", () => {
  /*
   * Founder call 2026-08-14. The headings are covered by `section-header-lock`; what is
   * pinned here is the gap between a section's heading and its content, which ran 22 / 16 / 14
   * on this one page. The rest of the app settles on `spacing.md`.
   */
  it.each(["invitationSection", "faqSection", "stepsSection"])(
    "%s opens at spacing.md, like its siblings",
    (name) => {
      expect(styleBody(name)).toContain("gap: spacing.md");
    },
  );

  it("declares no page-level rhythm — that is still the frame's", () => {
    expect(code).not.toContain("contentStyle=");
  });
});

describe("the card still does everything it did", () => {
  it("keeps both copy actions, named for assistive tech", () => {
    expect(code).toContain('tc("Copy referral link")');
    expect(code).toContain('tc("Copy referral code")');
  });

  it("keeps the transient copied confirmation on the pressed box", () => {
    expect(code).toContain("copiedTarget");
    expect(code).toContain('tc("Copied!")');
    expect(code).toContain("handleCopyCode");
    expect(code).toContain("handleCopyLink");
  });

  it("keeps the tap targets the icons needed", () => {
    expect(code).toContain("hitSlop={8}");
  });

  it("shows the rewards where the flagged pill used to be", () => {
    /*
     * The ฿20 pill was deleted with the reward itself on 2026-09-09, and its
     * shape survived as a tag on each reward card.
     *
     * On 2026-09-10 the cards became rows led by their number and the tag became
     * a plain caption: the pill was 8pt of padding and a second green on a card
     * that had to shrink so the share link could reach the first screen. What
     * this guard actually protects is that the rewards are still rendered here
     * and still come from live data rather than a flag.
     */
    expect(source).toContain("styles.rewardRows");
    expect(source).toContain("styles.rewardRowValue");
    expect(source).not.toMatch(/rewardEnabled \?/);
  });

  it("keeps the social share row a list", () => {
    expect(code).toContain('accessibilityRole="list"');
    expect(code).toContain("socialLinks.map");
  });
});
