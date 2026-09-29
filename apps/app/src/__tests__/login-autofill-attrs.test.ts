import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readCustomerAuthSources } from "../test-support/customerAuthSource";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

/**
 * checklist.design mobile Login — "Credential autofill": system-level
 * autofill needs BOTH platform attributes. `autoComplete` reaches Android;
 * iOS only offers saved credentials and password generation through
 * `textContentType`. The OTP field already carried both; the email and
 * password fields shipped Android-only, so iOS members typed credentials by
 * hand. Audited 2026-08-15.
 */
describe("login credential autofill (checklist.design mobile Login)", () => {
  const source = readCustomerAuthSources(mobileRoot);

  it("email field carries the iOS content type alongside autoComplete", () => {
    expect(source).toContain('autoComplete="email"');
    expect(source).toContain('textContentType="emailAddress"');
  });

  it("password field distinguishes new vs current for iOS password generation", () => {
    // Whitespace-normalised on purpose. The subject is the new-vs-current
    // pairing, not how Prettier wrapped it: the previous literal match broke
    // when the password field gained an indent level and Prettier split the
    // ternary across four lines, which said nothing about autofill.
    const collapsed = source.replace(/\s+/g, " ");
    expect(collapsed).toMatch(
      /autoComplete=\{ ?emailMode === "signup" \? "new-password" : "current-password" ?\}/,
    );
    expect(collapsed).toMatch(
      /textContentType=\{ ?emailMode === "signup" \? "newPassword" : "password" ?\}/,
    );
  });

  it("phone field offers the device number on iOS", () => {
    expect(source).toContain('autoComplete="tel"');
    expect(source).toContain('textContentType="telephoneNumber"');
  });
});

describe("link-email code box autofill (#2217)", () => {
  const source = fs.readFileSync(
    path.join(mobileRoot, "src/screens/CustomerProfileLinkEmailScreen.tsx"),
    "utf8",
  );

  it("the verification-code field offers the SMS/email one-time-code bar", () => {
    expect(source).toContain('autoComplete="one-time-code"');
    expect(source).toContain('textContentType="oneTimeCode"');
  });
});
