import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  STALE_CHUNK_RELOAD_STORAGE_KEY,
  isStaleChunkLoadError,
  staleChunkRequestKey,
  tryOneShotReloadForStaleChunk,
} from "@mobile/navigation/staleChunkRecovery";

function asyncRequireError(
  message: string,
  request?: string,
): Error & { request?: string } {
  const error = new Error(message) as Error & { request?: string };
  error.name = "AsyncRequireError";
  if (request) error.request = request;
  return error;
}

function memoryStorage(map: Map<string, string>) {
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

describe("isStaleChunkLoadError", () => {
  it("given AsyncRequireError from a missing /_expo/static/js chunk > then detects", () => {
    expect(
      isStaleChunkLoadError(
        asyncRequireError(
          "Loading module /_expo/static/js/web/shops-deadbeef.js failed.\n(error: https://app.gogocash.co/_expo/static/js/web/shops-deadbeef.js)",
          "https://app.gogocash.co/_expo/static/js/web/shops-deadbeef.js",
        ),
      ),
    ).toBe(true);
  });

  it("given AsyncRequireError by name alone > then detects", () => {
    expect(isStaleChunkLoadError(asyncRequireError("Loading module failed."))).toBe(
      true,
    );
  });

  it("given a ChunkLoadError (webpack-shaped) > then detects", () => {
    const error = new Error("Loading chunk 42 failed.");
    error.name = "ChunkLoadError";
    expect(isStaleChunkLoadError(error)).toBe(true);
  });

  it("given a generic TypeError that is not a chunk load > then does not detect", () => {
    expect(isStaleChunkLoadError(new TypeError("Cannot read properties of null"))).toBe(
      false,
    );
  });

  it("given a render Error without chunk markers > then does not detect", () => {
    expect(isStaleChunkLoadError(new Error("Wallet balance failed to load"))).toBe(
      false,
    );
  });

  it("given null or a non-Error throw > then does not detect", () => {
    expect(isStaleChunkLoadError(null)).toBe(false);
    expect(isStaleChunkLoadError("AsyncRequireError")).toBe(false);
  });
});

describe("staleChunkRequestKey", () => {
  it("prefers AsyncRequireError.request", () => {
    expect(
      staleChunkRequestKey(
        asyncRequireError("Loading module failed.", "https://cdn.example/_expo/static/js/web/a.js"),
      ),
    ).toBe("https://cdn.example/_expo/static/js/web/a.js");
  });

  it("falls back to the /_expo/static/js path in the message", () => {
    expect(
      staleChunkRequestKey(
        asyncRequireError(
          "Loading module /_expo/static/js/web/shops-old.js failed.\n(error: …)",
        ),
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

  it("given a stale AsyncRequireError on web and no prior reload > then reloads once and arms the guard", () => {
    const failedUrl =
      "https://app.gogocash.co/_expo/static/js/web/entry-old.js";
    const result = tryOneShotReloadForStaleChunk({
      error: asyncRequireError(
        `Loading module ${failedUrl} failed.\n(error: …)`,
        failedUrl,
      ),
      isWeb: true,
      reload,
      storage: memoryStorage(storage),
    });

    expect(result).toBe("reloaded");
    expect(reload).toHaveBeenCalledTimes(1);
    expect(storage.get(STALE_CHUNK_RELOAD_STORAGE_KEY)).toBe(failedUrl);
  });

  it("given the same failed module URL after the one-shot guard is set > then does not reload again", () => {
    const failedUrl =
      "https://app.gogocash.co/_expo/static/js/web/shops-old.js";
    storage.set(STALE_CHUNK_RELOAD_STORAGE_KEY, failedUrl);

    const result = tryOneShotReloadForStaleChunk({
      error: asyncRequireError(
        `Loading module ${failedUrl} failed.\n(error: …)`,
        failedUrl,
      ),
      isWeb: true,
      reload,
      storage: memoryStorage(storage),
    });

    expect(result).toBe("already-tried");
    expect(reload).not.toHaveBeenCalled();
  });

  it("given a non-chunk error > then does not reload and does not set the guard", () => {
    const result = tryOneShotReloadForStaleChunk({
      error: new Error("Referral bonus calculation failed"),
      isWeb: true,
      reload,
      storage: memoryStorage(storage),
    });

    expect(result).toBe("not-stale");
    expect(reload).not.toHaveBeenCalled();
    expect(storage.has(STALE_CHUNK_RELOAD_STORAGE_KEY)).toBe(false);
  });

  it("given a stale chunk error off web > then does not reload", () => {
    const result = tryOneShotReloadForStaleChunk({
      error: asyncRequireError("Loading module failed."),
      isWeb: false,
      reload,
      storage: memoryStorage(storage),
    });

    expect(result).toBe("not-web");
    expect(reload).not.toHaveBeenCalled();
  });
});
