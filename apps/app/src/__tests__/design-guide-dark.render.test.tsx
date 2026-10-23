import { createElement, type ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * Design-mix dark mode (owner, 2026-10-18). The guide kit follows Settings →
 * Appearance: words, cards and sheets take the night colours; the green band
 * and what sits on it keep the day's.
 */
// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use; night mode waits behind `guideDark`.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideDark";
});
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { GuideSegmented } from "@mobile/design/guide/GuideBlocks";
import { GuideButton } from "@mobile/design/guide/GuideControls";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE, GUIDE_DARK } from "@mobile/design/guide/guideTokens";
import { ThemePreferenceOverride, ThemeProvider } from "@mobile/theme/ThemeProvider";

/** Hex → the channel list a computed colour reports. */
const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
};
const channels = (css: string) => (css.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => String(Math.round(Number(v)))).join(",");

function inTheme(preference: "dark" | "light", child: ReactNode) {
  return render(createElement(ThemeProvider, {}, createElement(ThemePreferenceOverride, { preference }, child)));
}

/** The nearest ancestor (or the element) that paints a fill. */
function fillOf(element: HTMLElement): string {
  let at: HTMLElement | null = element;
  while (at) {
    const fill = getComputedStyle(at).backgroundColor;
    const parts = (fill.match(/[\d.]+/g) ?? []).map(Number);
    const clear = fill === "transparent" || (parts.length === 4 && parts[3] === 0);
    if (fill && parts.length >= 3 && !clear) return channels(fill);
    at = at.parentElement;
  }
  return "";
}

describe("design guide kit at night", () => {
  it("held > given dark with the piece off > still the day ink (no night words on a white page)", () => {
    const pieces = process.env.EXPO_PUBLIC_DESIGN_MIX;
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    try {
      inTheme("dark", createElement(GText, { size: 14 }, "Held"));
      expect(channels(getComputedStyle(screen.getByText("Held")).color)).toBe(rgb(GUIDE.ink));
    } finally {
      process.env.EXPO_PUBLIC_DESIGN_MIX = pieces;
    }
  });

  it("words > given dark > the default words are the night ink; given light > the day ink", () => {
    const { unmount } = inTheme("dark", createElement(GText, { size: 14 }, "Hello"));
    expect(channels(getComputedStyle(screen.getByText("Hello")).color)).toBe(rgb(GUIDE_DARK.ink));
    unmount();
    inTheme("light", createElement(GText, { size: 14 }, "Hello"));
    expect(channels(getComputedStyle(screen.getByText("Hello")).color)).toBe(rgb(GUIDE.ink));
  });

  it("sheet > given dark > the sheet is the night card, never white", () => {
    inTheme("dark", createElement(GuideSheet, { children: createElement(GText, { size: 14 }, "Body"), onClose: () => undefined, testID: "sheet", title: "Share", visible: true }));
    expect(fillOf(screen.getByText("Body"))).toBe(rgb(GUIDE_DARK.card));
  });

  it("band > given dark > a band button stays a white pill with the day's deep-green words", () => {
    inTheme("dark", createElement(GuideButton, { kind: "bandSmall", label: "Apply", onPress: () => undefined }));
    const words = screen.getByText("Apply");
    expect(channels(getComputedStyle(words).color)).toBe(rgb(GUIDE.greenText));
    expect(fillOf(words)).toBe(rgb(GUIDE.white));
  });

  it("tabs > given dark on the page > the picked tab reads in night ink", () => {
    inTheme(
      "dark",
      createElement(GuideSegmented<"a" | "b">, {
        onChange: () => undefined,
        options: [
          { label: "First", value: "a" },
          { label: "Second", value: "b" },
        ],
        value: "a",
      }),
    );
    expect(channels(getComputedStyle(screen.getByText("First")).color)).toBe(rgb(GUIDE_DARK.ink));
  });
});
