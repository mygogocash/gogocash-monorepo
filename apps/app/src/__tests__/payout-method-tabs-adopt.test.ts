import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readCustomerMoneyActionSources } from "../test-support/customerMoneyActionSource";

/*
 * #2758: the Bank / PromptPay / Crypto switcher on Add/Edit payout method was a
 * hand-rolled copy of the tab strip that predated the 2026-08-13 founder call — no
 * border, a 24px corner and the card colour as its rail — so the one screen where a
 * member types bank details read as a different control from every other strip.
 *
 * ADOPTED, NOT COPIED: `CustomerSectionTabs` is the locked strip, pinned against Quest by
 * `section-tabs-quest-parity`. Adding a border to the local copy would have left two
 * definitions of one shape; the next retune would move only one of them.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const source = fs.readFileSync(
  path.join(mobileRoot, "src/screens/CustomerMoneyActionScreen.tsx"),
  "utf8",
);
// Line comments first — a `/*` inside one opens a fake block comment and swallows the code.
const stripComments = (text: string) =>
  text.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
const code = stripComments(source);
// Bans cover the modules split out of the screen too, so a hand-rolled strip
// cannot come back through an extracted section.
const allCode = stripComments(readCustomerMoneyActionSources(mobileRoot));

describe("Add/Edit payout method tabs", () => {
  it("render the shared section tabs, not a hand-rolled strip", () => {
    expect(code).toContain('from "@mobile/components/CustomerSectionTabs"');
    expect(code).toContain("<CustomerSectionTabs");
    expect(allCode).not.toContain('accessibilityRole="tablist"');
  });

  it("leave no trace of the old local strip styles", () => {
    // A dead style is what a later reader resurrects the copy from by accident.
    for (const dead of [
      "styles.tabStrip",
      "styles.tabPill",
      "styles.tabPillActive",
      "styles.tabPillLocked",
      "styles.tabText",
      "styles.tabTextActive",
      "tabStrip:",
      "tabPill:",
      "tabPillActive:",
      "tabPillLocked:",
      "tabText:",
      "tabTextActive:",
    ]) {
      expect(allCode, `${dead} should be gone`).not.toContain(dead);
    }
  });

  it("keep the tab set driven by the market, not a fixed list", () => {
    // #1906: every tab must come from resolvePayoutMethodTabs — a fixed list would show a
    // THB bank tab to a stablecoin-only market no operator can settle.
    expect(code).toContain("payoutMethodTabs");
    expect(code).toMatch(/showBankPayoutTab/);
    expect(code).toMatch(/showPromptPayPayoutTab/);
    expect(code).toMatch(/showCryptoPayoutTab/);
  });

  it("stay locked while editing an existing method", () => {
    // The payout type is fixed at creation; the other types are shown but inert.
    expect(code).toMatch(/disabled: isEditingMethod/);
  });

  it("keep the labels translated", () => {
    expect(code).toMatch(/label: tc\("Bank"\)/);
    expect(code).toMatch(/label: tc\("Crypto"\)/);
  });
});
