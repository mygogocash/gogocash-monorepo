import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { readCustomerMoneyActionSources } from "../test-support/customerMoneyActionSource";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const SUCCESS_BANK =
  "Cashback withdrawal of {amount} THB to {bank} submitted successfully!";
const SUCCESS_MINIPAY =
  "Cashback withdrawal of {amount} {currency} to MiniPay submitted successfully!";

describe("withdraw i18n + a11y Phase 5 (#1148)", () => {
  // The screen plus its split-out sections and copy (screens/customerMoneyAction/).
  const money = readCustomerMoneyActionSources(root);

  it("CustomerMoneyActionScreen > withdraw success > uses tc templates (no English interpolation)", () => {
    expect(money).not.toMatch(
      /setSuccessMsg\(\s*`Cashback withdrawal of \$\{/,
    );
    expect(money).toContain(SUCCESS_BANK);
    expect(money).toContain(SUCCESS_MINIPAY);
    expect(money).toMatch(/tc\(\s*\n?\s*"Cashback withdrawal of \{amount\} THB/);
    expect(money).toMatch(/tc\(\s*\n?\s*"Cashback withdrawal of \{amount\} \{currency\}/);
  });

  it("CustomerMoneyActionScreen > amount + help > announce via tc-wrapped accessibilityLabel", () => {
    expect(money).toContain("accessibilityLabel={tc(withdrawCopy.amountLabel)}");
    expect(money).toContain("accessibilityLabel={tc(withdrawCopy.helpAria)}");
  });

  it("overlay catalogs > withdraw success templates > localize in th", () => {
    expect(translateCopy(SUCCESS_BANK, "th")).not.toBe(SUCCESS_BANK);
    expect(translateCopy(SUCCESS_MINIPAY, "th")).not.toBe(SUCCESS_MINIPAY);
    expect(translateCopy(SUCCESS_BANK, "th")).toContain("{amount}");
    expect(translateCopy(SUCCESS_BANK, "th")).toContain("{bank}");
    expect(translateCopy(SUCCESS_MINIPAY, "th")).toContain("{currency}");
  });
});

/*
 * Founder call 2026-08-13: the withdraw form's heading is shortened to "Withdraw your
 * Cashback".
 *
 * The long version was in the SHARED web catalog and had a reviewed Thai translation.
 * Retyping the English there would have been silent for the whole QA pass: tc() resolves
 * Thai by looking the ENGLISH string up, so an unknown string simply renders in English —
 * no key error, no failing test, just a Thai member reading English. The replacement gets
 * its own mobile-overlay entry instead, which also keeps `sync:i18n` from stamping it out.
 */
describe("withdraw heading — shortened without dropping Thai", () => {
  it("the screen uses the shortened wording", () => {
    expect(readCustomerMoneyActionSources(root)).toContain(
      'cardHeading: "Withdraw your Cashback",',
    );
  });

  it("the shortened wording still renders Thai, not an English fallback", () => {
    expect(translateCopy("Withdraw your Cashback", "th")).toBe(
      "ถอนเงินคืนที่ได้รับ",
    );
  });

  it("it lives in the mobile overlay, not the synced web catalog", async () => {
    // The web app keeps the long heading until the founder says otherwise; the overlay is
    // where mobile-only copy survives the next `sync:i18n`.
    const overlayEn = (await import("@mobile/messages/mobile-overlay.en.json"))
      .default as Record<string, string>;

    expect(Object.values(overlayEn)).toContain("Withdraw your Cashback");
  });
});
