export const NATIVE_LINE_CLEANUP_PENDING_KEY =
  "gogocash.native-line-cleanup-pending.v1";

type SecureStoreModule = typeof import("expo-secure-store");

async function getSecureStore(): Promise<SecureStoreModule> {
  const secureStore = await import("expo-secure-store");
  if (
    typeof secureStore.getItemAsync !== "function" ||
    typeof secureStore.setItemAsync !== "function" ||
    typeof secureStore.deleteItemAsync !== "function"
  ) {
    throw new Error("SecureStore is unavailable for LINE session cleanup.");
  }
  if (
    typeof secureStore.isAvailableAsync === "function" &&
    !(await secureStore.isAvailableAsync())
  ) {
    throw new Error("SecureStore is unavailable for LINE session cleanup.");
  }
  return secureStore;
}

export async function hasPendingNativeLineCleanup(): Promise<boolean> {
  const secureStore = await getSecureStore();
  return (
    (await secureStore.getItemAsync(NATIVE_LINE_CLEANUP_PENDING_KEY)) !== null
  );
}

/** Persist before invoking LINE so process death cannot orphan its session. */
export async function markNativeLineCleanupPending(): Promise<void> {
  const secureStore = await getSecureStore();
  await secureStore.setItemAsync(NATIVE_LINE_CLEANUP_PENDING_KEY, "1");
}

/** Clear only after the LINE SDK confirms local provider logout. */
export async function clearNativeLineCleanupPending(): Promise<void> {
  const secureStore = await getSecureStore();
  await secureStore.deleteItemAsync(NATIVE_LINE_CLEANUP_PENDING_KEY);
}
