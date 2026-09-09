import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

/**
 * The two payout labels are the only wallet brand values we author, so they are
 * the only ones that must translate. A merchant's own name never goes through
 * `tc()` — see `formatWalletTxBrand`.
 *
 * The source guard is this repo's usual way of proving a screen actually wired
 * a helper (see customer-wallet.render.test.tsx): the unit test above proves the
 * helper translates, and this proves the screen calls it rather than printing
 * `row.brand` raw.
 */

const PAYOUT_LABELS = ["Referral bonus", "GoGoQuest prize"] as const;

const walletScreenSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../screens/CustomerWalletScreen.tsx",
  ),
  "utf8",
);

describe("wallet payout labels > translations", () => {
  for (const locale of ["th", "vi"] as const) {
    it(`resolves every payout label in ${locale}`, () => {
      const untranslated = PAYOUT_LABELS.filter(
        (label) => translateCopy(label, locale) === label,
      );
      expect(untranslated).toEqual([]);
    });
  }
});

describe("wallet payout labels > the screen renders them through tc()", () => {
  it("formats the brand column with formatWalletTxBrand", () => {
    expect(walletScreenSource).toContain("formatWalletTxBrand");
  });

  it("reaches the raw brand value nowhere else in the screen", () => {
    // `{row.brand}` straight into a <Text> is what put the database sentinel
    // on screen in the first place. The search blob matters just as much: it
    // must match the text the customer can see, not the sentinel underneath.
    expect(walletScreenSource).not.toContain("row.brand");
  });
});
