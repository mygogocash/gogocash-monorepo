import { describe, expect, it, vi } from "vitest";

import {
  MOBILE_WALLET_AUTH_TTL_MS,
  clearMobileWalletAuthTokens,
  createMobileWalletTokenStore,
  mobileWalletAuthTokenKey,
  type MobileWalletSecureStore,
} from "./mobileWallet.tokenStore";

/*
 * Contract v0 §10.6: expo-secure-store key
 * gogocash.solana.mwa.v0.<user_id>.<cluster>, a fixed JSON value holding no
 * wallet address, a 30-day TTL, deleted on read when stale.
 */

const USER = "64b000000000000000000001";
const NOW = Date.UTC(2026, 9, 2, 3, 4, 5);

function memorySecureStore(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const store: MobileWalletSecureStore = {
    getItemAsync: vi.fn(async (key: string) => values.get(key) ?? null),
    setItemAsync: vi.fn(async (key: string, value: string) => {
      values.set(key, value);
    }),
    deleteItemAsync: vi.fn(async (key: string) => {
      values.delete(key);
    }),
  };
  return { store, values };
}

function setup(initial: Record<string, string> = {}, now = NOW) {
  const memory = memorySecureStore(initial);
  const tokenStore = createMobileWalletTokenStore({
    loadSecureStore: async () => memory.store,
    now: () => now,
  });
  return { ...memory, tokenStore };
}

const devnetKey = `gogocash.solana.mwa.v0.${USER}.devnet`;

function storedValue(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    v: 0,
    auth_token: "token-1",
    authorized_chain: "solana:devnet",
    wallet_uri_base: "https://wallet.example",
    stored_at_ms: NOW,
    ...overrides,
  });
}

describe("MWA auth_token key", () => {
  it("is gogocash.solana.mwa.v0.<user_id>.<cluster> with only SecureStore-safe characters", () => {
    expect(mobileWalletAuthTokenKey(USER, "devnet")).toBe(devnetKey);
    expect(mobileWalletAuthTokenKey(USER, "mainnet")).toBe(
      `gogocash.solana.mwa.v0.${USER}.mainnet`,
    );
  });

  it("refuses ids that would break the key charset or its segments", () => {
    for (const bad of ["", " ", "jwt-sub:abc", "a.b", "a/b", "x".repeat(129)]) {
      expect(mobileWalletAuthTokenKey(bad, "devnet")).toBeNull();
    }
  });
});

describe("MWA auth_token store", () => {
  it("writes the contract JSON value in field order, without any wallet address", async () => {
    const { tokenStore, values } = setup();
    await tokenStore.write(USER, "devnet", {
      authToken: "token-1",
      authorizedChain: "solana:devnet",
      walletUriBase: "https://wallet.example",
    });
    expect(values.get(devnetKey)).toBe(
      '{"v":0,"auth_token":"token-1","authorized_chain":"solana:devnet","wallet_uri_base":"https://wallet.example","stored_at_ms":' +
        NOW +
        "}",
    );
    expect(values.get(devnetKey)).not.toMatch(/address/i);
  });

  it("keeps wallet_uri_base only when it starts with https://", async () => {
    const { tokenStore, values } = setup();
    await tokenStore.write(USER, "devnet", {
      authToken: "token-1",
      authorizedChain: "solana:mainnet",
      walletUriBase: "http://wallet.example",
    });
    expect(JSON.parse(values.get(devnetKey) ?? "{}")).toMatchObject({
      authorized_chain: "solana:mainnet",
      wallet_uri_base: null,
    });
  });

  it("reads a fresh entry back as plain values", async () => {
    const { tokenStore } = setup({ [devnetKey]: storedValue() });
    await expect(tokenStore.read(USER, "devnet")).resolves.toEqual({
      authToken: "token-1",
      authorizedChain: "solana:devnet",
      walletUriBase: "https://wallet.example",
      storedAtMs: NOW,
    });
  });

  it("keeps an entry one millisecond short of 30 days", async () => {
    const { tokenStore } = setup(
      { [devnetKey]: storedValue() },
      NOW + MOBILE_WALLET_AUTH_TTL_MS - 1,
    );
    await expect(tokenStore.read(USER, "devnet")).resolves.not.toBeNull();
  });

  it("deletes an entry at 30 days on read and treats it as absent", async () => {
    expect(MOBILE_WALLET_AUTH_TTL_MS).toBe(30 * 24 * 60 * 60 * 1000);
    const { tokenStore, values, store } = setup(
      { [devnetKey]: storedValue() },
      NOW + MOBILE_WALLET_AUTH_TTL_MS,
    );
    await expect(tokenStore.read(USER, "devnet")).resolves.toBeNull();
    expect(store.deleteItemAsync).toHaveBeenCalledWith(devnetKey);
    expect(values.has(devnetKey)).toBe(false);
  });

  it.each([
    ["not json", "{"],
    ["wrong version", storedValue({ v: 1 })],
    ["empty token", storedValue({ auth_token: "" })],
    ["unknown chain", storedValue({ authorized_chain: "solana:testnet" })],
    ["non-https wallet base", storedValue({ wallet_uri_base: "intent://x" })],
    ["fractional timestamp", storedValue({ stored_at_ms: 1.5 })],
    ["future timestamp", storedValue({ stored_at_ms: NOW + 1 })],
  ])(
    "deletes a malformed entry (%s) and treats it as absent",
    async (_label, raw) => {
      const { tokenStore, values } = setup({ [devnetKey]: raw });
      await expect(tokenStore.read(USER, "devnet")).resolves.toBeNull();
      expect(values.has(devnetKey)).toBe(false);
    },
  );

  it("scopes entries to the user and the cluster", async () => {
    const { tokenStore } = setup({ [devnetKey]: storedValue() });
    await expect(tokenStore.read(USER, "mainnet")).resolves.toBeNull();
    await expect(
      tokenStore.read("64b000000000000000000002", "devnet"),
    ).resolves.toBeNull();
  });

  it("clear deletes only the one user and cluster entry", async () => {
    const mainnetKey = `gogocash.solana.mwa.v0.${USER}.mainnet`;
    const { tokenStore, values } = setup({
      [devnetKey]: storedValue(),
      [mainnetKey]: storedValue(),
    });
    await tokenStore.clear(USER, "devnet");
    expect(values.has(devnetKey)).toBe(false);
    expect(values.has(mainnetKey)).toBe(true);
  });
});

describe("logout teardown helper", () => {
  it("deletes both cluster keys of the user on Android", async () => {
    const mainnetKey = `gogocash.solana.mwa.v0.${USER}.mainnet`;
    const memory = memorySecureStore({
      [devnetKey]: storedValue(),
      [mainnetKey]: storedValue(),
      unrelated: "keep",
    });
    await clearMobileWalletAuthTokens(USER, {
      platformOS: "android",
      loadSecureStore: async () => memory.store,
    });
    expect([...memory.values.keys()]).toEqual(["unrelated"]);
  });

  it.each(["ios", "web"])(
    "never touches SecureStore on %s",
    async (platformOS) => {
      const loadSecureStore = vi.fn();
      await clearMobileWalletAuthTokens(USER, { platformOS, loadSecureStore });
      expect(loadSecureStore).not.toHaveBeenCalled();
    },
  );

  it("skips an id that cannot form a key", async () => {
    const loadSecureStore = vi.fn();
    await clearMobileWalletAuthTokens("jwt-sub:abc", {
      platformOS: "android",
      loadSecureStore,
    });
    expect(loadSecureStore).not.toHaveBeenCalled();
  });

  it("propagates a delete failure so the teardown reports it", async () => {
    const memory = memorySecureStore();
    vi.mocked(memory.store.deleteItemAsync).mockRejectedValueOnce(
      new Error("keystore"),
    );
    await expect(
      clearMobileWalletAuthTokens(USER, {
        platformOS: "android",
        loadSecureStore: async () => memory.store,
      }),
    ).rejects.toThrow("keystore");
  });
});
