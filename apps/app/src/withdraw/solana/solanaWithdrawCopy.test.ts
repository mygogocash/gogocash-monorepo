import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

import {
  SOLANA_WITHDRAW_COPY_STRINGS,
  solanaWithdrawCopy,
} from "./solanaWithdrawCopy";

/*
 * gogocash-i18n: tc() is keyed by the English text, so a line with no overlay
 * entry silently renders English to Thai and Vietnamese members. Every line of
 * the Solana withdraw surface must resolve in both, and keep its placeholders.
 * Thai needs a native-speaker review before launch (#2997).
 */

const placeholders = (text: string) =>
  [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1]).sort();

describe("Solana withdraw copy translations", () => {
  it.each(["th", "vi"] as const)("every line resolves in %s", (locale) => {
    const untranslated = SOLANA_WITHDRAW_COPY_STRINGS.filter(
      (english) => translateCopy(english, locale) === english,
    );
    expect(untranslated).toEqual([]);
  });

  it.each(["th", "vi"] as const)("every %s line keeps its placeholders", (locale) => {
    for (const english of SOLANA_WITHDRAW_COPY_STRINGS) {
      expect(placeholders(translateCopy(english, locale)), english).toEqual(
        placeholders(english),
      );
    }
  });

  it("fills values after the lookup", () => {
    expect(
      translateCopy(solanaWithdrawCopy.paidBody, "en", { amount: "2.673002" }),
    ).toBe("2.673002 USDC is in your wallet.");
    expect(
      translateCopy(solanaWithdrawCopy.historyDestination, "th", {
        address: "HupS…g9D4",
      }),
    ).toContain("HupS…g9D4");
  });

  it("the withdraw method label resolves in Thai and Vietnamese", () => {
    expect(translateCopy("Solana wallet (USDC)", "th")).not.toBe(
      "Solana wallet (USDC)",
    );
    expect(translateCopy("Solana wallet (USDC)", "vi")).not.toBe(
      "Solana wallet (USDC)",
    );
  });
});
