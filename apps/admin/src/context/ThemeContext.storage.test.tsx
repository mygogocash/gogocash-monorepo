// @vitest-environment happy-dom
/**
 * A browser that blocks site data throws on `localStorage` itself. The theme
 * must still load, follow the computer's setting, and switch for the visit
 * (#5705, S5). Before the fix, the first read threw inside the provider's
 * effect and took the whole admin down. A choice that was saved stays put
 * when the computer's setting changes.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@mui/material/styles", () => ({
  ThemeProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));
vi.mock("@/lib/adminMuiTheme", () => ({
  createAdminMuiTheme: (mode: string) => ({ mode }),
}));

import { ThemeProvider, useTheme } from "./ThemeContext";

function ThemeProbe() {
  const { theme, hasExplicitPreference, toggleTheme, setTheme } = useTheme();
  return (
    <>
      <span data-testid="theme">{theme}</span>
      <span data-testid="explicit">{String(hasExplicitPreference)}</span>
      <button type="button" onClick={toggleTheme}>
        Switch theme
      </button>
      <button type="button" onClick={() => setTheme("light")}>
        Choose light
      </button>
      <button type="button" onClick={() => setTheme("dark")}>
        Choose dark
      </button>
    </>
  );
}

/** What the computer's `prefers-color-scheme: dark` query answers. */
function computerPrefersDark(matches: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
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

const html = () => document.documentElement;

/** ThemeProvider writes color-scheme on <html> once it has read the choice. */
const choiceApplied = () =>
  waitFor(() => expect(html().style.colorScheme).not.toBe(""));

beforeEach(() => {
  html().classList.remove("dark");
  html().style.colorScheme = "";
  computerPrefersDark(false);
});

afterEach(() => {
  cleanup();
  restoreStorage?.();
  restoreStorage = null;
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("theme > storage blocked", () => {
  it("given the computer set to dark > then the admin loads dark with no saved choice", async () => {
    computerPrefersDark(true);
    blockStorage();
    render(
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>,
    );

    await choiceApplied();
    expect(screen.getByTestId("theme").textContent).toBe("dark");
    expect(screen.getByTestId("explicit").textContent).toBe("false");
    expect(html().classList.contains("dark")).toBe(true);
  });

  it("given the computer set to light > then the switch still changes the theme for this visit", async () => {
    blockStorage();
    render(
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>,
    );
    await choiceApplied();
    expect(screen.getByTestId("theme").textContent).toBe("light");

    fireEvent.click(screen.getByRole("button", { name: "Switch theme" }));

    await screen.findByText("dark");
    expect(html().classList.contains("dark")).toBe(true);
  });

  it("given a storage read that throws > then the computer's setting decides", async () => {
    computerPrefersDark(true);
    blockStorage("read");
    render(
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>,
    );

    await choiceApplied();
    expect(screen.getByTestId("theme").textContent).toBe("dark");
  });
});

/**
 * A computer whose setting can change mid-visit: `turnDark()` flips the query
 * and fires the change listeners the provider added.
 */
function changingComputer() {
  const media = { matches: false, listeners: new Set<() => void>() };
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      get matches() {
        return media.matches;
      },
      addEventListener: (_type: string, listener: () => void) =>
        media.listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) =>
        media.listeners.delete(listener),
    })),
  );
  return {
    turnDark: () =>
      act(() => {
        media.matches = true;
        for (const listener of media.listeners) listener();
      }),
  };
}

describe("theme > saved choice", () => {
  it("given Light saved and the computer turning dark > then the admin stays light and the choice stays explicit", async () => {
    // Round 1 L1: a saved choice never follows the computer.
    const computer = changingComputer();
    localStorage.setItem("theme", "light");
    render(
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>,
    );
    await choiceApplied();
    expect(screen.getByTestId("theme").textContent).toBe("light");
    expect(screen.getByTestId("explicit").textContent).toBe("true");

    computer.turnDark();

    expect(screen.getByTestId("theme").textContent).toBe("light");
    expect(screen.getByTestId("explicit").textContent).toBe("true");
    expect(html().classList.contains("dark")).toBe(false);
  });

  it("given nothing saved and the computer turning dark > then the admin follows it", async () => {
    // The same change with no saved choice, so the test above cannot pass
    // only because the change never reaches the provider.
    const computer = changingComputer();
    render(
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>,
    );
    await choiceApplied();
    expect(screen.getByTestId("theme").textContent).toBe("light");

    computer.turnDark();

    expect(screen.getByTestId("theme").textContent).toBe("dark");
    expect(screen.getByTestId("explicit").textContent).toBe("false");
    await waitFor(() => expect(html().classList.contains("dark")).toBe(true));
  });
});

describe("theme > setTheme (#5705 S5b review M2)", () => {
  it("given nothing saved and Light chosen while the page is already light > then Light is saved as a choice and the computer turning dark leaves it light", async () => {
    // Account settings' Appearance pins the mode it shows. Before, it wrote
    // storage behind the provider's back, so the page still followed the
    // computer while the saved choice said Light.
    const computer = changingComputer();
    render(
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>,
    );
    await choiceApplied();
    expect(screen.getByTestId("explicit").textContent).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "Choose light" }));

    expect(localStorage.getItem("theme")).toBe("light");
    expect(screen.getByTestId("explicit").textContent).toBe("true");
    computer.turnDark();
    expect(screen.getByTestId("theme").textContent).toBe("light");
    expect(html().classList.contains("dark")).toBe(false);
  });

  it("given light and Dark chosen twice > then the page is dark and stays dark: setTheme sets, it never flips", async () => {
    render(
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>,
    );
    await choiceApplied();

    fireEvent.click(screen.getByRole("button", { name: "Choose dark" }));
    fireEvent.click(screen.getByRole("button", { name: "Choose dark" }));

    expect(screen.getByTestId("theme").textContent).toBe("dark");
    expect(localStorage.getItem("theme")).toBe("dark");
    await waitFor(() => expect(html().classList.contains("dark")).toBe(true));
  });

  it("given storage blocked > then setTheme still changes the theme for this visit", async () => {
    blockStorage();
    render(
      <ThemeProvider>
        <ThemeProbe />
      </ThemeProvider>,
    );
    await choiceApplied();

    fireEvent.click(screen.getByRole("button", { name: "Choose dark" }));

    expect(screen.getByTestId("theme").textContent).toBe("dark");
    expect(screen.getByTestId("explicit").textContent).toBe("true");
  });
});
