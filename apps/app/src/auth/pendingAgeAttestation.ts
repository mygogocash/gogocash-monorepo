/**
 * Persist Thai-majority attestation across OAuth full-page redirects
 * (Firebase social redirect, LINE LIFF return). Mirrors shopNowIntent:
 * sessionStorage + in-memory fallback for private mode.
 */
const SESSION_KEY = "gogocash.pendingAgeAttestation.v1";
const PRIVACY_SESSION_STORAGE_ID = "gogocash.pendingPrivacyAcceptance.v1";

let pendingAgeAttested = false;
let pendingPrivacyAccepted = false;

/** Remember that the user attested age ≥20 before leaving for OAuth. */
export function setPendingAgeAttestation(attested: boolean): void {
  pendingAgeAttested = attested === true;

  if (typeof window === "undefined" || !window.sessionStorage) {
    return;
  }

  try {
    if (pendingAgeAttested) {
      window.sessionStorage.setItem(SESSION_KEY, "1");
    } else {
      window.sessionStorage.removeItem(SESSION_KEY);
    }
  } catch {
    // Quota / private mode — in-memory flag still works for this app session.
  }
}

/** Read without consuming — used to hydrate checkbox state after redirect. */
export function peekPendingAgeAttestation(): boolean {
  if (pendingAgeAttested) {
    return true;
  }

  if (typeof window === "undefined" || !window.sessionStorage) {
    return false;
  }

  try {
    return window.sessionStorage.getItem(SESSION_KEY) === "1";
  } catch {
    return false;
  }
}

/** Consume after a successful register exchange (or clear on abandon). */
export function consumePendingAgeAttestation(): boolean {
  const attested = peekPendingAgeAttestation();
  pendingAgeAttested = false;

  if (typeof window !== "undefined" && window.sessionStorage) {
    try {
      window.sessionStorage.removeItem(SESSION_KEY);
    } catch {
      // ignore
    }
  }

  return attested;
}

/** Preserve the privacy checkbox across a full-page social OAuth redirect. */
export function setPendingPrivacyAcceptance(accepted: boolean): void {
  pendingPrivacyAccepted = accepted === true;
  if (typeof window === "undefined" || !window.sessionStorage) {
    return;
  }
  try {
    if (pendingPrivacyAccepted) {
      window.sessionStorage.setItem(PRIVACY_SESSION_STORAGE_ID, "1");
    } else {
      window.sessionStorage.removeItem(PRIVACY_SESSION_STORAGE_ID);
    }
  } catch {
    // In-memory fallback still protects this JavaScript session.
  }
}

export function peekPendingPrivacyAcceptance(): boolean {
  if (pendingPrivacyAccepted) {
    return true;
  }
  if (typeof window === "undefined" || !window.sessionStorage) {
    return false;
  }
  try {
    return window.sessionStorage.getItem(PRIVACY_SESSION_STORAGE_ID) === "1";
  } catch {
    return false;
  }
}

export function consumePendingPrivacyAcceptance(): boolean {
  const accepted = peekPendingPrivacyAcceptance();
  pendingPrivacyAccepted = false;
  if (typeof window !== "undefined" && window.sessionStorage) {
    try {
      window.sessionStorage.removeItem(PRIVACY_SESSION_STORAGE_ID);
    } catch {
      // ignore
    }
  }
  return accepted;
}

/**
 * Drop both flags together once an attempt ends without a session: refused,
 * cancelled or failed. They only exist to cross a redirect (#1009), so whatever
 * is left behind pre-ticks the age and privacy boxes for the next person who
 * opens sign-in in this tab or app session (#5166). Never call this while a
 * redirect is starting; the flags have to survive that trip.
 */
export function clearPendingConsent(): void {
  consumePendingAgeAttestation();
  consumePendingPrivacyAcceptance();
}

/** @internal Test helper */
export function resetPendingAgeAttestationForTests(): void {
  pendingAgeAttested = false;
  pendingPrivacyAccepted = false;

  if (typeof window !== "undefined" && window.sessionStorage) {
    try {
      window.sessionStorage.removeItem(SESSION_KEY);
      window.sessionStorage.removeItem(PRIVACY_SESSION_STORAGE_ID);
    } catch {
      // ignore
    }
  }
}
