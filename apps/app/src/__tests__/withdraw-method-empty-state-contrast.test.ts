import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  darkColors,
  lightColors,
  type ThemeColors,
} from "@mobile/theme/colorPalettes";
import { typography } from "@mobile/theme/tokens";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const screenSource = fs.readFileSync(
  path.resolve(testDir, "../screens/CustomerWithdrawMethodScreen.tsx"),
  "utf8",
);

function channel(value: number): number {
  const normalized = value / 255;
  return normalized <= 0.03928
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const [red, green, blue] = [1, 3, 5].map((index) =>
    Number.parseInt(hex.slice(index, index + 2), 16),
  );
  return (
    0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue)
  );
}

function contrastRatio(foreground: string, background: string): number {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort(
    (left, right) => right - left,
  );
  return (lighter + 0.05) / (darker + 0.05);
}

function emptyLineStyle(): string {
  const match = screenSource.match(/emptyLine:\s*\{([\s\S]*?)\n\s*\},/);
  expect(match).not.toBeNull();
  return match?.[1] ?? "";
}

function emptyLineColor(colors: ThemeColors): string {
  const token = emptyLineStyle().match(/color:\s*colors\.(\w+)/)?.[1];
  expect(token).toBeDefined();

  const value = colors[token as keyof ThemeColors];
  expect(typeof value).toBe("string");
  return value as string;
}

function styleColor(styleName: string, colors: ThemeColors): string {
  const style = screenSource.match(
    new RegExp(`${styleName}:\\s*\\{([\\s\\S]*?)\\n\\s*\\},`),
  )?.[1];
  expect(style).toBeDefined();
  const token = style?.match(/color:\s*colors\.(\w+)/)?.[1];
  expect(token).toBeDefined();
  const value = colors[token as keyof ThemeColors];
  expect(typeof value).toBe("string");
  return value as string;
}

describe("withdraw-method empty-state copy contrast", () => {
  it("keeps the guidance at 15px body size", () => {
    expect(emptyLineStyle()).toContain("fontSize: typography.body");
    expect(typography.body).toBe(15);
  });

  it.each([
    ["light", lightColors],
    ["dark", darkColors],
  ] as const)(
    "clears WCAG AA body-text contrast in %s mode",
    (_theme, colors) => {
      // ProfileSubPageFrame paints the sheet/card behind this copy with colors.card.
      // At 15px the normal-text threshold is 4.5:1, not the 3:1 large-text threshold.
      expect(
        contrastRatio(emptyLineColor(colors), colors.card),
      ).toBeGreaterThanOrEqual(4.5);
    },
  );

  it.each([
    ["light", lightColors],
    ["dark", darkColors],
  ] as const)(
    "keeps primary action and default-badge content readable in %s mode",
    (_theme, colors) => {
      expect(
        contrastRatio(styleColor("addButtonText", colors), colors.primary),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(styleColor("defaultBadgeText", colors), colors.primary),
      ).toBeGreaterThanOrEqual(4.5);
      expect(screenSource).toMatch(
        /<AddIcon\s+color=\{colors\.onPrimaryDark\}/,
      );
      expect(
        contrastRatio(colors.onPrimaryDark, colors.primary),
      ).toBeGreaterThanOrEqual(3);
    },
  );
});
