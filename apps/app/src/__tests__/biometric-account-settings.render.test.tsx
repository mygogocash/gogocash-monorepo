import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetBiometricUnlockCacheForTests } from "@mobile/auth/biometricSessionStore";
import { biometricPreferenceStorageKey } from "@mobile/auth/biometricUnlock";
import { mobileSessionStorageKey } from "@mobile/auth/session";
import { BiometricUnlockSection } from "@mobile/components/BiometricUnlockSection";
import { ToastProvider } from "@mobile/components/Toast";

const TOGGLE_LABEL = "Unlock with Face ID or fingerprint";

const session = {
  _id: "user-1",
  access_token: "access-1",
  refresh_token: "refresh-1",
};

function createFakeSecureStore({ capable = true }: { capable?: boolean } = {}) {
  const items = new Map<string, string>();
  items.set(mobileSessionStorageKey, JSON.stringify(session));
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 4,
    canUseBiometricAuthentication: vi.fn(() => capable),
    deleteItemAsync: vi.fn(async (key: string) => {
      items.delete(key);
    }),
    getItemAsync: vi.fn(async (key: string) => items.get(key) ?? null),
    items,
    setItemAsync: vi.fn(async (key: string, value: string) => {
      items.set(key, value);
    }),
  };
}

const originalFlag = process.env.EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK;

function renderSection(
  secureStore: ReturnType<typeof createFakeSecureStore> | null,
  platformOs = "ios",
) {
  // The section calls useToast() to confirm each change, so it must mount
  // inside a provider — the same seam the other account-settings render tests
  // use.
  return render(
    <ToastProvider>
      <BiometricUnlockSection
        loadSecureStore={async () => secureStore}
        platformOs={platformOs}
      />
    </ToastProvider>,
  );
}

describe("BiometricUnlockSection", () => {
  beforeEach(() => {
    resetBiometricUnlockCacheForTests();
    process.env.EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK = "1";
  });

  afterEach(() => {
    process.env.EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK = originalFlag;
  });

  it("given the rollout flag is off > then the section is absent entirely", async () => {
    delete process.env.EXPO_PUBLIC_ENABLE_BIOMETRIC_UNLOCK;

    renderSection(createFakeSecureStore());

    await waitFor(() => {
      expect(screen.queryByLabelText(TOGGLE_LABEL)).toBeNull();
    });
  });

  it("given no enrolled biometric > then the section is absent rather than disabled", async () => {
    renderSection(createFakeSecureStore({ capable: false }));

    await waitFor(() => {
      expect(screen.queryByLabelText(TOGGLE_LABEL)).toBeNull();
    });
  });

  it("given web > then the section is absent", async () => {
    renderSection(createFakeSecureStore(), "web");

    await waitFor(() => {
      expect(screen.queryByLabelText(TOGGLE_LABEL)).toBeNull();
    });
  });

  it("given no secure store at all > then the section is absent", async () => {
    renderSection(null);

    await waitFor(() => {
      expect(screen.queryByLabelText(TOGGLE_LABEL)).toBeNull();
    });
  });

  it("given a capable device > then the toggle renders off by default", async () => {
    renderSection(createFakeSecureStore());

    const toggle = await screen.findByLabelText(TOGGLE_LABEL);

    expect(toggle).toBeTruthy();
    expect((toggle as HTMLInputElement).checked).toBe(false);
  });

  it("given the preference is already stored on > then the toggle renders on", async () => {
    const secureStore = createFakeSecureStore();
    secureStore.items.set(biometricPreferenceStorageKey, "1");

    renderSection(secureStore);

    const toggle = await screen.findByLabelText(TOGGLE_LABEL);
    await waitFor(() => {
      expect((toggle as HTMLInputElement).checked).toBe(true);
    });
  });

  it("given the section renders > then the copy never promises remote revocation", async () => {
    renderSection(createFakeSecureStore());
    await screen.findByLabelText(TOGGLE_LABEL);

    // There is no customer-side session_version, so nothing here may imply a
    // server-side kill switch.
    const body = document.body.textContent ?? "";
    expect(body).not.toMatch(/sign out everywhere/i);
    expect(body).not.toMatch(/all devices/i);
    expect(body).not.toMatch(/securely erase|unrecoverable|shredded/i);
    expect(body).toMatch(/does not sign you out anywhere else/i);
  });
});
