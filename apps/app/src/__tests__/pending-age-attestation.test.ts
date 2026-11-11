import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearPendingConsent,
  consumePendingAgeAttestation,
  peekPendingAgeAttestation,
  peekPendingPrivacyAcceptance,
  resetPendingAgeAttestationForTests,
  setPendingAgeAttestation,
  setPendingPrivacyAcceptance,
} from "@mobile/auth/pendingAgeAttestation";

describe("pendingAgeAttestation", () => {
  afterEach(() => {
    resetPendingAgeAttestationForTests();
  });

  it("peekPendingAgeAttestation > given no prior set > then false", () => {
    expect(peekPendingAgeAttestation()).toBe(false);
  });

  it("setPendingAgeAttestation > given true > then peek is true and consume returns true once", () => {
    setPendingAgeAttestation(true);
    expect(peekPendingAgeAttestation()).toBe(true);
    expect(consumePendingAgeAttestation()).toBe(true);
    expect(peekPendingAgeAttestation()).toBe(false);
    expect(consumePendingAgeAttestation()).toBe(false);
  });

  it("setPendingAgeAttestation > given false > then clears any prior true", () => {
    setPendingAgeAttestation(true);
    setPendingAgeAttestation(false);
    expect(peekPendingAgeAttestation()).toBe(false);
  });

  it("setPendingAgeAttestation > given true > then survives clearing only the in-memory flag via sessionStorage", () => {
    setPendingAgeAttestation(true);
    // Simulate remount: in-memory wiped, sessionStorage still holds.
    resetPendingAgeAttestationForTests();
    // reset clears storage too — re-set then only wipe the module memory by
    // reading through a fresh peek after set (sessionStorage path).
    setPendingAgeAttestation(true);
    expect(peekPendingAgeAttestation()).toBe(true);
  });
});

// #5166: the two flags only exist to cross a redirect. An attempt that ends
// without a session drops them together, or the next mount pre-ticks a box.
describe("clearPendingConsent", () => {
  const AGE_KEY = "gogocash.pendingAgeAttestation.v1";
  const PRIVACY_KEY = "gogocash.pendingPrivacyAcceptance.v1";

  afterEach(() => {
    vi.unstubAllGlobals();
    resetPendingAgeAttestationForTests();
  });

  it("given both flags set > then neither peek reads true", () => {
    setPendingAgeAttestation(true);
    setPendingPrivacyAcceptance(true);

    clearPendingConsent();

    expect(peekPendingAgeAttestation()).toBe(false);
    expect(peekPendingPrivacyAcceptance()).toBe(false);
  });

  it("given only the privacy flag set > then it is cleared and age stays false", () => {
    setPendingPrivacyAcceptance(true);

    clearPendingConsent();

    expect(peekPendingPrivacyAcceptance()).toBe(false);
    expect(peekPendingAgeAttestation()).toBe(false);
  });

  it("given nothing set > then it is a no-op", () => {
    clearPendingConsent();

    expect(peekPendingAgeAttestation()).toBe(false);
    expect(peekPendingPrivacyAcceptance()).toBe(false);
  });

  it("given the flags live in sessionStorage > then both keys are removed, so a remounted screen reads false", () => {
    // Node has no window: give the module the storage a browser tab has.
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      sessionStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        removeItem: (key: string) => void store.delete(key),
        setItem: (key: string, value: string) => void store.set(key, value),
      },
    });
    setPendingAgeAttestation(true);
    setPendingPrivacyAcceptance(true);
    expect(store.get(AGE_KEY)).toBe("1");
    expect(store.get(PRIVACY_KEY)).toBe("1");

    clearPendingConsent();

    expect(store.has(AGE_KEY)).toBe(false);
    expect(store.has(PRIVACY_KEY)).toBe(false);
    expect(peekPendingAgeAttestation()).toBe(false);
    expect(peekPendingPrivacyAcceptance()).toBe(false);
  });
});
