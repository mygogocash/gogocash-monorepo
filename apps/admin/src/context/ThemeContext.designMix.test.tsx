// @vitest-environment happy-dom
/**
 * The redesigned frame follows the admin's light or dark choice, as the
 * classic frame does (D2, #4348; #4358). The saved choice wins; with nothing
 * saved, the computer's setting decides; and the choice survives a reload.
 * Until D2 the frame held the page light whatever was saved.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const designMix = { frame: false };
vi.mock("@/config/adminDesignMix", () => ({
  isAdminDesignMixOn: (piece: string) =>
    piece === "frame" ? designMix.frame : false,
}));
vi.mock("@mui/material/styles", () => ({
  ThemeProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));
vi.mock("@/lib/adminMuiTheme", () => ({
  createAdminMuiTheme: (mode: string) => ({ mode }),
}));

import { ThemeProvider, useTheme } from "./ThemeContext";

function ThemeName() {
  return <span data-testid="theme">{useTheme().theme}</span>;
}

function ThemeSwitch() {
  const { toggleTheme } = useTheme();
  return (
    <button type="button" onClick={toggleTheme}>
      Switch theme
    </button>
  );
}

function renderTheme() {
  return render(
    <ThemeProvider>
      <ThemeName />
      <ThemeSwitch />
    </ThemeProvider>,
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

const html = () => document.documentElement;

/** ThemeProvider writes color-scheme on <html> once it has read the choice. */
const choiceApplied = () =>
  waitFor(() => expect(html().style.colorScheme).not.toBe(""));

beforeEach(() => {
  localStorage.setItem("theme", "dark");
  html().classList.remove("dark");
  html().style.colorScheme = "";
  computerPrefersDark(false);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("theme > the redesigned frame", () => {
  it("given the frame on and dark saved > then the page turns dark and the choice is kept", async () => {
    designMix.frame = true;
    renderTheme();

    await screen.findByText("dark");
    expect(html().classList.contains("dark")).toBe(true);
    expect(html().style.colorScheme).toBe("dark");
    expect(localStorage.getItem("theme")).toBe("dark");
  });

  it("given the frame on, nothing saved and the computer set to dark > then the page turns dark", async () => {
    designMix.frame = true;
    localStorage.removeItem("theme");
    computerPrefersDark(true);
    renderTheme();

    await screen.findByText("dark");
    expect(html().classList.contains("dark")).toBe(true);
  });

  it("given the frame on, light saved and the computer set to dark > then the saved light wins", async () => {
    designMix.frame = true;
    localStorage.setItem("theme", "light");
    computerPrefersDark(true);
    renderTheme();

    await choiceApplied();
    expect(screen.getByTestId("theme").textContent).toBe("light");
    expect(html().classList.contains("dark")).toBe(false);
  });

  it("given the frame on > then the switch's choice is saved and survives a reload", async () => {
    designMix.frame = true;
    localStorage.removeItem("theme");
    renderTheme();
    await choiceApplied();
    expect(screen.getByTestId("theme").textContent).toBe("light");

    fireEvent.click(screen.getByRole("button", { name: "Switch theme" }));
    await screen.findByText("dark");
    expect(localStorage.getItem("theme")).toBe("dark");

    // A reload: the page goes away and the provider starts again from storage.
    cleanup();
    html().classList.remove("dark");
    html().style.colorScheme = "";
    renderTheme();
    await screen.findByText("dark");
    expect(html().classList.contains("dark")).toBe(true);
  });

  it("given the frame off and dark saved > then dark mode applies as before", async () => {
    designMix.frame = false;
    renderTheme();

    await screen.findByText("dark");
    expect(html().classList.contains("dark")).toBe(true);
  });
});
