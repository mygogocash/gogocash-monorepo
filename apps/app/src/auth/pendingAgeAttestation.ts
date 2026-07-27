/**
 * Persist Thai-majority attestation across OAuth full-page redirects
 * (Firebase social redirect, LINE LIFF return). Mirrors shopNowIntent:
 * sessionStorage + in-memory fallback for private mode.
 */
const SESSION_KEY = "gogocash.pendingAgeAttestation.v1";

let pendingAgeAttested = false;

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

/** @internal Test helper */
export function resetPendingAgeAttestationForTests(): void {
  pendingAgeAttested = false;

  if (typeof window !== "undefined" && window.sessionStorage) {
    try {
      window.sessionStorage.removeItem(SESSION_KEY);
    } catch {
      // ignore
    }
  }
}
