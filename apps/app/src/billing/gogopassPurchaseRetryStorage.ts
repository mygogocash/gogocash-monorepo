import { Platform } from "react-native";

export type GoGoPassPurchaseRetryStorageDriver = {
  getItem(key: string): Promise<string | null>;
  removeItem(key: string): Promise<void>;
  setItem(key: string, value: string): Promise<void>;
};

type StoredCancelledPurchaseRetry = {
  attemptId: string;
  savedAt: number;
  version: 1;
};

const STORAGE_KEY_PREFIX = "gogocash.gogopass.cancelled-retry.v1";
const RETRY_MAX_AGE_MS = 72 * 60 * 60 * 1000;
const MAX_FUTURE_CLOCK_SKEW_MS = 5 * 60 * 1000;
const PURCHASE_ATTEMPT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function hashScope(value: string): string {
  let forward = 0x811c9dc5;
  let reverse = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    forward ^= value.charCodeAt(index);
    forward = Math.imul(forward, 0x01000193);
    reverse ^= value.charCodeAt(value.length - index - 1);
    reverse = Math.imul(reverse, 0x01000193);
  }
  return `${(forward >>> 0).toString(16).padStart(8, "0")}${(reverse >>> 0)
    .toString(16)
    .padStart(8, "0")}`;
}

async function runtimeDriver(): Promise<GoGoPassPurchaseRetryStorageDriver> {
  if (Platform.OS === "web") {
    const storage = globalThis.localStorage;
    if (!storage) {
      throw new Error("GoGoPass retry storage is unavailable.");
    }
    return {
      getItem: async (key) => storage.getItem(key),
      removeItem: async (key) => storage.removeItem(key),
      setItem: async (key, value) => storage.setItem(key, value),
    };
  }

  const secureStore = await import("expo-secure-store");
  if (
    typeof secureStore.getItemAsync !== "function" ||
    typeof secureStore.deleteItemAsync !== "function" ||
    typeof secureStore.setItemAsync !== "function"
  ) {
    throw new Error("GoGoPass retry storage is unavailable.");
  }
  return {
    getItem: secureStore.getItemAsync,
    removeItem: secureStore.deleteItemAsync,
    setItem: secureStore.setItemAsync,
  };
}

function parseStoredRetry(
  raw: string | null,
  now: number,
): StoredCancelledPurchaseRetry | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<StoredCancelledPurchaseRetry>;
  if (
    candidate.version !== 1 ||
    typeof candidate.attemptId !== "string" ||
    !PURCHASE_ATTEMPT_ID.test(candidate.attemptId) ||
    typeof candidate.savedAt !== "number" ||
    !Number.isFinite(candidate.savedAt) ||
    candidate.savedAt > now + MAX_FUTURE_CLOCK_SKEW_MS ||
    now - candidate.savedAt > RETRY_MAX_AGE_MS
  ) {
    return null;
  }
  return candidate as StoredCancelledPurchaseRetry;
}

export function createGoGoPassPurchaseRetryStore(
  accountId: string | null,
  options: {
    driver?: GoGoPassPurchaseRetryStorageDriver;
    now?: () => number;
  } = {},
) {
  const normalizedAccountId = accountId?.trim();
  if (!normalizedAccountId || normalizedAccountId.length > 256) return null;

  const storageKey = `${STORAGE_KEY_PREFIX}.${hashScope(normalizedAccountId)}`;
  const now = options.now ?? Date.now;
  const resolveDriver = async () => options.driver ?? runtimeDriver();

  return {
    async clear(): Promise<void> {
      const driver = await resolveDriver();
      await driver.removeItem(storageKey);
    },

    async read(): Promise<string | null> {
      try {
        const driver = await resolveDriver();
        const raw = await driver.getItem(storageKey);
        const retry = parseStoredRetry(raw, now());
        if (!retry && raw) await driver.removeItem(storageKey);
        return retry?.attemptId ?? null;
      } catch {
        return null;
      }
    },

    async save(attemptId: string): Promise<void> {
      if (!PURCHASE_ATTEMPT_ID.test(attemptId)) {
        throw new Error("GoGoPass retry attempt must be a valid UUID v4.");
      }
      const driver = await resolveDriver();
      const value: StoredCancelledPurchaseRetry = {
        attemptId: attemptId.toLowerCase(),
        savedAt: now(),
        version: 1,
      };
      await driver.setItem(storageKey, JSON.stringify(value));
    },
  };
}
