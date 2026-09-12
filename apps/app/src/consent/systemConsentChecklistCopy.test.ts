import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

import {
  SYSTEM_CONSENT_CHECKLIST_COPY,
  listSystemConsentChecklistCustomerStrings,
} from "./systemConsentChecklistCopy";
import { SYSTEM_CONSENT_SHARED_COPY } from "./systemConsentCopy";

describe("system consent checklist overlay copy (#2652)", () => {
  it("reuses shared Open settings CTA language with push denied recovery", () => {
    expect(SYSTEM_CONSENT_CHECKLIST_COPY.openSettings).toBe(
      SYSTEM_CONSENT_SHARED_COPY.openSettings,
    );
    expect(SYSTEM_CONSENT_CHECKLIST_COPY.openSettings).toBe("Open settings");
  });

  it("has Thai and Vietnamese for every customer-facing string", () => {
    const strings = listSystemConsentChecklistCustomerStrings();
    expect(
      strings.filter((value) => translateCopy(value, "th") === value),
    ).toEqual([]);
    expect(
      strings.filter((value) => translateCopy(value, "vi") === value),
    ).toEqual([]);
  });

  it("never uses cookie language and keeps ATT framing optional", () => {
    for (const value of listSystemConsentChecklistCustomerStrings()) {
      expect(value).not.toMatch(/cookie/i);
      expect(translateCopy(value, "th")).not.toMatch(/cookie|คุกกี้/i);
    }
    expect(SYSTEM_CONSENT_CHECKLIST_COPY.trackingHint).toMatch(/rewarded ads/i);
    expect(SYSTEM_CONSENT_CHECKLIST_COPY.trackingHint).toMatch(
      /Not required for cashback/i,
    );
  });
});
