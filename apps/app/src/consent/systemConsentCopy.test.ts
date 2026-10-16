import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

import {
  SYSTEM_CONSENT_ATT_COPY,
  SYSTEM_CONSENT_COPY,
  SYSTEM_CONSENT_GOTOTRACK_COPY,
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
      gototrack: SYSTEM_CONSENT_GOTOTRACK_COPY,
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
      "Turn on Usage Access",
      "GoGoTrack spots when you open a supported shop so cashback can follow your order. It only sees which shop app opened — never messages, passwords, or what you tap inside the shop.",
      "Tap Open Usage Access settings below",
      "Find GoGoCash in the list and choose it",
      "Turn on Allow usage access, then come back here — we check automatically",
      "Usage Access is still off",
      "Cashback detection stays off until Usage Access is on. Check the three steps above — the switch is inside GoGoCash's row in the Android list.",
    ]);
  });

  it("defines every GoGoTrack Usage Access primer string as non-empty text", () => {
    expect(Object.keys(SYSTEM_CONSENT_GOTOTRACK_COPY)).toEqual([
      "primerTitle",
      "primerBody",
      "step1",
      "step2",
      "step3",
      "deniedTitle",
      "deniedBody",
    ]);
    for (const value of Object.values(SYSTEM_CONSENT_GOTOTRACK_COPY)) {
      expect(typeof value).toBe("string");
      expect(value.trim().length).toBeGreaterThan(0);
    }
  });

  it("translates the Usage Access settings button that step 1 points at", () => {
    const button = "Open Usage Access settings";
    expect(SYSTEM_CONSENT_GOTOTRACK_COPY.step1).toContain(button);
    expect(translateCopy(button, "th")).not.toBe(button);
    expect(translateCopy(button, "vi")).not.toBe(button);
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
