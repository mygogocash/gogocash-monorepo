import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  biometricRefreshStorageKey,
  createBiometricGatedSecureStore,
  resetBiometricUnlockCacheForTests,
  type BiometricUnlockFailure,
} from "@mobile/auth/biometricSessionStore";
import {
  createSecureSessionStore,
  mobileSessionStorageKey,
} from "@mobile/auth/session";

const session = {
  _id: "user-1",
  access_token: "access-1",
  refresh_token: "refresh-1",
};

type GatedBehaviour = {
  onGatedRead?: () => Promise<string | null>;
  onGatedWrite?: () => Promise<void>;
};

function createFakeSecureStore(behaviour: GatedBehaviour = {}) {
  const items = new Map<string, string>();
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 4,
    deleteItemAsync: vi.fn(async (key: string) => {
      items.delete(key);
    }),
    getItemAsync: vi.fn(async (key: string) => {
      if (key === biometricRefreshStorageKey && behaviour.onGatedRead) {
        return behaviour.onGatedRead();
      }
      return items.get(key) ?? null;
    }),
    items,
    setItemAsync: vi.fn(async (key: string, value: string) => {
      if (key === biometricRefreshStorageKey && behaviour.onGatedWrite) {
        await behaviour.onGatedWrite();
        return;
      }
      items.set(key, value);
    }),
  };
}

describe("biometric unlock fallback", () => {
  beforeEach(() => {
    resetBiometricUnlockCacheForTests();
  });

  it("given the customer cancels the prompt > then the session is left on the device", async () => {
    const failures: BiometricUnlockFailure[] = [];
    const secureStore = createFakeSecureStore({
      onGatedRead: () => Promise.reject(new Error("User canceled")),
    });
    secureStore.items.set(
      mobileSessionStorageKey,
      JSON.stringify({ _id: "user-1", access_token: "access-1" }),
    );
    secureStore.items.set(
      biometricRefreshStorageKey,
      JSON.stringify({ refresh_token: "refresh-1" }),
    );
    const store = createSecureSessionStore(
      createBiometricGatedSecureStore(secureStore, {
        onFailure: (failure) => failures.push(failure),
        prompt: "Unlock",
      }),
    );

    expect(await store.getSession()).toBeNull();

    expect(failures).toEqual(["cancelled"]);
    expect(secureStore.items.has(mobileSessionStorageKey)).toBe(true);
    expect(secureStore.items.has(biometricRefreshStorageKey)).toBe(true);
  });

  it("given a cancel then a successful retry > then the session restores without a re-sign-in", async () => {
    let attempt = 0;
    const secureStore = createFakeSecureStore({
      onGatedRead: async () => {
        attempt += 1;
        if (attempt === 1) {
          throw new Error("User canceled");
        }
        return JSON.stringify({ refresh_token: "refresh-1" });
      },
    });
    secureStore.items.set(
      mobileSessionStorageKey,
      JSON.stringify({ _id: "user-1", access_token: "access-1" }),
    );
    const store = createSecureSessionStore(
      createBiometricGatedSecureStore(secureStore, { prompt: "Unlock" }),
    );

    expect(await store.getSession()).toBeNull();

    expect(await store.getSession()).toEqual(session);
  });

  it("given biometrics were re-enrolled > then the stranded session is cleared, not left half-alive", async () => {
    const failures: BiometricUnlockFailure[] = [];
    // An invalidated key resolves null rather than rejecting.
    const secureStore = createFakeSecureStore({
      onGatedRead: () => Promise.resolve(null),
    });
    secureStore.items.set(
      mobileSessionStorageKey,
      JSON.stringify({ _id: "user-1", access_token: "access-1" }),
    );
    const store = createSecureSessionStore(
      createBiometricGatedSecureStore(secureStore, {
        onFailure: (failure) => failures.push(failure),
        prompt: "Unlock",
      }),
    );

    expect(await store.getSession()).toBeNull();

    expect(failures).toEqual(["invalidated"]);
    expect(secureStore.items.has(mobileSessionStorageKey)).toBe(false);
  });

  it("given the keychain refuses the gated write > then the whole session persists ungated", async () => {
    const failures: BiometricUnlockFailure[] = [];
    const secureStore = createFakeSecureStore({
      onGatedWrite: () => Promise.reject(new Error("Keychain unavailable")),
    });
    const store = createSecureSessionStore(
      createBiometricGatedSecureStore(secureStore, {
        onFailure: (failure) => failures.push(failure),
        prompt: "Unlock",
      }),
    );

    await store.setSession(session);

    expect(failures).toEqual(["unavailable"]);
    expect(secureStore.items.has(biometricRefreshStorageKey)).toBe(false);
    // Today's exact behaviour: a session missing its refresh token is stranded,
    // which is strictly worse than an ungated one.
    expect(await store.getSession()).toEqual(session);
  });

  it("given a failure sink that throws > then the unlock failure still returns cleanly", async () => {
    const secureStore = createFakeSecureStore({
      onGatedRead: () => Promise.reject(new Error("User canceled")),
    });
    secureStore.items.set(
      mobileSessionStorageKey,
      JSON.stringify({ _id: "user-1", access_token: "access-1" }),
    );
    const store = createSecureSessionStore(
      createBiometricGatedSecureStore(secureStore, {
        onFailure: () => {
          throw new Error("reporting sink is down");
        },
        prompt: "Unlock",
      }),
    );

    await expect(store.getSession()).resolves.toBeNull();
  });
});
