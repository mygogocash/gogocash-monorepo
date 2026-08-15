import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  biometricRefreshStorageKey,
  resetBiometricUnlockCacheForTests,
} from "@mobile/auth/biometricSessionStore";
import {
  biometricPreferenceStorageKey,
  disableBiometricUnlock,
  enableBiometricUnlock,
  isBiometricUnlockAvailable,
  readBiometricUnlockPreference,
} from "@mobile/auth/biometricUnlock";
import { mobileSessionStorageKey } from "@mobile/auth/session";
import { isBiometricUnlockEnabled } from "@mobile/config/featureFlags";

const session = {
  _id: "user-1",
  access_token: "access-1",
  refresh_token: "refresh-1",
};

type GatedBehaviour = {
  onGatedDelete?: () => Promise<void>;
  onGatedRead?: () => Promise<string | null>;
};

function createFakeSecureStore(behaviour: GatedBehaviour = {}) {
  const items = new Map<string, string>();
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 4,
    canUseBiometricAuthentication: vi.fn(() => true),
    deleteItemAsync: vi.fn(async (key: string) => {
      if (key === biometricRefreshStorageKey && behaviour.onGatedDelete) {
        await behaviour.onGatedDelete();
        return;
      }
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
      items.set(key, value);
    }),
  };
}

const originalFlag = process.env.EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK;

describe("biometric unlock feature flag", () => {
  afterEach(() => {
    process.env.EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK = originalFlag;
  });

  it("given the flag is unset > then the feature is off", () => {
    delete process.env.EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK;

    expect(isBiometricUnlockEnabled()).toBe(false);
  });

  it("given any value other than the literal 1 > then the feature stays off", () => {
    for (const value of ["", "0", "true", "yes", "on"]) {
      process.env.EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK = value;

      expect(isBiometricUnlockEnabled()).toBe(false);
    }
  });

  it('given the literal "1" > then the feature is on', () => {
    process.env.EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK = "1";

    expect(isBiometricUnlockEnabled()).toBe(true);
  });
});

describe("isBiometricUnlockAvailable", () => {
  afterEach(() => {
    process.env.EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK = originalFlag;
  });

  it("given the flag is off > then the feature is unavailable even on capable hardware", () => {
    delete process.env.EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK;
    const secureStore = createFakeSecureStore();

    expect(isBiometricUnlockAvailable(secureStore, "ios")).toBe(false);
  });

  it("given no enrolled biometric > then the feature is unavailable", () => {
    process.env.EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK = "1";
    const secureStore = createFakeSecureStore();
    secureStore.canUseBiometricAuthentication.mockReturnValue(false);

    expect(isBiometricUnlockAvailable(secureStore, "ios")).toBe(false);
  });

  it("given a store with no capability probe at all > then the feature is unavailable", () => {
    process.env.EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK = "1";
    const secureStore = createFakeSecureStore();

    expect(
      isBiometricUnlockAvailable(
        {
          deleteItemAsync: secureStore.deleteItemAsync,
          getItemAsync: secureStore.getItemAsync,
          setItemAsync: secureStore.setItemAsync,
        },
        "ios",
      ),
    ).toBe(false);
  });

  it("given a capability probe that throws > then the feature is unavailable", () => {
    process.env.EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK = "1";
    const secureStore = createFakeSecureStore();
    secureStore.canUseBiometricAuthentication.mockImplementation(() => {
      throw new Error("bridge unavailable");
    });

    expect(isBiometricUnlockAvailable(secureStore, "ios")).toBe(false);
  });

  it("given web > then the feature is unavailable however capable the store claims to be", () => {
    process.env.EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK = "1";

    expect(isBiometricUnlockAvailable(createFakeSecureStore(), "web")).toBe(
      false,
    );
  });

  it("given the flag on, a native platform and an enrolled biometric > then the feature is available", () => {
    process.env.EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK = "1";

    expect(isBiometricUnlockAvailable(createFakeSecureStore(), "ios")).toBe(
      true,
    );
    expect(isBiometricUnlockAvailable(createFakeSecureStore(), "android")).toBe(
      true,
    );
  });
});

describe("enable / disable lifecycle", () => {
  beforeEach(() => {
    resetBiometricUnlockCacheForTests();
    process.env.EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK = "1";
  });

  afterEach(() => {
    process.env.EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK = originalFlag;
  });

  it("given a signed-in member > then enabling splits the credential and records the preference", async () => {
    const secureStore = createFakeSecureStore();
    secureStore.items.set(mobileSessionStorageKey, JSON.stringify(session));

    const result = await enableBiometricUnlock({
      prompt: "Unlock",
      secureStore,
    });

    expect(result.ok).toBe(true);
    expect(
      JSON.parse(secureStore.items.get(mobileSessionStorageKey) ?? "null"),
    ).toEqual({ _id: "user-1", access_token: "access-1" });
    expect(secureStore.items.get(biometricRefreshStorageKey)).toBeDefined();
    expect(secureStore.items.get(biometricPreferenceStorageKey)).toBe("1");
    await expect(readBiometricUnlockPreference(secureStore)).resolves.toBe(
      true,
    );
  });

  it("given no session on the device > then enabling is refused and nothing is written", async () => {
    const secureStore = createFakeSecureStore();

    const result = await enableBiometricUnlock({
      prompt: "Unlock",
      secureStore,
    });

    expect(result).toEqual({ ok: false, reason: "no-session" });
    expect(secureStore.items.has(biometricPreferenceStorageKey)).toBe(false);
    expect(secureStore.items.has(biometricRefreshStorageKey)).toBe(false);
  });

  it("given biometrics are enabled > then disabling restores an ungated session and keeps the member signed in", async () => {
    const secureStore = createFakeSecureStore();
    secureStore.items.set(mobileSessionStorageKey, JSON.stringify(session));
    await enableBiometricUnlock({ prompt: "Unlock", secureStore });
    const clearSession = vi.fn(async () => {});

    const result = await disableBiometricUnlock({
      clearSession,
      prompt: "Unlock",
      secureStore,
    });

    expect(result).toEqual({ ok: true });
    expect(clearSession).not.toHaveBeenCalled();
    expect(secureStore.items.has(biometricRefreshStorageKey)).toBe(false);
    expect(secureStore.items.get(biometricPreferenceStorageKey)).toBe("0");
    expect(
      JSON.parse(secureStore.items.get(mobileSessionStorageKey) ?? "null"),
    ).toEqual(session);
  });

  it("given the unlock needed to disable fails > then the member is signed out rather than left gated", async () => {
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
    const clearSession = vi.fn(async () => {
      secureStore.items.delete(mobileSessionStorageKey);
    });

    const result = await disableBiometricUnlock({
      clearSession,
      prompt: "Unlock",
      secureStore,
    });

    expect(result).toEqual({ ok: false, reason: "signed-out" });
    expect(clearSession).toHaveBeenCalledTimes(1);
    // A disable request must always end with the credential unreachable.
    expect(secureStore.items.get(biometricPreferenceStorageKey)).toBe("0");
    expect(secureStore.items.has(biometricRefreshStorageKey)).toBe(false);
  });

  it("given the gated delete itself rejects > then the member is signed out rather than left gated", async () => {
    const secureStore = createFakeSecureStore({
      onGatedDelete: () => Promise.reject(new Error("Keychain refused")),
    });
    secureStore.items.set(
      mobileSessionStorageKey,
      JSON.stringify({ _id: "user-1", access_token: "access-1" }),
    );
    secureStore.items.set(
      biometricRefreshStorageKey,
      JSON.stringify({ refresh_token: "refresh-1" }),
    );
    const clearSession = vi.fn(async () => {});

    const result = await disableBiometricUnlock({
      clearSession,
      prompt: "Unlock",
      secureStore,
    });

    expect(result).toEqual({ ok: false, reason: "signed-out" });
    expect(clearSession).toHaveBeenCalledTimes(1);
    expect(secureStore.items.get(biometricPreferenceStorageKey)).toBe("0");
  });

  it("given no stored preference > then the preference reads false", async () => {
    await expect(
      readBiometricUnlockPreference(createFakeSecureStore()),
    ).resolves.toBe(false);
  });
});
