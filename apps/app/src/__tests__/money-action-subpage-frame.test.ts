import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { readCustomerMoneyActionSources } from "../test-support/customerMoneyActionSource";

/*
 * Add/Edit Withdrawal Method adopts the locked sub-page layout (ProfileSubPageFrame).
 *
 * Before this it was the only account page a member could reach that had NO back
 * control at the top and NO bottom nav on a phone: the screen returned a standalone
 * `styles.phoneFrame`, so tapping Add or Edit dropped the member out of the app's
 * chrome entirely, and the only way back was a button below the fold.
 *
 * Source-read suite — the repo idiom for layout parity (see profile-subpage-frame).
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
// The screen plus the sections and styles split out of it (screens/customerMoneyAction/).
const source = readCustomerMoneyActionSources(mobileRoot);

describe("Add/Edit Withdrawal Method — locked sub-page layout", () => {
  it("phone > given the add/edit form > then it renders inside the shared frame", () => {
    expect(source).toContain('from "@mobile/components/ProfileSubPageFrame"');
    expect(source).toContain("<ProfileSubPageFrame");
    // The form has text inputs, so the keyboard must not cover the focused field.
    expect(source).toMatch(/<ProfileSubPageFrame[\s\S]{0,400}keyboardAware/);
  });

  it("back row > given the member came from the methods list > then back returns there, not to Profile", () => {
    // The frame's default destination is /profile, which is a dead end here: this page is
    // reached from the methods list or the wallet. `onBackPress` is why the frame grew an
    // optional handler rather than this screen forking the layout.
    expect(source).toMatch(/<ProfileSubPageFrame[\s\S]{0,400}onBackPress=/);
  });

  it("title > given the back row now carries the page name > then the phone body does not repeat it", () => {
    // Desktop keeps its in-body heading (that layout is unchanged and pinned by
    // remaining-customer-route-parity), so the heading must be desktop-only, not deleted.
    expect(source).toMatch(
      /isDesktop \? \(\s*<Text style=\{styles\.infoTitle\}>/,
    );
  });

  it("desktop > given the unchanged desktop sub-page > then its branch survives", () => {
    // remaining-customer-route-parity.test.ts:209 pins this exact literal. Slice 1 is
    // phone-only; if this disappears, the desktop layout was changed by accident.
    expect(source).toContain('mode === "methodCreate" && isDesktop');
  });

  it("my-cashback > given this slice > then it is still on the standalone phone frame", () => {
    // Converting it is a separate, deliberate step on a money path.
    expect(source).toContain("styles.phoneFrame");
  });
});

/*
 * Founder review 2026-08-13 on the Edit page: it was indistinguishable from Add.
 * Three corrections, all on the methodCreate mode only.
 */
describe("Add/Edit Withdrawal Method — edit is not add", () => {
  it("tabs > given an existing method > then the Bank/PromptPay choice is locked", () => {
    // The type is fixed at creation: a bank method cannot become a PromptPay one, and
    // an editable strip invited a change the save path never supported.
    // Since #2758 the lock rides on the shared section tabs' per-item `disabled`.
    expect(source).toMatch(/disabled: isEditingMethod/);
    // Shown, not hidden — the member still needs to see WHICH type they are editing.
    expect(source).toContain("<CustomerSectionTabs");
  });

  it("bottom > given the frame's back row > then the duplicate back button is gone", () => {
    // The row at the top of the page already returns the member to the list.
    expect(source).not.toContain('tc("Back to methods")');
    // Withdraw keeps its own: those modes have no back row yet, so removing it there
    // would strand the member.
    expect(source).toContain('tc("Back to wallet")');
  });

  it("commit > given the locked layout > then Cancel and Save replace the wide button", () => {
    expect(source).not.toContain('tc("Update Payout Method")');
    expect(source).not.toContain('tc("Save Payout Method")');
    expect(source).toContain("payoutActionsRow");
    // Cancel is PayoutMethodActions (screens/customerMoneyAction/); the screen hands
    // it goBackToOrigin.
    expect(source).toContain("onCancel={goBackToOrigin}");
    expect(source).toMatch(/onPress=\{onCancel\}[\s\S]{0,200}tc\("Cancel"\)/);
    expect(source).toMatch(/tc\("Save"\)/);
  });

  it("commit > given nothing has been changed > then Save is disabled, not just dimmed", () => {
    // Dimmed-but-pressable would still fire a pointless write and can surface an error
    // for a member who changed nothing.
    expect(source).toContain("hasPayoutChanges");
    expect(source).toMatch(/disabled=\{[^}]*!hasPayoutChanges[^}]*\}/);
    expect(source).toContain("payoutSaveBtnDisabled");
  });
});
/*
 * Withdraw takes the locked layout too (founder call 2026-08-13), on the same terms as
 * Add/Edit: phone only, desktop untouched.
 *
 * It arrived with no back row at all — the title was a 28pt heading inside the content
 * and `showProfileRail` wrapped the page in the shell's bordered mobile surface, so it
 * read as a card floating on the page rather than the sheet every other sub-page uses.
 */
describe("Withdraw — locked sub-page layout on phone", () => {
  it("phone > renders inside the shared frame, keeping the Wallet tab lit", () => {
    expect(source).toMatch(
      /<ProfileSubPageFrame[\s\S]{0,300}activeRouteId="wallet"/,
    );
  });

  it("back row > returns the member to where they came from", () => {
    // Reached from the wallet hero's Withdraw button, so the frame's default /profile
    // would be somewhere they had never been.
    expect(source).toMatch(
      /<ProfileSubPageFrame[\s\S]{0,300}onBackPress=\{goBackToOrigin\}/,
    );
  });

  it("form > keeps its inputs and Withdraw action above the software keyboard", () => {
    // The blocked branch has no inputs and stays on the plain frame. This pins the
    // form-specific opt-in so amount/coupon focus cannot hide the summary or only CTA.
    expect(source).toMatch(
      /return \(\s*<ProfileSubPageFrame\s+activeRouteId="wallet"\s+keyboardAware/,
    );
  });

  it("title > the phone body no longer repeats what the back row says", () => {
    // Desktop has no back row — the persistent rail navigates — so the in-body heading
    // is kept there rather than deleted.
    expect(source).toMatch(/isDesktop \? <WithdrawScreenTitle \/> : null/);
    expect(source).toMatch(
      /export function WithdrawScreenTitle\(\)[\s\S]{0,300}<Text style=\{styles\.withdrawScreenTitle\}>/,
    );
  });

  it("both branches > the blocked state gets the frame too", () => {
    // Otherwise a member who cannot withdraw yet lands on a page with no way back —
    // the exact state where they most need one.
    expect(
      source.match(/<ProfileSubPageFrame/g)?.length,
    ).toBeGreaterThanOrEqual(3);
  });

  it("bottom > Back to Wallet is gone, leaving Withdraw alone", () => {
    // I argued to keep it as the secondary half of a Cancel|Confirm pair; the founder
    // decided otherwise on 2026-08-13. The back row at the top of the frame is now the
    // only exit, which is the same shape Add/Edit ended up with.
    expect(source).not.toContain("withdrawCopy.backToWallet");
    expect(source).toMatch(
      /<View style=\{styles\.withdrawActions\}>[\s\S]{0,600}withdrawCopy\.withdrawCta/,
    );
  });

  it("bottom > the removal takes its copy and styles with it", () => {
    // A dead style is what a later reader resurrects the button from by accident.
    for (const orphan of [
      "backToWallet:",
      "withdrawSecondary:",
      "withdrawSecondaryText:",
    ]) {
      expect(source).not.toContain(orphan);
    }
  });

  it("desktop > keeps the shell path and its rail", () => {
    // The frame does not pass showProfileRail, so routing desktop through it would drop
    // the persistent submenu this page was deliberately given.
    expect(source).toContain("showProfileRail");
    expect(source).toContain("<AccountPageShell");
  });
});

describe("Withdraw form card — no inset of its own", () => {
  /** Pull one `StyleSheet.create` entry's body, comments stripped. */
  const styleBody = (name: string): string => {
    const match = source.match(
      new RegExp(`\\n\\s*${name}: \\{([\\s\\S]*?)\\n\\s*\\},`),
    );
    if (!match) {
      throw new Error(`style "${name}" not found`);
    }
    return match[1]
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("//") && !line.startsWith("*"))
      .join(" ");
  };

  it("padding > all four sides are zero", () => {
    // Founder call 2026-08-13. The card sits inside the frame's sheet, which already
    // supplies the 16pt page inset; its own 24pt made the form a narrow column with a
    // double margin on a 375pt phone.
    expect(styleBody("withdrawCard")).toContain("padding: 0,");
    expect(styleBody("withdrawCard")).not.toContain("padding: spacing.lg,");
  });

  it("gap > the rhythm BETWEEN rows survives", () => {
    // "Four sides" is the inset, not the spacing between children. Zeroing the gap too
    // would collapse the heading, the amount panel and the coupon card onto each other.
    expect(styleBody("withdrawCard")).toContain("gap: spacing.lg,");
  });
});
