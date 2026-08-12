export const NATIVE_FACEBOOK_CLEANUP_PENDING_KEY =
  "gogocash.native-facebook-cleanup-pending.v1";

type SecureStoreModule = typeof import("expo-secure-store");

async function getSecureStore(): Promise<SecureStoreModule> {
  const secureStore = await import("expo-secure-store");
  if (
    typeof secureStore.getItemAsync !== "function" ||
    typeof secureStore.setItemAsync !== "function" ||
    typeof secureStore.deleteItemAsync !== "function"
  ) {
    throw new Error("SecureStore is unavailable for Facebook session cleanup.");
  }
  if (
    typeof secureStore.isAvailableAsync === "function" &&
    !(await secureStore.isAvailableAsync())
  ) {
    throw new Error("SecureStore is unavailable for Facebook session cleanup.");
  }
  return secureStore;
}

/**
 * Returns whether a Meta session may need cleanup. Any stored value is treated
 * as pending so a future marker-version change cannot accidentally skip it.
 */
export async function hasPendingNativeFacebookCleanup(): Promise<boolean> {
  const secureStore = await getSecureStore();
  return (
    (await secureStore.getItemAsync(NATIVE_FACEBOOK_CLEANUP_PENDING_KEY)) !==
    null
  );
}

/** Persist before invoking Meta so process death cannot orphan its session. */
export async function markNativeFacebookCleanupPending(): Promise<void> {
  const secureStore = await getSecureStore();
  await secureStore.setItemAsync(NATIVE_FACEBOOK_CLEANUP_PENDING_KEY, "1");
}

/** Clear only after Meta confirms local provider logout. */
export async function clearNativeFacebookCleanupPending(): Promise<void> {
  const secureStore = await getSecureStore();
  await secureStore.deleteItemAsync(NATIVE_FACEBOOK_CLEANUP_PENDING_KEY);
}
