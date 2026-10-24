// @vitest-environment happy-dom
/**
 * The redesigned frame is light only (dark mode parked, owner 14 Oct 2026).
 * With the frame on, an admin who saved dark mode still gets a light page, and
 * their saved choice is left alone so turning the frame off brings it back.
 */
import { cleanup, render, screen } from "@testing-library/react";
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

beforeEach(() => {
  localStorage.setItem("theme", "dark");
  document.documentElement.classList.remove("dark");
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("theme > the redesigned frame", () => {
  it("given the frame on and dark saved > then the page stays light and the choice is kept", async () => {
    designMix.frame = true;
    render(
      <ThemeProvider>
        <ThemeName />
      </ThemeProvider>,
    );

    await screen.findByText("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(localStorage.getItem("theme")).toBe("dark");
  });

  it("given the frame off and dark saved > then dark mode applies as before", async () => {
    designMix.frame = false;
    render(
      <ThemeProvider>
        <ThemeName />
      </ThemeProvider>,
    );

    await screen.findByText("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });
});
