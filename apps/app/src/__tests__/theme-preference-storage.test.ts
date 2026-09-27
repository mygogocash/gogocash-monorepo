import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  Platform: { OS: "web" },
}));

import {
  readStoredThemePreference,
  readStoredThemePreferenceSync,
  writeStoredThemePreference,
} from "@mobile/theme/themePreferenceStorage";

describe("theme preference storage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("web sync read > given stored dark > then returns dark", () => {
    const localStorageMock = {
      getItem: vi.fn(() => "dark"),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    };
    vi.stubGlobal("localStorage", localStorageMock);

    expect(readStoredThemePreferenceSync()).toBe("dark");
  });

  it("web async write > given light > then persists to localStorage and cookie", async () => {
    const localStorageMock = {
      getItem: vi.fn(),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    };
    vi.stubGlobal("localStorage", localStorageMock);
    let cookieJar = "";
    const documentMock = {};
    Object.defineProperty(documentMock, "cookie", {
      configurable: true,
      get: () => cookieJar,
      set: (value: string) => {
        cookieJar = String(value);
      },
    });
    vi.stubGlobal("document", documentMock);
    vi.stubGlobal("window", {
      location: { hostname: "app.gogocash.co", protocol: "https:" },
    });

    await writeStoredThemePreference("light");

    expect(localStorageMock.setItem).toHaveBeenCalledWith(
      "gogocash.theme.preference",
      "light"
    );
    expect(cookieJar).toContain("gogocash_theme=light");
    expect(cookieJar).toContain("Domain=.gogocash.co");
  });

  it("web sync read > given cookie preference > then prefers cookie over localStorage", () => {
    const localStorageMock = {
      getItem: vi.fn(() => "light"),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    };
    vi.stubGlobal("localStorage", localStorageMock);
    vi.stubGlobal("document", {
      cookie: "gogocash_theme=dark; other=1",
    });

    expect(readStoredThemePreferenceSync()).toBe("dark");
  });

  it("web sync read > given nothing stored > then returns null so the provider applies the light default", () => {
    vi.stubGlobal("localStorage", {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    });
    vi.stubGlobal("document", { cookie: "" });

    expect(readStoredThemePreferenceSync()).toBeNull();
  });

  it("web sync read > given an unknown stored value > then falls back to light, not system", () => {
    vi.stubGlobal("localStorage", {
      getItem: vi.fn(() => "auto"),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    });

    expect(readStoredThemePreferenceSync()).toBe("light");
  });

  it("web async read > given stored system > then returns system", async () => {
    const localStorageMock = {
      getItem: vi.fn(() => "system"),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    };
    vi.stubGlobal("localStorage", localStorageMock);

    await expect(readStoredThemePreference()).resolves.toBe("system");
  });
});
