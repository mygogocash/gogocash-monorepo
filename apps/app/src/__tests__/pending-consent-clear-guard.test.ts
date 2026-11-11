import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  findEarlyReturnsAfterSet,
  findPendingConsentClearRisks,
  listPendingConsentGuardTargets,
  sweepPendingConsentClearRisks,
} from "@mobile/test-support/pendingConsentClearGuard";

/**
 * Executable pin for #5166 / #6093: pending age and privacy ticks must drop
 * when an attempt ends, and a callback that peeks them must clear in `finally`
 * so a retry still has what it needs in a ref (lesson 2026-11-11).
 */

const appRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));

/** Pre-#6091 shape: set the flags, catch refuses, never clearPendingConsent. */
const PRE_6091_SET_WITHOUT_CLEAR = `
export async function signInWithGoogle(ageAttested: boolean, privacyAccepted: boolean) {
  try {
    if (ageAttested) {
      setPendingAgeAttestation(true);
      setPendingPrivacyAcceptance(privacyAccepted);
    }
    await signInWithSocialProvider("google");
  } catch (error) {
    showError(error);
  }
}
`;

/** Fixed #6091 shape: every non-redirect end drops both flags. */
const FIXED_6091_CLEAR_ON_CATCH = `
export async function signInWithGoogle(ageAttested: boolean, privacyAccepted: boolean) {
  try {
    if (ageAttested) {
      setPendingAgeAttestation(true);
      setPendingPrivacyAcceptance(privacyAccepted);
    }
    await signInWithSocialProvider("google");
  } catch (error) {
    if ((error as { code?: string })?.code === "auth/redirect-pending") {
      return;
    }
    clearPendingConsent();
    showError(error);
  }
}
`;

/** Pre-#6093 LINE callback: peeks, never clears in finally. */
const PRE_6093_CALLBACK_PEEK = `
export function CustomerLineAuthCallbackScreen() {
  useEffect(() => {
    void completeLineCallback(apiUrl, peekPendingAgeAttestation());
  }, []);
  return null;
}
async function completeLineCallback(apiUrl: string, ageAttested: boolean) {
  await exchangeLineAuth({ apiUrl, ageAttested });
}
`;

/** Fixed #6093: clear inside the attempt's finally. */
const FIXED_6093_CALLBACK_FINALLY = `
export function CustomerLineAuthCallbackScreen() {
  const ageAttestedRef = useRef<boolean | null>(null);
  useEffect(() => {
    void completeLineCallback(
      apiUrl,
      (ageAttestedRef.current ??= peekPendingAgeAttestation()),
    );
  }, []);
  return null;
}
async function completeLineCallback(apiUrl: string, ageAttested: boolean) {
  try {
    await exchangeLineAuth({ apiUrl, ageAttested });
  } finally {
    clearPendingConsent();
  }
}
`;

/** Early return after set, before catch — the comingSoon hole after parking ticks. */
const EARLY_RETURN_AFTER_SET = `
export async function signIn(providerId: string, ageAttested: boolean) {
  try {
    if (ageAttested) {
      setPendingAgeAttestation(true);
      setPendingPrivacyAcceptance(true);
    }
    if (!isFirebaseSocialProviderId(providerId)) {
      toast("coming soon");
      return;
    }
    await signInWithSocialProvider(providerId);
  } catch (error) {
    clearPendingConsent();
  }
}
`;

const FIXED_EARLY_RETURN_AFTER_SET = `
export async function signIn(providerId: string, ageAttested: boolean) {
  try {
    if (ageAttested) {
      setPendingAgeAttestation(true);
      setPendingPrivacyAcceptance(true);
    }
    if (!isFirebaseSocialProviderId(providerId)) {
      clearPendingConsent();
      toast("coming soon");
      return;
    }
    await signInWithSocialProvider(providerId);
  } catch (error) {
    if ((error as { code?: string })?.code === "auth/redirect-pending") {
      return;
    }
    clearPendingConsent();
  }
}
`;

describe("pending consent clear guard · mutants", () => {
  it("pre-#6091 set-without-clear > RED", () => {
    expect(
      findPendingConsentClearRisks(
        PRE_6091_SET_WITHOUT_CLEAR,
        "src/screens/CustomerAuthScreen.tsx",
      ),
    ).toEqual(
      expect.arrayContaining([
        {
          kind: "set-without-clear",
          file: "src/screens/CustomerAuthScreen.tsx",
        },
      ]),
    );
  });

  it("fixed #6091 clear-on-catch > GREEN", () => {
    expect(
      findPendingConsentClearRisks(
        FIXED_6091_CLEAR_ON_CATCH,
        "src/screens/CustomerAuthScreen.tsx",
      ),
    ).toEqual([]);
  });

  it("pre-#6093 callback peek without finally clear > RED", () => {
    expect(
      findPendingConsentClearRisks(
        PRE_6093_CALLBACK_PEEK,
        "src/screens/CustomerLineAuthCallbackScreen.tsx",
      ),
    ).toEqual([
      {
        kind: "callback-peek-without-finally-clear",
        file: "src/screens/CustomerLineAuthCallbackScreen.tsx",
      },
    ]);
  });

  it("fixed #6093 callback finally clear > GREEN", () => {
    expect(
      findPendingConsentClearRisks(
        FIXED_6093_CALLBACK_FINALLY,
        "src/screens/CustomerLineAuthCallbackScreen.tsx",
      ),
    ).toEqual([]);
  });

  it("early return after set without clear > RED", () => {
    expect(findEarlyReturnsAfterSet(EARLY_RETURN_AFTER_SET, "snippet.tsx")).toEqual([
      { kind: "early-return-after-set", file: "snippet.tsx", line: 10 },
    ]);
  });

  it("early return after set that clears first > GREEN", () => {
    expect(
      findEarlyReturnsAfterSet(FIXED_EARLY_RETURN_AFTER_SET, "snippet.tsx"),
    ).toEqual([]);
  });

  it("redirect-pending return after set > GREEN (flags must survive the trip)", () => {
    const source = `
try {
  setPendingAgeAttestation(true);
  await signInWithSocialProvider("google");
} catch (error) {
  if ((error as { code?: string })?.code === "auth/redirect-pending") {
    return;
  }
  clearPendingConsent();
}
`;
    expect(findEarlyReturnsAfterSet(source, "snippet.tsx")).toEqual([]);
  });
});

describe("pending consent clear guard · live app", () => {
  it("scans real production source", () => {
    const targets = listPendingConsentGuardTargets();
    expect(targets.length).toBeGreaterThan(500);
    expect(targets).toContain("src/screens/CustomerAuthScreen.tsx");
    expect(targets).toContain("src/screens/CustomerLineAuthCallbackScreen.tsx");
    expect(targets).not.toContain("src/auth/pendingAgeAttestation.ts");
  });

  it("live screens that set or peek pending consent clear on every attempt end", () => {
    expect(sweepPendingConsentClearRisks()).toEqual([]);
  });

  it("CustomerAuthScreen and the LINE callback still call clearPendingConsent", () => {
    for (const rel of [
      "src/screens/CustomerAuthScreen.tsx",
      "src/screens/CustomerLineAuthCallbackScreen.tsx",
    ]) {
      const source = readFileSync(join(appRoot, rel), "utf8");
      expect(source).toMatch(/\bclearPendingConsent\s*\(/);
    }
  });
});
