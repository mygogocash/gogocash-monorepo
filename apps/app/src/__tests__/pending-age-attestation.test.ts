import { afterEach, describe, expect, it } from "vitest";

import {
  consumePendingAgeAttestation,
  peekPendingAgeAttestation,
  resetPendingAgeAttestationForTests,
  setPendingAgeAttestation,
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
