const SESSION_KEY = "gogocash.pendingSponsorGo";

let pendingCode: string | null = null;

/** Remember which sponsor short-link code to resume after sign-in (#2464). */
export function setPendingSponsorGoIntent(code: string): void {
  const trimmed = code.trim();
  pendingCode = trimmed || null;

  if (typeof window !== "undefined" && window.sessionStorage) {
    try {
      if (pendingCode) {
        window.sessionStorage.setItem(SESSION_KEY, pendingCode);
      } else {
        window.sessionStorage.removeItem(SESSION_KEY);
      }
    } catch {
      // Quota / private mode — in-memory flag still works for this app session.
    }
  }
}

export function peekPendingSponsorGoIntent(): string | null {
  let pending = pendingCode;

  if (!pending && typeof window !== "undefined" && window.sessionStorage) {
    try {
      pending = window.sessionStorage.getItem(SESSION_KEY);
    } catch {
      pending = null;
    }
  }

  return pending?.trim() || null;
}

/** Returns the code once when the signed-in user resumes `/go/{code}`. */
export function consumePendingSponsorGoIntent(code: string): boolean {
  const pending = peekPendingSponsorGoIntent();
  if (!pending || pending !== code.trim()) {
    return false;
  }

  pendingCode = null;

  if (typeof window !== "undefined" && window.sessionStorage) {
    try {
      window.sessionStorage.removeItem(SESSION_KEY);
    } catch {
      // ignore
    }
  }

  return true;
}

/** @internal Test helper */
export function resetPendingSponsorGoIntentForTests(): void {
  pendingCode = null;

  if (typeof window !== "undefined" && window.sessionStorage) {
    try {
      window.sessionStorage.removeItem(SESSION_KEY);
    } catch {
      // ignore
    }
  }
}
