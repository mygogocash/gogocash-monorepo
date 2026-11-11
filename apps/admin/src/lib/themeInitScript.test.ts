// @vitest-environment happy-dom
/**
 * The inline theme script runs before the page draws, outside React, so a
 * throw there is uncaught and the page starts with no theme at all. A browser
 * that blocks site data throws on `localStorage` itself (#5705, S5). These
 * tests run the exact string the root layout ships.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { THEME_INIT_SCRIPT } from "./themeInitScript";

const html = () => document.documentElement;

/** What the computer's `prefers-color-scheme: dark` query answers. */
function computerPrefersDark(matches: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches })),
  );
}

let restoreStorage: (() => void) | null = null;

/**
 * Site data blocked. "access": reading `localStorage` itself throws, as Chrome
 * does; "read": the storage is there but every call on it throws.
 */
function blockStorage(how: "access" | "read" = "access") {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const refuse = () => {
    throw new DOMException("The operation is insecure.", "SecurityError");
  };
  Object.defineProperty(
    globalThis,
    "localStorage",
    how === "access"
      ? { configurable: true, get: refuse }
      : {
          configurable: true,
          value: { getItem: refuse, setItem: refuse, removeItem: refuse },
        },
  );
  restoreStorage = () => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
  };
}

function runScript() {
  new Function(THEME_INIT_SCRIPT)();
}

beforeEach(() => {
  html().classList.remove("dark");
  html().style.colorScheme = "";
  computerPrefersDark(false);
});

afterEach(() => {
  restoreStorage?.();
  restoreStorage = null;
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("theme init script", () => {
  it("given dark saved > then the page starts dark", () => {
    localStorage.setItem("theme", "dark");
    runScript();

    expect(html().classList.contains("dark")).toBe(true);
    expect(html().style.colorScheme).toBe("dark");
  });

  it("given light saved and the computer set to dark > then the saved light wins", () => {
    localStorage.setItem("theme", "light");
    computerPrefersDark(true);
    runScript();

    expect(html().classList.contains("dark")).toBe(false);
    expect(html().style.colorScheme).toBe("light");
  });

  it("given storage blocked and the computer set to dark > then it does not throw and the page starts dark", () => {
    computerPrefersDark(true);
    blockStorage();

    expect(runScript).not.toThrow();
    expect(html().classList.contains("dark")).toBe(true);
    expect(html().style.colorScheme).toBe("dark");
  });

  it("given storage blocked and the computer set to light > then the page starts light", () => {
    blockStorage();

    expect(runScript).not.toThrow();
    expect(html().classList.contains("dark")).toBe(false);
    expect(html().style.colorScheme).toBe("light");
  });

  it("given a storage read that throws > then the computer's setting decides", () => {
    computerPrefersDark(true);
    blockStorage("read");

    expect(runScript).not.toThrow();
    expect(html().classList.contains("dark")).toBe(true);
  });
});
