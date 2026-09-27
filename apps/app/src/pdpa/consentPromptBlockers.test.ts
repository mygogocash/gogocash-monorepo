import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  isConsentPromptBlocked,
  isConsentPromptBlockedByOthers,
  resetConsentPromptBlockersForTests,
  setConsentPromptBlocker,
  subscribeConsentPromptBlockers,
} from "@mobile/pdpa/consentPromptBlockers";

const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative: string) =>
  fs.readFileSync(path.join(srcRoot, relative), "utf8");

/*
 * Owner default 2026-09-27: the native consent alert waits while the app-open
 * popup or the Terms re-acceptance notice is on screen. Neither component knows
 * about the other, so each one reports "I am showing" here and the alert reads
 * the union.
 */
describe("consent prompt blockers", () => {
  afterEach(() => {
    resetConsentPromptBlockersForTests();
  });

  it("is clear until something reports that it is showing", () => {
    expect(isConsentPromptBlocked()).toBe(false);
    const popup = {};
    setConsentPromptBlocker(popup, true);
    expect(isConsentPromptBlocked()).toBe(true);
    setConsentPromptBlocker(popup, false);
    expect(isConsentPromptBlocked()).toBe(false);
  });

  it("stays blocked until EVERY overlay has cleared", () => {
    const popup = {};
    const terms = {};
    setConsentPromptBlocker(popup, true);
    setConsentPromptBlocker(terms, true);
    setConsentPromptBlocker(popup, false);
    expect(isConsentPromptBlocked()).toBe(true);
    setConsentPromptBlocker(terms, false);
    expect(isConsentPromptBlocked()).toBe(false);
  });

  it("two mounts of the same overlay do not clear each other", () => {
    // A desktop <-> mobile branch swap can briefly mount the popup twice.
    const first = {};
    const second = {};
    setConsentPromptBlocker(first, true);
    setConsentPromptBlocker(second, false);
    expect(isConsentPromptBlocked()).toBe(true);
  });

  it("blocked by others ignores the caller's own hold", () => {
    // The app-open popup holds the alert while it waits for the Terms notice;
    // it must not wait on its own hold.
    const popup = {};
    const terms = {};
    setConsentPromptBlocker(popup, true);
    expect(isConsentPromptBlockedByOthers(popup)).toBe(false);
    setConsentPromptBlocker(terms, true);
    expect(isConsentPromptBlockedByOthers(popup)).toBe(true);
    expect(isConsentPromptBlockedByOthers(terms)).toBe(true);
    setConsentPromptBlocker(terms, false);
    expect(isConsentPromptBlockedByOthers(popup)).toBe(false);
    expect(isConsentPromptBlocked()).toBe(true);
  });

  it("notifies only on a real change", () => {
    let calls = 0;
    const unsubscribe = subscribeConsentPromptBlockers(() => {
      calls += 1;
    });
    const popup = {};
    setConsentPromptBlocker(popup, true);
    setConsentPromptBlocker(popup, true);
    setConsentPromptBlocker(popup, false);
    setConsentPromptBlocker(popup, false);
    unsubscribe();
    setConsentPromptBlocker(popup, true);
    expect(calls).toBe(2);
  });

  it("the app-open popup and the Terms notice both report while they are on screen", () => {
    expect(read("components/AppOpenPopupModal.tsx")).toMatch(
      /useConsentPromptBlocker\(/,
    );
    expect(read("legal/LegalReacceptanceGate.tsx")).toMatch(
      /useConsentPromptBlocker\(/,
    );
  });
});
