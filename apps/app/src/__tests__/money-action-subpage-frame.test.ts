import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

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
const source = fs.readFileSync(
  path.join(mobileRoot, "src/screens/CustomerMoneyActionScreen.tsx"),
  "utf8",
);

describe("Add/Edit Withdrawal Method — locked sub-page layout", () => {
  it("phone > given the add/edit form > then it renders inside the shared frame", () => {
    expect(source).toContain(
      'from "@mobile/components/ProfileSubPageFrame"',
    );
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
    expect(source).toMatch(/isDesktop \? \(\s*<Text style=\{styles\.infoTitle\}>/);
  });

  it("desktop > given the unchanged desktop sub-page > then its branch survives", () => {
    // remaining-customer-route-parity.test.ts:209 pins this exact literal. Slice 1 is
    // phone-only; if this disappears, the desktop layout was changed by accident.
    expect(source).toContain('mode === "methodCreate" && isDesktop');
  });

  it("other modes > given withdraw and my-cashback > then this slice leaves them alone", () => {
    // Withdraw keeps its own AccountPageShell early-return; MyCashback keeps the phone
    // frame. Converting those is a separate, deliberate step on a money path.
    expect(source).toContain("<AccountPageShell");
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
    expect(source).toMatch(/disabled=\{isEditingMethod\}/);
    // Shown, not hidden — the member still needs to see WHICH type they are editing.
    expect(source).toContain("tabPillLocked");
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
    expect(source).toMatch(/onPress=\{goBackToOrigin\}[\s\S]{0,200}tc\("Cancel"\)/);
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
