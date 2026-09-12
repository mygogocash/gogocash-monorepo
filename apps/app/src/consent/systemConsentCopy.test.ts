import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

import {
  SYSTEM_CONSENT_ATT_COPY,
  SYSTEM_CONSENT_COPY,
  SYSTEM_CONSENT_MEDIA_COPY,
  SYSTEM_CONSENT_PUSH_COPY,
  SYSTEM_CONSENT_SHARED_COPY,
  listSystemConsentCustomerStrings,
} from "./systemConsentCopy";

describe("system consent overlay copy", () => {
  it("exposes primer + denied recovery + shared chrome + ATT watch one-liner", () => {
    expect(SYSTEM_CONSENT_COPY).toEqual({
      shared: SYSTEM_CONSENT_SHARED_COPY,
      push: SYSTEM_CONSENT_PUSH_COPY,
      media: SYSTEM_CONSENT_MEDIA_COPY,
      att: SYSTEM_CONSENT_ATT_COPY,
    });
    expect(listSystemConsentCustomerStrings()).toEqual([
      "Open settings",
      "Not now",
      "Continue",
      "Turn on notifications?",
      "GoGoCash uses notifications to tell you when cashback and rewards update. You can change this anytime.",
      "Notifications are blocked",
      "Turn on notifications for GoGoCash in your device settings to get cashback and reward updates.",
      "Allow camera or photos?",
      "GoGoSpend needs camera or photo access only to read a payment slip amount.",
      "Camera or photo access is off",
      "Allow camera or photos for GoGoCash in your device settings to photograph or pick a payment slip.",
      "You may see a tracking prompt so this rewarded ad can measure results. Decline anytime — ads still play.",
    ]);
  });

  it("has Thai and Vietnamese for every customer-facing string", () => {
    const strings = listSystemConsentCustomerStrings();
    expect(
      strings.filter((value) => translateCopy(value, "th") === value),
    ).toEqual([]);
    expect(
      strings.filter((value) => translateCopy(value, "vi") === value),
    ).toEqual([]);
  });

  it("never uses cookie language (App Review 5.1.2(i))", () => {
    for (const value of listSystemConsentCustomerStrings()) {
      expect(value).not.toMatch(/cookie/i);
      expect(translateCopy(value, "th")).not.toMatch(/cookie|คุกกี้/i);
      expect(translateCopy(value, "vi")).not.toMatch(/cookie|cookie/i);
    }
  });

  it("keeps ATT copy Watch/AdMob-only and out of PDPA/cold-start framing", () => {
    const line = SYSTEM_CONSENT_ATT_COPY.watchOneLiner;
    expect(line).toMatch(/rewarded ad/i);
    expect(line).toMatch(/tracking prompt/i);
    expect(line).not.toMatch(/cookie|PDPA|first launch|cold start|analytics/i);
    expect(translateCopy(line, "th")).not.toBe(line);
    expect(translateCopy(line, "vi")).not.toBe(line);
  });

  it("avoids platform-specific Settings jargon users will not see in the OS sheet", () => {
    for (const value of listSystemConsentCustomerStrings()) {
      expect(value).not.toMatch(
        /iOS Settings|Android Settings|App Info|Notification Center|System Preferences/i,
      );
    }
  });
});
