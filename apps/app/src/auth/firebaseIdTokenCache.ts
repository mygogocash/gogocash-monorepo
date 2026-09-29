// No static import of firebaseClient: this module is reachable from
// AppProviders (via sessionQueryCacheBridge, which only needs the synchronous
// clear), so a static edge would put the Firebase JS SDK in the web entry
// chunk. The SDK loads on the first token read instead.
import { loadFirebaseClient } from "@mobile/auth/loadFirebaseAuth";

const DEFAULT_TTL_MS = 55 * 60 * 1000;

let cached: { expiresAt: number; token: string } | null = null;
let inflight: Promise<string | null> | null = null;

export function clearFirebaseIdTokenCache(): void {
  cached = null;
  inflight = null;
}

/**
 * Reuses a recently fetched Firebase ID token for explicit identity-proof
 * flows. General API authorization intentionally never consumes this cache.
 * Concurrent proof callers share one in-flight refresh promise.
 */
export async function getCachedFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  if (!forceRefresh && cached && Date.now() < cached.expiresAt) {
    return cached.token;
  }

  if (!forceRefresh && inflight) {
    return inflight;
  }

  inflight = (async () => {
    try {
      const { getFirebaseIdToken } = await loadFirebaseClient();
      const token = await getFirebaseIdToken(forceRefresh);
      if (!token) {
        cached = null;
        return null;
      }

      cached = {
        expiresAt: Date.now() + DEFAULT_TTL_MS,
        token,
      };
      return token;
    } finally {
      inflight = null;
    }
  })();

  return inflight;
}
