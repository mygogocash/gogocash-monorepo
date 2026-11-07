/**
 * Member-web stale chunk recovery (#5673).
 *
 * After a deploy, an open tab still runs the previous entry. Navigating to a
 * route whose chunk names changed asks nginx for a missing
 * `/_expo/static/js/*.js` file (404, no shell fallback). Expo rejects with
 * `AsyncRequireError`. One automatic `location.reload()` pulls the new entry;
 * a sessionStorage guard keyed by the failed module URL stops a reload loop
 * when the failure is not cured by a refresh (offline, 500, etc.).
 *
 * Web-only. Native OTA / store binaries are out of scope.
 */

export const STALE_CHUNK_RELOAD_STORAGE_KEY =
  "gogocash.web.stale_chunk_reload_v1";

export type StaleChunkReloadStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
>;

export type StaleChunkReloadResult =
  | "reloaded"
  | "already-tried"
  | "not-stale"
  | "not-web";

const CHUNK_ERROR_NAMES = new Set(["AsyncRequireError", "ChunkLoadError"]);

const CHUNK_MESSAGE_MARKERS = [
  "/_expo/static/js/",
  "Loading module ",
  "Loading chunk ",
  "Failed to fetch dynamically imported module",
] as const;

function errorName(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const name = (error as { name?: unknown }).name;
  return typeof name === "string" ? name : null;
}

function errorMessage(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" ? message : "";
}

/** Expo's AsyncRequireError sets `request` to the script URL that failed. */
export function staleChunkRequestKey(error: unknown): string {
  if (error && typeof error === "object") {
    const request = (error as { request?: unknown }).request;
    if (typeof request === "string" && request.length > 0) return request;
  }

  const message = errorMessage(error);
  const expoMatch = message.match(/\/_expo\/static\/js\/[^\s)'"]+/);
  if (expoMatch) return expoMatch[0];

  const loadingMatch = message.match(/Loading module\s+(\S+)/);
  if (loadingMatch) return loadingMatch[1];

  const name = errorName(error);
  return name ?? "unknown-chunk";
}

/** True when the thrown value is a web chunk / AsyncRequire load failure. */
export function isStaleChunkLoadError(error: unknown): boolean {
  const name = errorName(error);
  if (name && CHUNK_ERROR_NAMES.has(name)) return true;

  const message = errorMessage(error);
  if (!message) return false;
  return CHUNK_MESSAGE_MARKERS.some((marker) => message.includes(marker));
}

type TryReloadInput = {
  readonly error: unknown;
  readonly isWeb: boolean;
  readonly reload: () => void;
  readonly storage: StaleChunkReloadStorage | null;
};

/**
 * One-shot hard reload for stale web chunks. Never loops for the same failed
 * module URL: the guard is written before `reload()`, and a second hit for
 * that URL returns `already-tried` so the route ErrorBoundary can show the
 * normal fallback. Non-chunk errors never reload.
 */
export function tryOneShotReloadForStaleChunk(
  input: TryReloadInput,
): StaleChunkReloadResult {
  if (!input.isWeb) return "not-web";
  if (!isStaleChunkLoadError(input.error)) return "not-stale";

  const requestKey = staleChunkRequestKey(input.error);
  const storage = input.storage;
  if (storage) {
    try {
      if (storage.getItem(STALE_CHUNK_RELOAD_STORAGE_KEY) === requestKey) {
        return "already-tried";
      }
      storage.setItem(STALE_CHUNK_RELOAD_STORAGE_KEY, requestKey);
    } catch {
      // Storage blocked: still attempt one reload; a second failure shows UI.
    }
  }

  input.reload();
  return "reloaded";
}

export function readWebSessionStorage(): StaleChunkReloadStorage | null {
  try {
    return typeof window !== "undefined" ? (window.sessionStorage ?? null) : null;
  } catch {
    return null;
  }
}

export function reloadWebLocation(): void {
  if (typeof window === "undefined") return;
  window.location.reload();
}
