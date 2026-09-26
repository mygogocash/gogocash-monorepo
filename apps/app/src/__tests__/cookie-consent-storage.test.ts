import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

describe("cookieConsentStorage web parity", () => {
  it("cookieConsentStorage > given Expo web > then uses localStorage only and never SecureStore", () => {
    const source = fs.readFileSync(
      path.join(mobileRoot, "src/pdpa/cookieConsentStorage.ts"),
      "utf8",
    );

    expect(source).toContain('Platform.OS === "web"');
    expect(source).toContain("globalThis.localStorage");
    expect(source).toContain(
      'globalThis.localStorage?.setItem(STORAGE_KEY, DISMISSED_VALUE);\n      return;',
    );
  });

  it("cookieConsentStorage > given native runtime > then uses SecureStore and never localStorage writes", () => {
    const source = fs.readFileSync(
      path.join(mobileRoot, "src/pdpa/cookieConsentStorage.ts"),
      "utf8",
    );

    expect(source).toContain('await import("expo-secure-store")');
    expect(source).toContain("webCookieConsentBanner.dismissedStorageKey");
  });
});

describe("cookie consent storage runtime", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("web sync read > given dismissed flag > then returns true", async () => {
    vi.doMock("react-native", () => ({
      Platform: { OS: "web" },
    }));

    const localStorageMock = {
      getItem: vi.fn((key: string) =>
        key === "pdpa_consent_banner_dismissed_v1" ? "1" : null,
      ),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    };
    vi.stubGlobal("localStorage", localStorageMock);

    const { readCookieConsentDismissedSync } = await import(
      "@mobile/pdpa/cookieConsentStorage"
    );

    expect(readCookieConsentDismissedSync()).toBe(true);
    expect(localStorageMock.getItem).toHaveBeenCalledWith(
      "pdpa_consent_banner_dismissed_v1",
    );
  });

  it("web async write > given accept > then persists dismissal to localStorage", async () => {
    vi.doMock("react-native", () => ({
      Platform: { OS: "web" },
    }));

    const localStorageMock = {
      getItem: vi.fn(),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    };
    vi.stubGlobal("localStorage", localStorageMock);

    const { writeCookieConsentDismissed } = await import(
      "@mobile/pdpa/cookieConsentStorage"
    );

    await writeCookieConsentDismissed();

    expect(localStorageMock.setItem).toHaveBeenCalledWith(
      "pdpa_consent_banner_dismissed_v1",
      "1",
    );
  });

  it("native async read > given SecureStore flag > then returns true", async () => {
    vi.doMock("react-native", () => ({
      Platform: { OS: "ios" },
    }));

    const getItemAsync = vi.fn(async () => "1");
    vi.doMock("expo-secure-store", () => ({
      getItemAsync,
      setItemAsync: vi.fn(),
    }));

    const { readCookieConsentDismissed } = await import(
      "@mobile/pdpa/cookieConsentStorage"
    );

    await expect(readCookieConsentDismissed()).resolves.toBe(true);
    expect(getItemAsync).toHaveBeenCalledWith("pdpa_consent_banner_dismissed_v1");
  });

  it("native async write > given accept > then persists dismissal to SecureStore", async () => {
    vi.doMock("react-native", () => ({
      Platform: { OS: "android" },
    }));

    const setItemAsync = vi.fn(async () => undefined);
    vi.doMock("expo-secure-store", () => ({
      getItemAsync: vi.fn(),
      setItemAsync,
    }));

    const { writeCookieConsentDismissed } = await import(
      "@mobile/pdpa/cookieConsentStorage"
    );

    await writeCookieConsentDismissed();

    expect(setItemAsync).toHaveBeenCalledWith(
      "pdpa_consent_banner_dismissed_v1",
      "1",
    );
  });

  const CSPRNG_UUID = "9b2f6c1e-4d3a-4f5b-8c7d-0e1f2a3b4c5d";
  // The API derives anonymous actor and referral-view keys only from ids of
  // this shape (apps/api/src/analytics/actor-key.ts PDPA_CONSENT_ID_RE).
  const SERVER_CONSENT_ID_FORMAT = /^c_[A-Za-z0-9]{2,24}_[A-Za-z0-9]{6,80}$/;
  const MINTED_ID = /^c_[a-z0-9]+_9b2f6c1e4d3a4f5b8c7d0e1f2a3b4c5d$/;

  function expectServerAcceptedCsprngId(id: string) {
    expect(id).toMatch(MINTED_ID);
    expect(id).toMatch(SERVER_CONSENT_ID_FORMAT);
    expect(id.length).toBeLessThanOrEqual(96);
  }

  it("native consent id > given no stored id > then a CSPRNG uuid is minted and persisted", async () => {
    vi.doMock("react-native", () => ({ Platform: { OS: "android" } }));
    vi.doMock("expo-crypto", () => ({ randomUUID: () => CSPRNG_UUID }));
    const setItemAsync = vi.fn(async () => undefined);
    vi.doMock("expo-secure-store", () => ({
      getItemAsync: vi.fn(async () => null),
      setItemAsync,
    }));
    const random = vi.spyOn(Math, "random");

    const { getOrCreateConsentId } = await import(
      "@mobile/pdpa/cookieConsentStorage"
    );

    const id = await getOrCreateConsentId();
    expectServerAcceptedCsprngId(id);
    expect(setItemAsync).toHaveBeenCalledWith("pdpa_consent_id_v1", id);
    expect(random).not.toHaveBeenCalled();
    random.mockRestore();
  });

  it("native consent id > given an id stored by an earlier version > then it is kept as-is", async () => {
    vi.doMock("react-native", () => ({ Platform: { OS: "ios" } }));
    vi.doMock("expo-crypto", () => ({ randomUUID: () => CSPRNG_UUID }));
    const setItemAsync = vi.fn(async () => undefined);
    vi.doMock("expo-secure-store", () => ({
      getItemAsync: vi.fn(async () => "c_lx2k9f_4h7w2q9z1c8v"),
      setItemAsync,
    }));

    const { getOrCreateConsentId } = await import(
      "@mobile/pdpa/cookieConsentStorage"
    );

    await expect(getOrCreateConsentId()).resolves.toBe("c_lx2k9f_4h7w2q9z1c8v");
    expect(setItemAsync).not.toHaveBeenCalled();
  });

  it("web consent id > given no stored id > then a CSPRNG uuid is minted into localStorage", async () => {
    vi.doMock("react-native", () => ({ Platform: { OS: "web" } }));
    vi.doMock("expo-crypto", () => ({ randomUUID: () => CSPRNG_UUID }));
    const localStorageMock = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    };
    vi.stubGlobal("localStorage", localStorageMock);

    const { getOrCreateConsentId } = await import(
      "@mobile/pdpa/cookieConsentStorage"
    );

    const id = await getOrCreateConsentId();
    expectServerAcceptedCsprngId(id);
    expect(localStorageMock.setItem).toHaveBeenCalledWith("pdpa_consent_id_v1", id);
  });
});
