/**
 * Survives Firebase `signInWithRedirect` round-trips on the same origin.
 * Stops `/login?provider=…&nativeReturn=1` from auto-starting Google again
 * when `getRedirectResult` returns null (state lost / already consumed).
 */
const KEY_PREFIX = "gogocash.nativeReturn.autoStarted.";
const MARKER_TTL_MS = 10 * 60 * 1000;
const DEFAULT_ATTEMPT_ID = "web";

function storageKey(providerId: string): string {
  return `${KEY_PREFIX}${providerId}`;
}

export function readNativeReturnAutoStarted(
  providerId: string,
  attemptId = DEFAULT_ATTEMPT_ID,
): boolean {
  if (typeof sessionStorage === "undefined") {
    return false;
  }
  try {
    const raw = sessionStorage.getItem(storageKey(providerId));
    const marker = raw
      ? (JSON.parse(raw) as { attemptId?: unknown; expiresAt?: unknown })
      : null;
    if (
      marker?.attemptId === attemptId &&
      typeof marker.expiresAt === "number" &&
      marker.expiresAt > Date.now()
    ) {
      return true;
    }
    clearNativeReturnAutoStarted(providerId);
  } catch {
    clearNativeReturnAutoStarted(providerId);
  }
  return false;
}

export function markNativeReturnAutoStarted(
  providerId: string,
  attemptId = DEFAULT_ATTEMPT_ID,
): void {
  if (typeof sessionStorage === "undefined") {
    return;
  }
  sessionStorage.setItem(
    storageKey(providerId),
    JSON.stringify({
      attemptId,
      expiresAt: Date.now() + MARKER_TTL_MS,
    }),
  );
}

export function clearNativeReturnAutoStarted(providerId: string): void {
  if (typeof sessionStorage === "undefined") {
    return;
  }
  sessionStorage.removeItem(storageKey(providerId));
}
