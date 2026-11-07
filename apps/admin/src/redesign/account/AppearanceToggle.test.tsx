// @vitest-environment happy-dom
/**
 * Account settings' Light / Dark reads the saved choice. With site data
 * blocked, reading `localStorage` throws; after a switch the admin has an
 * explicit choice it could not save, and the toggle must show the page's
 * theme rather than take Account settings down (#5705, S5).
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const theme = vi.hoisted(() => ({
  theme: "dark" as "light" | "dark",
  hasExplicitPreference: true,
  toggleTheme: vi.fn(),
}));
vi.mock("@/context/ThemeContext", () => ({
  useTheme: () => theme,
}));

import AppearanceToggle from "./AppearanceToggle";

let restoreStorage: (() => void) | null = null;

/** Site data blocked: reading `localStorage` throws, as Chrome does. */
function blockStorage() {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw new DOMException("The operation is insecure.", "SecurityError");
    },
  });
  restoreStorage = () => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
  };
}

beforeEach(() => {
  theme.theme = "dark";
  theme.hasExplicitPreference = true;
  theme.toggleTheme.mockReset();
});

afterEach(() => {
  cleanup();
  restoreStorage?.();
  restoreStorage = null;
  localStorage.clear();
});

describe("AppearanceToggle", () => {
  it("given a saved choice > then that choice is selected", () => {
    localStorage.setItem("theme", "light");
    theme.theme = "light";
    render(<AppearanceToggle />);

    expect(
      screen.getByRole("radio", { name: "Light" }).getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("given storage blocked after a switch to dark > then Dark is selected and nothing throws", () => {
    blockStorage();
    render(<AppearanceToggle />);

    expect(
      screen.getByRole("radio", { name: "Dark" }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      screen.getByRole("radio", { name: "Light" }).getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("given storage blocked after a switch to light > then Light is selected", () => {
    theme.theme = "light";
    blockStorage();
    render(<AppearanceToggle />);

    expect(
      screen.getByRole("radio", { name: "Light" }).getAttribute("aria-checked"),
    ).toBe("true");
  });
});
