import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  darkColors,
  lightColors,
  pickThemed,
} from "@mobile/theme/colorPalettes";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const quest = readFileSync(
  resolve(root, "screens/CustomerQuestScreen.tsx"),
  "utf8",
);
const wallet = readFileSync(
  resolve(root, "screens/CustomerWalletScreen.tsx"),
  "utf8",
);
const tabs = readFileSync(
  resolve(root, "components/CustomerSectionTabs.tsx"),
  "utf8",
);

function styleBlock(key: string): string {
  const match = tabs.match(
    new RegExp(`\\n\\s*${key}:\\s*\\{([\\s\\S]*?)\\n\\s*\\},`, "m"),
  );
  if (!match) throw new Error(`style "${key}" not found`);
  return match[1];
}

describe("Quest reuses the Wallet section-tab language", () => {
  it("renders both screens through one shared tab component", () => {
    expect(quest).toContain("<CustomerSectionTabs");
    expect(wallet).toContain("<CustomerSectionTabs");
  });

  it("matches the Wallet reference: equal folder tabs over one baseline", () => {
    expect(styleBlock("tabStrip")).toMatch(/borderBottomWidth: 1/);
    expect(styleBlock("tabButton")).toMatch(/borderTopLeftRadius/);
    expect(styleBlock("tabButton")).toMatch(/borderBottomWidth: 2/);
    expect(styleBlock("tabButton")).toMatch(/flex: 1/);
    expect(styleBlock("tabButtonActive")).toMatch(
      /backgroundColor: colors\.card/,
    );
  });

  it("keeps 44pt targets, full accessible names and explicit selected state", () => {
    expect(styleBlock("tabButton")).toMatch(/minHeight: 44/);
    expect(tabs).toMatch(/accessibilityLabel=\{item\.label\}/);
    expect(tabs).toMatch(/accessibilityRole="tab"/);
    expect(tabs).toMatch(/aria-selected=\{selected\}/);
    expect(tabs).toMatch(/numberOfLines=\{1\}/);
    expect(tabs).toMatch(/maxFontSizeMultiplier=\{1\.6\}/);
  });
});

describe("shared tab contrast", () => {
  const channel = (value: number) => {
    const normalized = value / 255;
    return normalized <= 0.03928
      ? normalized / 12.92
      : Math.pow((normalized + 0.055) / 1.055, 2.4);
  };
  const luminance = (hex: string) => {
    const value = hex.replace("#", "");
    const [red, green, blue] = [0, 2, 4].map((index) =>
      channel(parseInt(value.slice(index, index + 2), 16)),
    );
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const contrast = (left: string, right: string) => {
    const [a, b] = [luminance(left), luminance(right)];
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };

  it("uses readable 12px labels and a perceivable active edge in both themes", () => {
    for (const colors of [lightColors, darkColors]) {
      const activeEdge = pickThemed(colors, colors.accentSoft, colors.primary);
      const inactiveText = pickThemed(colors, "#5F6368", colors.muted);
      expect(contrast(colors.accent, colors.card)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(inactiveText, colors.fieldMuted)).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(contrast(activeEdge, colors.card)).toBeGreaterThanOrEqual(3);
    }
  });
});
