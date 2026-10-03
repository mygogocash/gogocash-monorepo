import { Platform } from "react-native";

import type {
  MobileWalletChain,
  MobileWalletCluster,
} from "./mobileWallet.types";

/**
 * MWA `auth_token` cache, contract v0 §10.6. expo-secure-store only (Android
 * Keystore-backed): never AsyncStorage, MMKV, logs or analytics. The value
 * holds no wallet address (rule #951). SecureStore cannot list keys, so there
 * are exactly two keys per user and deletion is deterministic.
 */

export const MOBILE_WALLET_AUTH_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const KEY_PREFIX = "gogocash.solana.mwa.v0";
const CLUSTERS: readonly MobileWalletCluster[] = ["devnet", "mainnet"];
const CHAINS: readonly MobileWalletChain[] = [
  "solana:devnet",
  "solana:mainnet",
];
/** SecureStore allows [A-Za-z0-9._-]; a dot would blur the key segments. */
const USER_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export type MobileWalletSecureStore = {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void> | void;
  deleteItemAsync(key: string): Promise<void> | void;
};

export type StoredMobileWalletAuth = Readonly<{
  authToken: string;
  authorizedChain: MobileWalletChain;
  walletUriBase: string | null;
  storedAtMs: number;
}>;

export type MobileWalletTokenStore = {
  /** A fresh entry, or null. A stale or malformed entry is deleted first. */
  read(
    userId: string,
    cluster: MobileWalletCluster,
  ): Promise<StoredMobileWalletAuth | null>;
  /** Overwrites the entry with a new `stored_at_ms`. */
  write(
    userId: string,
    cluster: MobileWalletCluster,
    entry: Omit<StoredMobileWalletAuth, "storedAtMs">,
  ): Promise<void>;
  clear(userId: string, cluster: MobileWalletCluster): Promise<void>;
};

export function isMobileWalletUserId(userId: string): boolean {
  return USER_ID_PATTERN.test(userId);
}

export function mobileWalletAuthTokenKey(
  userId: string,
  cluster: MobileWalletCluster,
): string | null {
  return isMobileWalletUserId(userId)
    ? `${KEY_PREFIX}.${userId}.${cluster}`
    : null;
}

function httpsOrNull(value: unknown): string | null {
  return typeof value === "string" && value.startsWith("https://")
    ? value
    : null;
}

function parseEntry(raw: string, nowMs: number): StoredMobileWalletAuth | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const value = parsed as Record<string, unknown>;
  const storedAtMs = value.stored_at_ms;
  const walletUriBase = value.wallet_uri_base;
  if (
    value.v !== 0 ||
    typeof value.auth_token !== "string" ||
    value.auth_token.length === 0 ||
    !CHAINS.includes(value.authorized_chain as MobileWalletChain) ||
    (walletUriBase !== null && httpsOrNull(walletUriBase) === null) ||
    typeof storedAtMs !== "number" ||
    !Number.isSafeInteger(storedAtMs) ||
    storedAtMs > nowMs ||
    nowMs - storedAtMs >= MOBILE_WALLET_AUTH_TTL_MS
  ) {
    return null;
  }
  return {
    authToken: value.auth_token,
    authorizedChain: value.authorized_chain as MobileWalletChain,
    walletUriBase: walletUriBase as string | null,
    storedAtMs,
  };
}

async function loadExpoSecureStore(): Promise<MobileWalletSecureStore> {
  const secureStore = await import("expo-secure-store");
  if (
    typeof secureStore.getItemAsync !== "function" ||
    typeof secureStore.setItemAsync !== "function" ||
    typeof secureStore.deleteItemAsync !== "function"
  ) {
    throw new Error("SecureStore is unavailable for the Solana wallet token.");
  }
  return secureStore;
}

export function createMobileWalletTokenStore(
  options: {
    loadSecureStore?: () => Promise<MobileWalletSecureStore>;
    now?: () => number;
  } = {},
): MobileWalletTokenStore {
  const loadSecureStore = options.loadSecureStore ?? loadExpoSecureStore;
  const now = options.now ?? Date.now;

  return {
    async read(userId, cluster) {
      const key = mobileWalletAuthTokenKey(userId, cluster);
      if (!key) return null;
      const secureStore = await loadSecureStore();
      const raw = await secureStore.getItemAsync(key);
      if (raw === null) return null;
      const entry = parseEntry(raw, now());
      if (!entry) await secureStore.deleteItemAsync(key);
      return entry;
    },

    async write(userId, cluster, entry) {
      const key = mobileWalletAuthTokenKey(userId, cluster);
      if (!key) return;
      const secureStore = await loadSecureStore();
      // Field order is the contract's; no wallet address is ever written.
      await secureStore.setItemAsync(
        key,
        JSON.stringify({
          v: 0,
          auth_token: entry.authToken,
          authorized_chain: entry.authorizedChain,
          wallet_uri_base: httpsOrNull(entry.walletUriBase),
          stored_at_ms: now(),
        }),
      );
    },

    async clear(userId, cluster) {
      const key = mobileWalletAuthTokenKey(userId, cluster);
      if (!key) return;
      const secureStore = await loadSecureStore();
      await secureStore.deleteItemAsync(key);
    },
  };
}

/**
 * Logout and 401 teardown (§10.6 c): delete both cluster keys of the user.
 * Android only; nothing else ever writes them. A delete failure propagates so
 * `clearMobileAppSession` reports an incomplete teardown.
 */
export async function clearMobileWalletAuthTokens(
  userId: string,
  options: {
    platformOS?: string;
    loadSecureStore?: () => Promise<MobileWalletSecureStore>;
  } = {},
): Promise<void> {
  if ((options.platformOS ?? Platform.OS) !== "android") return;
  if (!isMobileWalletUserId(userId)) return;
  const store = createMobileWalletTokenStore({
    loadSecureStore: options.loadSecureStore,
  });
  for (const cluster of CLUSTERS) {
    await store.clear(userId, cluster);
  }
}
