import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function read(rel: string): string {
  return readFileSync(resolve(root, rel), "utf8");
}

const SUCCESS_BANK =
  "Cashback withdrawal of {amount} THB to {bank} submitted successfully!";
const SUCCESS_MINIPAY =
  "Cashback withdrawal of {amount} {currency} to MiniPay submitted successfully!";

describe("withdraw i18n + a11y Phase 5 (#1148)", () => {
  const money = read("src/screens/CustomerMoneyActionScreen.tsx");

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
