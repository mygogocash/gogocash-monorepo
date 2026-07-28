/**
 * Marks that Firebase `signInWithRedirect` left this tab for a social IdP
 * (#1118). On return, a null `getRedirectResult` / no `currentUser` must not
 * silently leave the user on `/login` — park a sticky error instead.
 *
 * Mirrors `nativeReturnOAuthGuard`: sessionStorage + in-memory fallback.
 */

const KEY_PREFIX = "gogocash.firebaseSocial.redirectPending.";

const memoryPending = new Set<string>();

function storageKey(providerId: string): string {
  return `${KEY_PREFIX}${providerId}`;
}

export function markPendingFirebaseSocialRedirect(providerId: string): void {
  const id = providerId.trim();
  if (!id) {
    return;
  }
  memoryPending.add(id);
  if (typeof sessionStorage === "undefined") {
    return;
  }
  try {
    sessionStorage.setItem(storageKey(id), "1");
  } catch {
    // Quota / private mode — in-memory still covers this JS session.
  }
}

export function readPendingFirebaseSocialRedirect(providerId: string): boolean {
  const id = providerId.trim();
  if (!id) {
    return false;
  }
  if (memoryPending.has(id)) {
    return true;
  }
  if (typeof sessionStorage === "undefined") {
    return false;
  }
  try {
    return sessionStorage.getItem(storageKey(id)) === "1";
  } catch {
    return false;
  }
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
