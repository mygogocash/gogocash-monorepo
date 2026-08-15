/**
 * Carry a LINE (and social callback) failure message onto `/login` after the
 * OAuth return screen — #1053. Toast alone (~2.5s) disappears before users can
 * read it; this sticky payload survives "Back to sign in".
 *
 * Mirrors pendingAgeAttestation: sessionStorage + in-memory fallback.
 */

export type PendingLineAuthError = {
  body: string;
  kind: string;
  title: string;
};

/**
 * Auth / social failure toasts must outlast the default 2.5s flash (#1053).
 *
 * Deliberately longer than `motion.duration.toastLong` (6000): an auth failure
 * interrupts a sign-in the member cannot see behind the toast, and the copy
 * carries both a reason and a next step. Not derived from the token so a retune
 * of ordinary failure toasts cannot silently shorten the auth read window;
 * if a `toastAuth` duration token lands in @mobile/theme/motion, fold this
 * constant onto it and delete this comment.
 */
export const AUTH_SOCIAL_TOAST_DURATION_MS = 8000;

const SESSION_KEY = "gogocash.pendingLineAuthError.v1";

let pendingError: PendingLineAuthError | null = null;

function isPendingLineAuthError(value: unknown): value is PendingLineAuthError {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.body === "string" &&
    typeof record.kind === "string" &&
    typeof record.title === "string" &&
    record.body.trim().length > 0 &&
    record.title.trim().length > 0
  );
}

/** Park scenario-specific copy before leaving the LINE callback screen. */
export function setPendingLineAuthError(error: PendingLineAuthError): void {
  pendingError = {
    body: error.body.trim(),
    kind: error.kind.trim() || "error",
    title: error.title.trim(),
  };

  if (typeof window === "undefined" || !window.sessionStorage) {
    return;
  }

  try {
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(pendingError));
  } catch {
    // Quota / private mode — in-memory flag still works for this app session.
  }
}

/** Read without consuming — hydrate login banner after redirect. */
export function peekPendingLineAuthError(): PendingLineAuthError | null {
  if (pendingError) {
    return pendingError;
  }

  if (typeof window === "undefined" || !window.sessionStorage) {
    return null;
  }

  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (!raw) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isPendingLineAuthError(parsed)) {
      return null;
    }
    pendingError = parsed;
    return pendingError;
  } catch {
    return null;
  }
}

/** Consume once the login screen has painted the sticky banner. */
export function consumePendingLineAuthError(): PendingLineAuthError | null {
  const error = peekPendingLineAuthError();
  pendingError = null;

  if (typeof window !== "undefined" && window.sessionStorage) {
    try {
      window.sessionStorage.removeItem(SESSION_KEY);
    } catch {
      // ignore
    }
  }

  return error;
}

/** @internal Test helper */
export function resetPendingLineAuthErrorForTests(): void {
  pendingError = null;

  if (typeof window !== "undefined" && window.sessionStorage) {
    try {
      window.sessionStorage.removeItem(SESSION_KEY);
    } catch {
      // ignore
    }
  }
}
