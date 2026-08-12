import { describe, expect, it } from "vitest";

import {
  darkColors,
  lightColors,
  type ThemeColors,
} from "@mobile/theme/colorPalettes";
import {
  resolveProfileHeroForegroundColors,
  resolveProfileStatusPillForegroundColors,
} from "@mobile/theme/profileHeroContrast";

function relativeLuminance(hex: string): number {
  const channels = [1, 3, 5]
    .map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255)
    .map((value) =>
      value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
    );

  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(foreground: string, background: string): number {
  const [lighter, darker] = [
    relativeLuminance(foreground),
    relativeLuminance(background),
  ].sort((a, b) => b - a);

  return (lighter + 0.05) / (darker + 0.05);
}

const themes = [
  {
    colors: lightColors,
    name: "light",
    surfaces: {
      badge: lightColors.white,
      copy: lightColors.primarySoft,
      // 94% white composited over #0064D6, the darkest light-banner stop.
      pill: "#F0F6FD",
      row: "#F0F6FD",
    },
  },
  {
    colors: darkColors,
    name: "dark",
    surfaces: {
      // Use the lower-contrast stop whenever the SVG uses a gradient.
      badge: "#DDF8F0",
      copy: "#376C63",
      pill: "#075044",
      row: "#2B675E",
    },
  },
] as const satisfies ReadonlyArray<{
  colors: ThemeColors;
  name: string;
  surfaces: {
    badge: string;
    copy: string;
    pill: string;
    row: string;
  };
}>;

describe.each(themes)(
  "profile hero contrast — $name theme",
  ({ colors, surfaces }) => {
    it("keeps the status label at WCAG AA text contrast", () => {
      const foregrounds = resolveProfileStatusPillForegroundColors(colors);

      expect(contrast(foregrounds.label, surfaces.pill)).toBeGreaterThanOrEqual(
        4.5,
      );
    });

    it("keeps both meaningful status markers above non-text contrast", () => {
      const foregrounds = resolveProfileStatusPillForegroundColors(colors);

      expect(
        contrast(foregrounds.freeMarker, surfaces.pill),
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrast(foregrounds.paidMarker, surfaces.pill),
      ).toBeGreaterThanOrEqual(3);
    });

    it("keeps both row text styles at WCAG AA text contrast", () => {
      const foregrounds = resolveProfileHeroForegroundColors(colors);

      expect(
        contrast(foregrounds.rowLabel, surfaces.row),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrast(foregrounds.rowValue, surfaces.row),
      ).toBeGreaterThanOrEqual(4.5);
    });

    it("keeps the meaningful badge and copy glyphs above non-text contrast", () => {
      const foregrounds = resolveProfileHeroForegroundColors(colors);

      expect(
        contrast(foregrounds.badgeIcon, surfaces.badge),
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrast(foregrounds.copyIcon, surfaces.copy),
      ).toBeGreaterThanOrEqual(3);
    });
  },
);
