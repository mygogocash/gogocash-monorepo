/**
 * Survives Firebase `signInWithRedirect` round-trips on the same origin.
 * Stops `/login?provider=…&nativeReturn=1` from auto-starting Google again
 * when `getRedirectResult` returns null (state lost / already consumed).
 */
const KEY_PREFIX = "gogocash.nativeReturn.autoStarted.";

function storageKey(providerId: string): string {
  return `${KEY_PREFIX}${providerId}`;
}

export function readNativeReturnAutoStarted(providerId: string): boolean {
  if (typeof sessionStorage === "undefined") {
    return false;
  }
  return sessionStorage.getItem(storageKey(providerId)) === "1";
}

export function markNativeReturnAutoStarted(providerId: string): void {
  if (typeof sessionStorage === "undefined") {
    return;
  }
  sessionStorage.setItem(storageKey(providerId), "1");
}

export function clearNativeReturnAutoStarted(providerId: string): void {
  if (typeof sessionStorage === "undefined") {
    return;
  }
  sessionStorage.removeItem(storageKey(providerId));
}
