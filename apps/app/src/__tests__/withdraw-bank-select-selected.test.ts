import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { maskAccountNumber } from "@mobile/withdraw/payoutMethodModel";

import { readCustomerMoneyActionSources } from "../test-support/customerMoneyActionSource";

/*
 * Companion to withdraw-bank-select-selected.render.test.tsx.
 *
 * The render suite proves the bar changes; these pin WHICH green and WHICH mask, because
 * both have a second copy elsewhere in the app that a future edit could drift from.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

const read = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

// CustomerMoneyActionScreen plus the select, sections and styles split out of it
// (src/screens/customerMoneyAction/).
const readScreen = () => readCustomerMoneyActionSources(mobileRoot);

/** Pull one `StyleSheet.create` entry's body, comments stripped. */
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
    .join(" ");
}

describe("Withdraw bank bar — which green", () => {
  it("is the brand green, and ONLY the frame", () => {
    // Founder call: "green frame". Not a fill, not green text — the border alone. A
    // backgroundColor here would also collide with the static Bank Transfer bar above it,
    // which uses a fill to mean something different (a value with no choice to make).
    expect(styleBody(readScreen(), "selectBarSelected")).toBe(
      "borderColor: colors.primary,",
    );
  });

  it("loses to the error border rather than fighting it", () => {
    // showError is only true while nothing is selected, so the two can never both apply —
    // but the order still has to be right if that guard is ever relaxed.
    expect(readScreen()).toMatch(
      /selected \? styles\.selectBarSelected : null,\s*showError \? styles\.selectBarError : null,/,
    );
  });
});

describe("Withdraw bank bar — which mask", () => {
  it("reuses the shared payout helper instead of a second slice(-4)", () => {
    const screen = readScreen();

    expect(screen).toContain("maskAccountNumber");
    // A local copy is exactly how this screen and the Withdraw Methods page would come to
    // show the same account with a different number of stars.
    expect(screen).not.toMatch(/\$\{[^}]*\.accountNo[^}]*slice\(-4\)/);
  });

  it("prefers the API's own mask, exactly like the Withdraw Methods page", () => {
    // Both screens read `maskedAccount ?? maskAccountNumber(accountNo)`. If only one did,
    // an API-supplied mask would render differently on the two screens for one account.
    const usage = /maskedAccount \?\? maskAccountNumber\(/;

    expect(readScreen()).toMatch(usage);
    expect(read("src/screens/CustomerWithdrawMethodScreen.tsx")).toMatch(usage);
  });

  it("the helper still produces four stars", () => {
    // The founder chose ****7890 over ***7890 so the two screens match. Pinned here so
    // retuning the helper for some other caller cannot silently restyle this bar.
    expect(maskAccountNumber("1234567890")).toBe("****7890");
  });

  it("short numbers are left alone rather than masked into nonsense", () => {
    expect(maskAccountNumber("7890")).toBe("7890");
  });
});

describe("Withdraw bank bar — what did NOT change", () => {
  it("the open list still shows each account in full", () => {
    // Out of the founder's scope, and it is the disambiguation surface: two accounts at
    // one bank are told apart there. Flagged to them separately as a privacy question.
    expect(readScreen()).toMatch(/sublabel: m\.accountNo,/);
  });

  it("the mask is display-only and never reaches the saved account number", () => {
    // #1134: a masked value written back fails digits-only validation. The prefill effect
    // must keep reading the raw accountNo.
    expect(readScreen()).toMatch(/setBankAccountNo\(editMethod\.accountNo\)/);
  });
});
