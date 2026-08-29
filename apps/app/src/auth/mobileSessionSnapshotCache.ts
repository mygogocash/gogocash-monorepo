import { Platform } from "react-native";

import { readWebSessionSync, type MobileSession } from "@mobile/auth/session";

type CacheListener = () => void;

let session: MobileSession | null = readWebSessionSync();
let hydrated = Platform.OS === "web";
const listeners = new Set<CacheListener>();

function notify(): void {
  for (const listener of [...listeners]) {
    listener();
  }
}

export function isMobileSessionSnapshotHydrated(): boolean {
  return hydrated;
}

/**
 * Last resolved session, or the web sync read when the native store has not
 * completed its first getSession yet. Native first frame is null until
 * `writeMobileSessionSnapshotCache`.
 */
export function readMobileSessionSnapshotCache(): MobileSession | null {
  if (hydrated) {
    return session;
  }
  return readWebSessionSync();
}

export function writeMobileSessionSnapshotCache(next: MobileSession | null): void {
  session = next;
  hydrated = true;
  notify();
}

export function subscribeMobileSessionSnapshotCache(listener: CacheListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetMobileSessionSnapshotCacheForTests(options?: {
  hydrated?: boolean;
}): void {
  hydrated = options?.hydrated ?? Platform.OS === "web";
  session = hydrated ? readWebSessionSync() : null;
  listeners.clear();
}
