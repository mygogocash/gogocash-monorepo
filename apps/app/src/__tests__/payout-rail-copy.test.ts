import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { HOW_IT_WORKS_PAYOUT_COPY } from "@mobile/howItWorks/howItWorksModel";
import { ONBOARDING_CARD_COPY } from "@mobile/onboarding/onboardingCopy";

/**
 * The payout rails a member is told about must be ones the app can pay out to.
 * Withdraw offers PromptPay, a Thai bank account and (MiniPay only) a crypto
 * wallet (`resolvePayoutMethodTabs`). LINE Pay was never one of them, yet the
 * onboarding payouts card and the How GoGoCash works page both named it.
 */

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (relativePath: string) => fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

const COPY_SOURCES = [
  "src/onboarding/onboardingCopy.ts",
  "src/onboarding/onboardingCards.ts",
  "src/howItWorks/howItWorksModel.ts",
  "src/messages/mobile-overlay.en.json",
  "src/messages/mobile-overlay.th.json",
  "src/messages/mobile-overlay.vi.json",
];

const overlay = (locale: "en" | "th" | "vi") =>
  JSON.parse(read(`src/messages/mobile-overlay.${locale}.json`)) as Record<string, string>;

describe("payout rail copy names only rails withdraw offers", () => {
  it.each(COPY_SOURCES)("%s does not name LINE Pay", (file) => {
    expect(read(file)).not.toMatch(/line\s*pay|ไลน์เพย์/i);
  });

  it("the onboarding payouts card names PromptPay", () => {
    const payouts = ONBOARDING_CARD_COPY.find((card) => card.id === "payouts");
    expect(payouts?.body).toContain("PromptPay");
    expect(overlay("en").onboardingPayoutsBody).toBe(payouts?.body);
    expect(overlay("th").onboardingPayoutsBody).toContain("พร้อมเพย์");
    expect(overlay("vi").onboardingPayoutsBody).toContain("PromptPay");
  });

  it("the How GoGoCash works payout lines name PromptPay wherever fiat is offered", () => {
    expect(HOW_IT_WORKS_PAYOUT_COPY.all).toContain("PromptPay");
    expect(HOW_IT_WORKS_PAYOUT_COPY.noCrypto).toContain("PromptPay");
    expect(overlay("en").howItWorksPayoutAll).toBe(HOW_IT_WORKS_PAYOUT_COPY.all);
    expect(overlay("en").howItWorksPayoutNoCrypto).toBe(HOW_IT_WORKS_PAYOUT_COPY.noCrypto);
    for (const key of ["howItWorksPayoutAll", "howItWorksPayoutNoCrypto"]) {
      expect(overlay("th")[key], key).toContain("พร้อมเพย์");
      expect(overlay("vi")[key], key).toContain("PromptPay");
    }
  });

  it("the payout stack leads with a PromptPay pill and ships no LINE Pay mark", () => {
    const cards = read("src/onboarding/onboardingCards.ts");
    const stack = cards.slice(cards.indexOf("const PAYOUT_LOGOS"));
    expect(stack.indexOf('id: "promptpay"')).toBeGreaterThan(-1);
    expect(stack.indexOf('id: "promptpay"')).toBeLessThan(stack.indexOf('id: "base"'));
    expect(stack).toContain('wordmark: "PromptPay"');
    expect(fs.existsSync(path.join(mobileRoot, "assets/onboarding/payout-linepay.webp"))).toBe(false);
  });
});
