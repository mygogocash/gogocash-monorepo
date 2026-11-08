import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  STALE_CHUNK_RELOAD_STORAGE_KEY,
  isStaleChunkLoadError,
  readBrowserOffline,
  readWebSessionStorage,
  staleChunkRequestKey,
  tryOneShotReloadForStaleChunk,
  type StaleChunkReloadStorage,
} from "@mobile/navigation/staleChunkRecovery";

// The real production loader (expo/src/async-require/fetchThenEval.web.ts)
// rejects with this shape: name AsyncRequireError, a "Loading module" message
// and `request` set to the absolute chunk URL.
function asyncRequireError(
  message: string,
  request?: string,
): Error & { request?: string } {
  const error = new Error(message) as Error & { request?: string };
  error.name = "AsyncRequireError";
  if (request) error.request = request;
  return error;
}

function memoryStorage(map: Map<string, string>): StaleChunkReloadStorage {
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

const CHUNK_A = "https://app.gogocash.co/_expo/static/js/web/shops-aaaa1111.js";
const CHUNK_B = "https://app.gogocash.co/_expo/static/js/web/wallet-bbbb2222.js";

function staleChunk(url: string) {
  return asyncRequireError(`Loading module ${url} failed.\n(error: ${url})`, url);
}

describe("isStaleChunkLoadError > name signal (no message marker in any fixture)", () => {
  it("given an AsyncRequireError whose message has no chunk marker > then detects it by name", () => {
    expect(isStaleChunkLoadError(asyncRequireError("boom"))).toBe(true);
  });

  it("given a ChunkLoadError whose message has no chunk marker > then detects it by name", () => {
    const error = new Error("boom");
    error.name = "ChunkLoadError";
    expect(isStaleChunkLoadError(error)).toBe(true);
  });
});

describe("isStaleChunkLoadError > message signal (plain Error name in every fixture)", () => {
  it.each([
    ["an /_expo/static/js/ path", "GET /_expo/static/js/web/shops-old.js 404"],
    ["Expo's Loading module text", "Loading module ./shops failed."],
    ["webpack's Loading chunk text", "Loading chunk 42 failed."],
    [
      "the browser's dynamic import text",
      "Failed to fetch dynamically imported module: https://x/a.js",
    ],
  ])("given a plain Error carrying %s > then detects it by message", (_label, message) => {
    const error = new Error(message);
    expect(error.name).toBe("Error");
    expect(isStaleChunkLoadError(error)).toBe(true);
  });
});

describe("isStaleChunkLoadError > negatives", () => {
  it("given a generic TypeError > then does not detect", () => {
    expect(isStaleChunkLoadError(new TypeError("Cannot read properties of null"))).toBe(
      false,
    );
  });

  it("given a render Error without chunk markers > then does not detect", () => {
    expect(isStaleChunkLoadError(new Error("Wallet balance failed to load"))).toBe(false);
  });

  it("given null or a non-Error throw > then does not detect", () => {
    expect(isStaleChunkLoadError(null)).toBe(false);
    expect(isStaleChunkLoadError("AsyncRequireError")).toBe(false);
  });
});

describe("staleChunkRequestKey", () => {
  it("prefers AsyncRequireError.request", () => {
    expect(staleChunkRequestKey(asyncRequireError("Loading module failed.", CHUNK_A))).toBe(
      CHUNK_A,
    );
  });

  it("falls back to the /_expo/static/js path in the message", () => {
    expect(
      staleChunkRequestKey(
        asyncRequireError("Loading module /_expo/static/js/web/shops-old.js failed.\n(error: …)"),
      ),
    ).toBe("/_expo/static/js/web/shops-old.js");
  });
});

describe("tryOneShotReloadForStaleChunk", () => {
  const storage = new Map<string, string>();
  let reload: ReturnType<typeof vi.fn<() => void>>;

  beforeEach(() => {
    storage.clear();
    reload = vi.fn<() => void>();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function attempt(
    error: unknown,
    overrides: Partial<Parameters<typeof tryOneShotReloadForStaleChunk>[0]> = {},
  ) {
    return tryOneShotReloadForStaleChunk({
      error,
      isOffline: false,
      isWeb: true,
      reload,
      storage: memoryStorage(storage),
      ...overrides,
    });
  }

  it("given a stale chunk on web, online, with working storage > then reloads once and records the chunk", () => {
    expect(attempt(staleChunk(CHUNK_A))).toBe("reloaded");
    expect(reload).toHaveBeenCalledTimes(1);
    expect(JSON.parse(storage.get(STALE_CHUNK_RELOAD_STORAGE_KEY) ?? "[]")).toEqual([CHUNK_A]);
  });

  it("given the same chunk is still missing after its one reload > then does not reload again", () => {
    expect(attempt(staleChunk(CHUNK_A))).toBe("reloaded");
    expect(attempt(staleChunk(CHUNK_A))).toBe("already-tried");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("given two different stale chunks in one session > then each gets exactly one reload, and neither gets a second", () => {
    expect(attempt(staleChunk(CHUNK_A))).toBe("reloaded");
    expect(attempt(staleChunk(CHUNK_B))).toBe("reloaded");
    expect(attempt(staleChunk(CHUNK_A))).toBe("already-tried");
    expect(attempt(staleChunk(CHUNK_B))).toBe("already-tried");
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("given an unreadable value under the guard key > then treats it as no history and still guards", () => {
    storage.set(STALE_CHUNK_RELOAD_STORAGE_KEY, "not json");
    expect(attempt(staleChunk(CHUNK_A))).toBe("reloaded");
    expect(attempt(staleChunk(CHUNK_A))).toBe("already-tried");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("given sessionStorage is unavailable (null) > then does not reload", () => {
    expect(attempt(staleChunk(CHUNK_A), { storage: null })).toBe("no-guard");
    expect(reload).not.toHaveBeenCalled();
  });

  it("given getItem throws (site data blocked) > then does not reload and does not throw", () => {
    const throwing: StaleChunkReloadStorage = {
      ...memoryStorage(storage),
      getItem: () => {
        throw new DOMException("blocked", "SecurityError");
      },
    };
    expect(attempt(staleChunk(CHUNK_A), { storage: throwing })).toBe("no-guard");
    expect(reload).not.toHaveBeenCalled();
  });

  it("given setItem throws (quota) > then does not reload and does not throw", () => {
    const throwing: StaleChunkReloadStorage = {
      ...memoryStorage(storage),
      setItem: () => {
        throw new DOMException("full", "QuotaExceededError");
      },
    };
    expect(attempt(staleChunk(CHUNK_A), { storage: throwing })).toBe("no-guard");
    expect(reload).not.toHaveBeenCalled();
  });

  it("given setItem silently drops the write > then does not reload, because nothing would stop a loop", () => {
    const forgetful: StaleChunkReloadStorage = {
      ...memoryStorage(storage),
      setItem: () => undefined,
    };
    expect(attempt(staleChunk(CHUNK_A), { storage: forgetful })).toBe("no-guard");
    expect(reload).not.toHaveBeenCalled();
  });

  it("given the browser is offline > then does not reload and leaves the chunk's one reload unused", () => {
    expect(attempt(staleChunk(CHUNK_A), { isOffline: true })).toBe("offline");
    expect(reload).not.toHaveBeenCalled();
    expect(storage.has(STALE_CHUNK_RELOAD_STORAGE_KEY)).toBe(false);

    expect(attempt(staleChunk(CHUNK_A))).toBe("reloaded");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("given a non-chunk error > then does not reload and does not touch the guard", () => {
    expect(attempt(new Error("Referral bonus calculation failed"))).toBe("not-stale");
    expect(reload).not.toHaveBeenCalled();
    expect(storage.has(STALE_CHUNK_RELOAD_STORAGE_KEY)).toBe(false);
  });

  it("given a stale chunk error off web > then does not reload", () => {
    expect(attempt(staleChunk(CHUNK_A), { isWeb: false })).toBe("not-web");
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("browser readers", () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
    if (originalNavigator) {
      Object.defineProperty(globalThis, "navigator", originalNavigator);
    }
  });

  it("readWebSessionStorage returns the page's sessionStorage when it works", () => {
    const sessionStorage = memoryStorage(new Map());
    (globalThis as { window?: unknown }).window = { sessionStorage };
    expect(readWebSessionStorage()).toBe(sessionStorage);
  });

  it("readWebSessionStorage returns null when reading sessionStorage throws", () => {
    const blocked = {};
    Object.defineProperty(blocked, "sessionStorage", {
      get() {
        throw new DOMException("blocked", "SecurityError");
      },
    });
    (globalThis as { window?: unknown }).window = blocked;
    expect(readWebSessionStorage()).toBeNull();
  });

  it("readBrowserOffline is true only when navigator.onLine is false", () => {
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { onLine: false },
    });
    expect(readBrowserOffline()).toBe(true);

    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { onLine: true },
    });
    expect(readBrowserOffline()).toBe(false);

    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {},
    });
    expect(readBrowserOffline()).toBe(false);
  });
});
