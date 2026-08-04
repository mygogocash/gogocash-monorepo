import { describe, expect, it } from "vitest";

import {
  AGE_ATTESTATION_ROW_TEST_ID,
  LEGAL_CONSENT_ROW_TEST_ID,
  resolveBlockingConsentTestId,
} from "@mobile/auth/consentFocus";

// #1477 — a blocked social tap scrolls the row the user actually has to fix into
// view. Picking that row is pure decision logic, so it is unit-tested here; the
// DOM/scroll side is covered through the screen in customer-auth-social.render.
describe("resolveBlockingConsentTestId", () => {
  it("targets the privacy row when nothing has been accepted", () => {
    expect(
      resolveBlockingConsentTestId({ ageAttested: false, privacyAccepted: false }),
    ).toBe(LEGAL_CONSENT_ROW_TEST_ID);
  });

  it("targets the age row once privacy is accepted but age is not", () => {
    expect(
      resolveBlockingConsentTestId({ ageAttested: false, privacyAccepted: true }),
    ).toBe(AGE_ATTESTATION_ROW_TEST_ID);
  });

  it("targets the privacy row when only age is accepted", () => {
    expect(
      resolveBlockingConsentTestId({ ageAttested: true, privacyAccepted: false }),
    ).toBe(LEGAL_CONSENT_ROW_TEST_ID);
  });

  // Nothing is blocking, so there is nothing to scroll to. Callers guard on this
  // rather than scrolling the user somewhere for no reason.
  it("returns null when both consents are accepted", () => {
    expect(
      resolveBlockingConsentTestId({ ageAttested: true, privacyAccepted: true }),
    ).toBeNull();
  });
});
