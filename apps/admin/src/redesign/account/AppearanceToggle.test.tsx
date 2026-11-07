// @vitest-environment happy-dom
/**
 * Account settings' Light / Dark shows the page's own theme. With site data
 * blocked, reading `localStorage` throws; after a switch the admin has an
 * explicit choice it could not save, and the toggle must show the page's
 * theme rather than take Account settings down (#5705, S5). A press goes
 * through ThemeContext's `setTheme`, so the frame's rail switch and this
 * control never hold two answers (#5705 S5b review M2).
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const theme = vi.hoisted(() => ({
  theme: "dark" as "light" | "dark",
  hasExplicitPreference: true,
  toggleTheme: vi.fn(),
  setTheme: vi.fn(),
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
  theme.setTheme.mockReset();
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

  it("given a saved Light the page no longer shows (another tab moved it) > then the page's own theme is selected", () => {
    localStorage.setItem("theme", "light");
    theme.theme = "dark";
    render(<AppearanceToggle />);

    expect(
      screen.getByRole("radio", { name: "Dark" }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      screen.getByRole("radio", { name: "Light" }).getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("given dark and a press on Light > then ThemeContext is set to light, never toggled", () => {
    render(<AppearanceToggle />);
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));

    expect(theme.setTheme).toHaveBeenCalledTimes(1);
    expect(theme.setTheme).toHaveBeenCalledWith("light");
    expect(theme.toggleTheme).not.toHaveBeenCalled();
  });

  it("given a saved Dark and a press on Dark > then nothing changes", () => {
    render(<AppearanceToggle />);
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));

    expect(theme.setTheme).not.toHaveBeenCalled();
    expect(theme.toggleTheme).not.toHaveBeenCalled();
  });

  it("given nothing saved and a dark computer, so the page is dark > then Dark is selected, not Light (review round 2 L1)", () => {
    theme.theme = "dark";
    theme.hasExplicitPreference = false;
    render(<AppearanceToggle />);

    expect(
      screen.getByRole("radio", { name: "Dark" }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      screen.getByRole("radio", { name: "Light" }).getAttribute("aria-checked"),
    ).toBe("false");
    expect(
      screen.getByRole("radio", { name: "Dark" }).getAttribute("tabindex"),
    ).toBe("0");
  });

  it.each([
    ["light", "ArrowRight", "dark"],
    ["light", "ArrowDown", "dark"],
    ["light", "ArrowLeft", "dark"],
    ["light", "ArrowUp", "dark"],
    ["light", "End", "dark"],
    ["dark", "ArrowRight", "light"],
    ["dark", "ArrowDown", "light"],
    ["dark", "ArrowLeft", "light"],
    ["dark", "ArrowUp", "light"],
    ["dark", "Home", "light"],
  ] as const)(
    "given %s and %s on the group > then focus and the choice move to %s, as a radio group's keys do (review round 3 L4)",
    (from, key, to) => {
      theme.theme = from;
      render(<AppearanceToggle />);
      const name = (mode: "light" | "dark") =>
        mode === "light" ? "Light" : "Dark";
      const start = screen.getByRole("radio", { name: name(from) });
      expect(start.getAttribute("tabindex")).toBe("0");
      start.focus();
      const event = fireEvent.keyDown(start, { key });

      expect(theme.setTheme).toHaveBeenCalledTimes(1);
      expect(theme.setTheme).toHaveBeenCalledWith(to);
      expect(theme.toggleTheme).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(
        screen.getByRole("radio", { name: name(to) }),
      );
      // The key moves the choice, never the page underneath.
      expect(event).toBe(false);
    },
  );

  it.each([
    ["light", "Home"],
    ["dark", "End"],
  ] as const)(
    "given a saved %s and %s, the mode already chosen > then nothing changes and focus stays put",
    (from, key) => {
      theme.theme = from;
      render(<AppearanceToggle />);
      const start = screen.getByRole("radio", {
        name: from === "light" ? "Light" : "Dark",
      });
      start.focus();
      fireEvent.keyDown(start, { key });

      expect(theme.setTheme).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(start);
    },
  );

  it("given another key on the group (Tab, Enter, a letter) > then the group leaves it alone", () => {
    theme.theme = "light";
    render(<AppearanceToggle />);
    const start = screen.getByRole("radio", { name: "Light" });
    start.focus();
    for (const key of ["Tab", "Enter", "a"]) {
      expect(fireEvent.keyDown(start, { key }), key).toBe(true);
    }
    expect(theme.setTheme).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(start);
  });

  it("given nothing saved, the page light as the computer is, and a press on Light > then Light is saved as a choice through ThemeContext", () => {
    theme.theme = "light";
    theme.hasExplicitPreference = false;
    render(<AppearanceToggle />);
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));

    expect(theme.setTheme).toHaveBeenCalledTimes(1);
    expect(theme.setTheme).toHaveBeenCalledWith("light");
    expect(theme.toggleTheme).not.toHaveBeenCalled();
  });
});
