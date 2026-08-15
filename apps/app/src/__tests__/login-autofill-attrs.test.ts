import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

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
  const source = fs.readFileSync(
    path.join(mobileRoot, "src/screens/CustomerAuthScreen.tsx"),
    "utf8",
  );

  it("email field carries the iOS content type alongside autoComplete", () => {
    expect(source).toContain('autoComplete="email"');
    expect(source).toContain('textContentType="emailAddress"');
  });

  it("password field distinguishes new vs current for iOS password generation", () => {
    expect(source).toContain(
      'autoComplete={emailMode === "signup" ? "new-password" : "current-password"}',
    );
    expect(source).toContain(
      'textContentType={emailMode === "signup" ? "newPassword" : "password"}',
    );
  });

  it("phone field offers the device number on iOS", () => {
    expect(source).toContain('autoComplete="tel"');
    expect(source).toContain('textContentType="telephoneNumber"');
  });
});
