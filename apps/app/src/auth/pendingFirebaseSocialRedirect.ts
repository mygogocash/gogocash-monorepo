/**
 * Marks that Firebase `signInWithRedirect` left this tab for a social IdP
 * (#1118). On return, a null `getRedirectResult` / no `currentUser` must not
 * silently leave the user on `/login` — park a sticky error instead.
 *
 * Mirrors `nativeReturnOAuthGuard`: sessionStorage + in-memory fallback.
 */

const KEY_PREFIX = "gogocash.firebaseSocial.redirectPending.";
const REDIRECT_MARKER_TTL_MS = 10 * 60 * 1000;
const DEFAULT_ATTEMPT_ID = "web";

type RedirectMarker = { attemptId: string; expiresAt: number };

const memoryPending = new Map<string, RedirectMarker>();

function storageKey(providerId: string): string {
  return `${KEY_PREFIX}${providerId}`;
}

export function markPendingFirebaseSocialRedirect(
  providerId: string,
  attemptId = DEFAULT_ATTEMPT_ID,
): void {
  const id = providerId.trim();
  const normalizedAttemptId = attemptId.trim();
  if (!id || !normalizedAttemptId) {
    return;
  }
  const marker = {
    attemptId: normalizedAttemptId,
    expiresAt: Date.now() + REDIRECT_MARKER_TTL_MS,
  };
  memoryPending.set(id, marker);
  if (typeof sessionStorage === "undefined") {
    return;
  }
  try {
    sessionStorage.setItem(storageKey(id), JSON.stringify(marker));
  } catch {
    // Quota / private mode — in-memory still covers this JS session.
  }
}

export function readPendingFirebaseSocialRedirect(
  providerId: string,
  attemptId = DEFAULT_ATTEMPT_ID,
): boolean {
  const id = providerId.trim();
  const normalizedAttemptId = attemptId.trim();
  if (!id || !normalizedAttemptId) {
    return false;
  }
  const memoryMarker = memoryPending.get(id);
  if (
    memoryMarker?.attemptId === normalizedAttemptId &&
    memoryMarker.expiresAt > Date.now()
  ) {
    return true;
  }
  if (typeof sessionStorage === "undefined") {
    return false;
  }
  try {
    const raw = sessionStorage.getItem(storageKey(id));
    const marker = raw ? (JSON.parse(raw) as Partial<RedirectMarker>) : null;
    if (
      marker?.attemptId === normalizedAttemptId &&
      typeof marker.expiresAt === "number" &&
      marker.expiresAt > Date.now()
    ) {
      memoryPending.set(id, {
        attemptId: normalizedAttemptId,
        expiresAt: marker.expiresAt,
      });
      return true;
    }
    clearPendingFirebaseSocialRedirect(id);
    return false;
  } catch {
    return false;
  }
}

/** Resolve which provider owns the one fresh redirect marker in this tab. */
export function findPendingFirebaseSocialRedirect(
  providerIds: readonly string[],
  attemptId = DEFAULT_ATTEMPT_ID,
): string | null {
  for (const providerId of providerIds) {
    if (readPendingFirebaseSocialRedirect(providerId, attemptId)) {
      return providerId;
    }
  }
  return null;
}

/** Clear after a successful token resume or after surfacing the sticky miss. */
export function clearPendingFirebaseSocialRedirect(providerId: string): void {
  const id = providerId.trim();
  if (!id) {
    return;
  }
  memoryPending.delete(id);
  if (typeof sessionStorage === "undefined") {
    return;
  }
  try {
    sessionStorage.removeItem(storageKey(id));
  } catch {
    // ignore
  }
}

/** @internal Test helper */
export function resetPendingFirebaseSocialRedirectForTests(): void {
  memoryPending.clear();
  if (typeof sessionStorage === "undefined") {
    return;
  }
  try {
    const keys: string[] = [];
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(KEY_PREFIX)) {
        keys.push(key);
      }
    }
    for (const key of keys) {
      sessionStorage.removeItem(key);
    }
  } catch {
    // ignore
  }
}
