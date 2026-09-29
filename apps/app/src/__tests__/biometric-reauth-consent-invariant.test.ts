import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import {
  biometricRefreshStorageKey,
  createBiometricGatedSecureStore,
  resetBiometricUnlockCacheForTests,
} from "@mobile/auth/biometricSessionStore";
import {
  createSecureSessionStore,
  mobileSessionStorageKey,
} from "@mobile/auth/session";
import { readCustomerAuthSources } from "../test-support/customerAuthSource";

/**
 * The invariant this file pins (#1870, design doc §3):
 *
 *   Biometric unlock is a RESTORE path, never an ENTRY path.
 *
 * The real consent wall in this app is at sign-in — `CustomerAuthScreen` blocks
 * social sign-in until the privacy consent and age attestation boxes are
 * ticked. The PDPA analytics prompt and the legal re-acceptance notice are both
 * deliberately non-blocking, so "unlock must not skip the consent wall" only
 * means anything if unlock can never CREATE a session. It may only re-open one
 * that a consented sign-in already wrote.
 *
 * Source scans in the style of `security-pentest.test.ts` — the point is that a
 * future edit which imports a login path into the unlock module fails CI, not
 * that today's behaviour happens to be correct.
 */

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

const biometricModules = [
  "src/auth/biometricUnlock.ts",
  "src/auth/biometricSessionStore.ts",
] as const;

describe("biometric unlock is a restore path, never an entry path", () => {
  it("given the biometric modules > then none of them can reach a login path", () => {
    // An unlock path that can call a login path can create an account.
    const forbidden = [
      "firebaseLogin",
      "emailPasswordAuth",
      "nativePhoneAuth",
      "firebaseSocialAuth",
      "signInWith",
      "Login",
    ];

    for (const relativePath of biometricModules) {
      const source = readMobileFile(relativePath);
      for (const symbol of forbidden) {
        expect(
          source,
          `${relativePath} must not reference ${symbol}`,
        ).not.toContain(symbol);
      }
    }
  });

  it("given the biometric modules > then they never mint or seed a session", () => {
    // Unlock reads an existing credential. It never writes a NEW session, and
    // `setSessionIfEmpty` is precisely the shape of a write that would.
    for (const relativePath of biometricModules) {
      const source = readMobileFile(relativePath);

      expect(source).not.toContain("persistMobileSession(");
      expect(source).not.toContain("setSessionIfEmpty");
      expect(source).not.toContain("issueSessionTokens");
    }
  });

  it("given the biometric modules > then the fixtures demo token is unreachable from them", () => {
    for (const relativePath of biometricModules) {
      const source = readMobileFile(relativePath);

      expect(source).not.toContain("buildDemoMobileSession");
      expect(source).not.toContain("DEMO_MOBILE_SESSION_TOKEN");
      expect(source).not.toContain("demo-session");
    }
  });

  it("given an empty store > then no biometric prompt is ever raised", async () => {
    // The behavioural half of the invariant. With nothing to restore there is
    // nothing to unlock, so the gated item — the only thing that can prompt —
    // is never touched.
    resetBiometricUnlockCacheForTests();
    const items = new Map<string, string>();
    const getItemAsync = vi.fn(async (key: string) => items.get(key) ?? null);
    const store = createSecureSessionStore(
      createBiometricGatedSecureStore(
        {
          deleteItemAsync: vi.fn(async () => {}),
          getItemAsync,
          setItemAsync: vi.fn(async () => {}),
        },
        { prompt: "Unlock" },
      ),
    );

    expect(await store.getSession()).toBeNull();

    expect(
      getItemAsync.mock.calls.filter(
        ([key]) => key === biometricRefreshStorageKey,
      ),
    ).toHaveLength(0);
    expect(
      getItemAsync.mock.calls.every(([key]) => key === mobileSessionStorageKey),
    ).toBe(true);
  });

  it("given the sign-in screen > then this ticket left the consent gate expressions intact", () => {
    const authScreen = readMobileFile("src/screens/CustomerAuthScreen.tsx");

    expect(authScreen).toContain("privacyAccepted");
    expect(authScreen).toContain("ageAttested");
    expect(authScreen).toContain("const ageGateSatisfied =");
    // The wall must stay on the sign-in screen, not move behind a biometric
    // branch that could be entered without it (in the screen or any module
    // split out of it).
    expect(readCustomerAuthSources(mobileRoot)).not.toContain("biometric");
  });
});
