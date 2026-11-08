/**
 * Member-web stale chunk recovery (#5673).
 *
 * After a deploy, an open tab still runs the previous entry. Navigating to a
 * route whose chunk names changed asks nginx for a missing
 * `/_expo/static/js/*.js` file (404, no shell fallback). Expo rejects with
 * `AsyncRequireError`. One automatic `location.reload()` pulls the new entry.
 *
 * The reload is allowed only when it cannot loop: a sessionStorage list of the
 * chunk URLs already retried must be readable and writable, and each chunk URL
 * gets at most one reload per tab session. If storage is blocked, a write is
 * lost, the browser is offline, or the same chunk is still missing after its
 * one reload, the caller shows its fallback instead.
 *
 * Web-only: the root boundary that calls this is exported on web only (see
 * RootErrorBoundary.tsx), and `isWeb: false` never reloads.
 */

export const STALE_CHUNK_RELOAD_STORAGE_KEY = "gogocash.web.stale_chunk_reload_v1";

/** Bound on the retried-chunk list, so a long session cannot grow it without limit. */
const MAX_REMEMBERED_CHUNKS = 20;

export type StaleChunkReloadStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type StaleChunkReloadResult =
  /** A reload is in progress. */
  | "reloaded"
  /** This chunk already had its one reload this session and is still missing. */
  | "already-tried"
  /** sessionStorage is unavailable or lost the write: a reload could loop. */
  | "no-guard"
  /** The browser is offline: a reload would land on the browser's offline page. */
  | "offline"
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
  readonly isOffline: boolean;
  readonly isWeb: boolean;
  readonly reload: () => void;
  readonly storage: StaleChunkReloadStorage | null;
};

function readRetriedChunks(storage: StaleChunkReloadStorage): string[] {
  const raw = storage.getItem(STALE_CHUNK_RELOAD_STORAGE_KEY);
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string")
      : [];
  } catch {
    // An unreadable value is treated as no history; the write below replaces it.
    return [];
  }
}

/**
 * Records `requestKey` as retried. True only when the record reads back, so a
 * storage that drops writes without throwing cannot open a reload loop.
 */
function recordRetriedChunk(
  storage: StaleChunkReloadStorage,
  retried: readonly string[],
  requestKey: string,
): boolean {
  const next = [...retried, requestKey].slice(-MAX_REMEMBERED_CHUNKS);
  storage.setItem(STALE_CHUNK_RELOAD_STORAGE_KEY, JSON.stringify(next));
  return readRetriedChunks(storage).includes(requestKey);
}

/**
 * At most one hard reload per stale chunk URL per tab session. Reloads only
 * when the guard is known to hold; every other path returns a result the
 * caller turns into its fallback UI. Non-chunk errors never reload.
 */
export function tryOneShotReloadForStaleChunk(input: TryReloadInput): StaleChunkReloadResult {
  if (!input.isWeb) return "not-web";
  if (!isStaleChunkLoadError(input.error)) return "not-stale";
  // Offline navigation fails the same way. Leave the chunk's one reload unused.
  if (input.isOffline) return "offline";

  const storage = input.storage;
  if (!storage) return "no-guard";

  const requestKey = staleChunkRequestKey(input.error);
  try {
    const retried = readRetriedChunks(storage);
    if (retried.includes(requestKey)) return "already-tried";
    if (!recordRetriedChunk(storage, retried, requestKey)) return "no-guard";
  } catch {
    // Blocked site data (SecurityError) or a full quota: nothing would stop a loop.
    return "no-guard";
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

/** True only when the browser says it is offline; unknown counts as online. */
export function readBrowserOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

/** Full page reload: a rejected `React.lazy` load stays cached until the page reloads. */
export function reloadWebLocation(): void {
  if (typeof window === "undefined") return;
  window.location.reload();
}

/** Full navigation to Home, for the same reason as `reloadWebLocation`. */
export function goHomeWebLocation(): void {
  if (typeof window === "undefined") return;
  window.location.assign("/");
}
