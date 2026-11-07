// @vitest-environment happy-dom
/**
 * The browser bar takes the colour of the page behind it. Inside the
 * redesigned frame that is the ggc `page` token, in light and dark (#5705,
 * S5); the classic frame keeps its own white and gray-900 until the frame
 * piece is on. The expected values come from tokens.json, so a token change
 * that is not carried into the meta fails here.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ggcColour } from "@/redesign/testing/themeColours";

const theme = vi.hoisted(() => ({ theme: "light" as "light" | "dark" }));
vi.mock("@/context/ThemeContext", () => ({
  useTheme: () => ({
    theme: theme.theme,
    hasExplicitPreference: false,
    toggleTheme: () => {},
  }),
}));
const designMix = vi.hoisted(() => ({ frame: false }));
vi.mock("@/config/adminDesignMix", () => ({
  isAdminDesignMixOn: (piece: string) =>
    piece === "frame" ? designMix.frame : false,
}));

import ThemeColorMeta from "./ThemeColorMeta";

const metas = () =>
  Array.from(document.head.querySelectorAll('meta[name="theme-color"]'));
const barColour = () => metas()[0]?.getAttribute("content")?.toLowerCase();

beforeEach(() => {
  theme.theme = "light";
  designMix.frame = false;
  for (const el of metas()) el.remove();
});

afterEach(() => {
  cleanup();
});

describe("ThemeColorMeta", () => {
  it("given the frame on and light > then the bar is the ggc page colour", () => {
    designMix.frame = true;
    render(<ThemeColorMeta />);

    expect(barColour()).toBe(ggcColour("page", "light"));
  });

  it("given the frame on and dark > then the bar is the dark ggc page colour", () => {
    designMix.frame = true;
    theme.theme = "dark";
    render(<ThemeColorMeta />);

    expect(barColour()).toBe(ggcColour("page", "dark"));
  });

  it("given the frame on > then a theme switch updates the one meta tag", () => {
    designMix.frame = true;
    const { rerender } = render(<ThemeColorMeta />);
    theme.theme = "dark";
    rerender(<ThemeColorMeta />);

    expect(metas()).toHaveLength(1);
    expect(barColour()).toBe(ggcColour("page", "dark"));
  });

  it("given the frame off > then the classic white and gray-900 stay", () => {
    const { rerender } = render(<ThemeColorMeta />);
    expect(barColour()).toBe("#ffffff");

    theme.theme = "dark";
    rerender(<ThemeColorMeta />);
    expect(barColour()).toBe("#111827");
  });
});
