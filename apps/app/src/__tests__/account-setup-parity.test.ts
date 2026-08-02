import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  canonicalThaiMobile,
  isCitizenIdValid,
  isOtpValid,
  isThaiMobileValid,
  maskTail,
} from "@mobile/features/accountSetup";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("Account setup parity", () => {
  it("account setup flow > given the Next PromptPay onboarding contract > then Expo owns the same branches and copy", () => {
    const designFile = readMobileFile("src/design/webDesignParity.ts");
    const screenFile = readMobileFile("src/screens/CustomerAccountSetupScreen.tsx");

    expect(designFile).toContain("webAccountSetupFlow");
    expect(designFile).toContain("Setup PromptPay as Withdrawal Method");
    expect(designFile).toContain("Use This Phone Number : {tail}");
    expect(designFile).toContain("Change to other Phone Numbers");
    expect(designFile).toContain("Use Citizen ID");
    expect(designFile).toContain("or setup withdrawal method with");
    expect(designFile).toContain("Bank Account");
    expect(designFile).toContain("Crypto Wallet");
    expect(designFile).toContain("Enter the phone number to use");
    expect(designFile).toContain("Enter the verification code");
    expect(designFile).toContain("Enter your Citizen ID");
    expect(designFile).toContain("Enter your name to confirm the transfer");

    expect(screenFile).toContain("webAccountSetupFlow");
    expect(screenFile).toContain("AccountSetupStep");
    expect(screenFile).toContain('"registered_phone"');
    expect(screenFile).toContain('"other_phone"');
    expect(screenFile).toContain('"citizen_id"');
    expect(screenFile).toContain('"op_input"');
    expect(screenFile).toContain('"op_otp"');
    expect(screenFile).toContain('"op_name"');
    expect(screenFile).toContain('"ci_input"');
    expect(screenFile).toContain('"ci_name"');
    expect(screenFile).toContain("isThaiMobileValid");
    expect(screenFile).toContain("isCitizenIdValid");
    expect(screenFile).toContain("isOtpValid");
    expect(screenFile).toContain("canonicalThaiMobile");
    expect(screenFile).toContain('accessibilityRole="radio"');
    expect(screenFile).toContain('router.push("/method/create")');
    expect(screenFile).toContain('router.replace("/")');
    expect(screenFile).not.toContain("Complete profile");
    expect(screenFile).not.toContain("Username");
    expect(screenFile).not.toContain("Add the basic details");
  });

  /**
   * #1228 fixed a desktop card that cropped its own form: a fixed height plus
   * `overflow: "hidden"` with no way to reach the overflow, because the page
   * ScrollView scrolls the page and not the card interior.
   *
   * This screen carries the same style pair deliberately — the card is pinned to
   * the hero's height so the two sit flush — and stays safe ONLY because
   * `CardBody` renders a real ScrollView on wide desktop. Measured on production
   * 2026-07-30 at 1440px: the card is 690px, its content 743px, and the inner
   * scroller moves 0 → 56.5. The 53px overflow is reachable.
   *
   * That makes the pairing load-bearing rather than incidental: delete the
   * scroller, or flip `scroll` to false, and this screen silently becomes #1228.
   * Pin both halves together.
   */
  it("account setup card > given a fixed desktop height > then the card body scrolls internally", () => {
    const screenFile = readMobileFile("src/screens/CustomerAccountSetupScreen.tsx");

    const cardDesktop = screenFile.match(/ {2}cardDesktop: \{[\s\S]*?\n {2}\}/)?.[0] ?? "";
    expect(cardDesktop).toContain("height: webAccountSetupFlow.desktop.cardHeight");

    // The fixed height is only tolerable with an internal scroll container.
    expect(screenFile).toContain("<ScrollView");
    expect(screenFile).toMatch(/function CardBody\(\{ scroll[\s\S]*?if \(scroll\) \{[\s\S]*?<ScrollView/);
    expect(screenFile).toContain("<CardBody scroll={isWideDesktop}>");
    expect(screenFile).toMatch(/ {2}cardScroll: \{[\s\S]*?flex: 1/);
  });

  it("account setup validators > given PromptPay input variants > then Expo matches the Next validation rules", () => {
    expect(maskTail("0891234567")).toBe("***4567");
    expect(maskTail("123")).toBe("");
    expect(isThaiMobileValid("0812345678")).toBe(true);
    expect(isThaiMobileValid("812345678")).toBe(true);
    expect(isThaiMobileValid("12345")).toBe(false);
    expect(canonicalThaiMobile("812-345-678")).toBe("0812345678");
    expect(canonicalThaiMobile("081-234-5678")).toBe("0812345678");
    expect(isCitizenIdValid("1234567890123")).toBe(true);
    expect(isCitizenIdValid("123456789012")).toBe(false);
    expect(isOtpValid("123456")).toBe(true);
    expect(isOtpValid("654321")).toBe(false);
  });
});
