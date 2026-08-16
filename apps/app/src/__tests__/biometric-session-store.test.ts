import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  biometricKeychainService,
  biometricRefreshStorageKey,
  createBiometricGatedSecureStore,
  resetBiometricUnlockCacheForTests,
} from "@mobile/auth/biometricSessionStore";
import {
  createSecureSessionStore,
  mobileSessionStorageKey,
} from "@mobile/auth/session";

const WHEN_UNLOCKED_THIS_DEVICE_ONLY = 4;

type StoredItems = Map<string, string>;

type SecureStoreOptions = {
  keychainAccessible?: number;
  keychainService?: string;
  requireAuthentication?: boolean;
};

function createFakeSecureStore(initial: StoredItems = new Map()) {
  const items = new Map(initial);
  // The options parameter is declared so the recorded call tuples carry it —
  // asserting the ACL is the point of half this file.
  const setItemAsync = vi.fn(
    async (key: string, value: string, _options?: SecureStoreOptions) => {
      items.set(key, value);
    },
  );
  const getItemAsync = vi.fn(
    async (key: string, _options?: SecureStoreOptions) =>
      items.get(key) ?? null,
  );
  const deleteItemAsync = vi.fn(
    async (key: string, _options?: SecureStoreOptions) => {
      items.delete(key);
    },
  );
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    deleteItemAsync,
    getItemAsync,
    items,
    setItemAsync,
  };
}

const session = {
  _id: "user-1",
  access_token: "access-1",
  refresh_token: "refresh-1",
};

describe("createBiometricGatedSecureStore", () => {
  beforeEach(() => {
    resetBiometricUnlockCacheForTests();
  });

  it("given a session write > then the refresh token lands only in the gated item", async () => {
    const secureStore = createFakeSecureStore();
    const store = createSecureSessionStore(
      createBiometricGatedSecureStore(secureStore, { prompt: "Unlock" }),
    );

    await store.setSession(session);

    const ungated = JSON.parse(
      secureStore.items.get(mobileSessionStorageKey) ?? "null",
    );
    expect(ungated).toEqual({ _id: "user-1", access_token: "access-1" });
    expect(ungated.refresh_token).toBeUndefined();
    expect(
      JSON.parse(secureStore.items.get(biometricRefreshStorageKey) ?? "null"),
    ).toEqual({ refresh_token: "refresh-1" });
  });

  it("given a session write > then the gated item carries the biometric ACL and the ungated item does not", async () => {
    const secureStore = createFakeSecureStore();
    const store = createSecureSessionStore(
      createBiometricGatedSecureStore(secureStore, { prompt: "Unlock" }),
    );

    await store.setSession(session);

    const gatedWrite = secureStore.setItemAsync.mock.calls.find(
      ([key]) => key === biometricRefreshStorageKey,
    );
    expect(gatedWrite?.[2]).toMatchObject({
      keychainAccessible: WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      keychainService: biometricKeychainService,
      requireAuthentication: true,
    });

    const ungatedWrite = secureStore.setItemAsync.mock.calls.find(
      ([key]) => key === mobileSessionStorageKey,
    );
    expect(ungatedWrite?.[2]?.requireAuthentication).toBeUndefined();
  });

  it("given a stored split session > then reading it rejoins the refresh token", async () => {
    const secureStore = createFakeSecureStore();
    const store = createSecureSessionStore(
      createBiometricGatedSecureStore(secureStore, { prompt: "Unlock" }),
    );
    await store.setSession(session);
    resetBiometricUnlockCacheForTests();

    expect(await store.getSession()).toEqual(session);
  });

  it("given a first unlock already happened > then later reads never touch the gated item again", async () => {
    const secureStore = createFakeSecureStore();
    const store = createSecureSessionStore(
      createBiometricGatedSecureStore(secureStore, { prompt: "Unlock" }),
    );
    await store.setSession(session);
    resetBiometricUnlockCacheForTests();

    await store.getSession();
    const gatedReadsAfterUnlock = secureStore.getItemAsync.mock.calls.filter(
      ([key]) => key === biometricRefreshStorageKey,
    ).length;
    await store.getSession();
    await store.getSession();

    expect(
      secureStore.getItemAsync.mock.calls.filter(
        ([key]) => key === biometricRefreshStorageKey,
      ).length,
    ).toBe(gatedReadsAfterUnlock);
  });

  it("given no stored session > then the gated item is never read", async () => {
    const secureStore = createFakeSecureStore();
    const store = createSecureSessionStore(
      createBiometricGatedSecureStore(secureStore, { prompt: "Unlock" }),
    );

    expect(await store.getSession()).toBeNull();
    expect(
      secureStore.getItemAsync.mock.calls.filter(
        ([key]) => key === biometricRefreshStorageKey,
      ),
    ).toHaveLength(0);
  });

  it("given a gated write > then the stale item is deleted first so the platform treats it as a create", async () => {
    const secureStore = createFakeSecureStore();
    const store = createSecureSessionStore(
      createBiometricGatedSecureStore(secureStore, { prompt: "Unlock" }),
    );

    await store.setSession(session);

    const gatedSetIndex = secureStore.setItemAsync.mock.calls.findIndex(
      ([key]) => key === biometricRefreshStorageKey,
    );
    const gatedDeleteIndex = secureStore.deleteItemAsync.mock.calls.findIndex(
      ([key]) => key === biometricRefreshStorageKey,
    );
    expect(gatedDeleteIndex).toBeGreaterThanOrEqual(0);
    expect(
      secureStore.deleteItemAsync.mock.invocationCallOrder[gatedDeleteIndex],
    ).toBeLessThan(
      secureStore.setItemAsync.mock.invocationCallOrder[gatedSetIndex],
    );
  });

  it("given a session teardown > then both items are deleted", async () => {
    const secureStore = createFakeSecureStore();
    const store = createSecureSessionStore(
      createBiometricGatedSecureStore(secureStore, { prompt: "Unlock" }),
    );
    await store.setSession(session);

    await store.clearSession();

    expect(secureStore.items.has(mobileSessionStorageKey)).toBe(false);
    expect(secureStore.items.has(biometricRefreshStorageKey)).toBe(false);
  });
});
