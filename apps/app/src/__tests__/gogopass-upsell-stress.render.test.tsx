import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { router } from "expo-router";
import { View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const { trackClientEvent } = vi.hoisted(() => ({ trackClientEvent: vi.fn() }));
vi.mock("@mobile/analytics/bus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/analytics/bus")>()),
  trackClientEvent,
}));

import {
  GoGoPassQuestBonusLine,
  GoGoPassWithdrawUpsellCard,
} from "@mobile/billing/upsell/GoGoPassUpsellRows";
import {
  setGoGoPassUpsellCapStoreForTests,
  type GoGoPassUpsellCapStore,
} from "@mobile/billing/upsell/gogoPassUpsellCap";
import { darkColors, lightColors } from "@mobile/theme/colorPalettes";
import { ThemePreferenceOverride } from "@mobile/theme/ThemeProvider";

/*
 * Stress pass over the GoGoPass moments outside the paywall: the member's
 * "+N GoGoPass bonus" line on a completed Quest task at 200% text on a 320pt
 * phone in both themes, and the withdraw-fee row's analytics carrying only
 * the surface.
 */

function parseRgb(value: string): [number, number, number] | null {
  const match = /rgba?\(([^)]+)\)/.exec(value);
  if (!match) return null;
  const [r, g, b] = match[1].split(",").map((part) => Number.parseFloat(part.trim()));
  return [r, g, b];
}

function hexRgb(hex: string): [number, number, number] {
  const n = hex.replace("#", "");
  return [0, 2, 4].map((i) => Number.parseInt(n.slice(i, i + 2), 16)) as [number, number, number];
}

function contrast(a: [number, number, number], b: [number, number, number]): number {
  const lum = ([r, g, bl]: [number, number, number]) => {
    const c = (v: number) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(bl);
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

let values: Map<string, string>;

beforeEach(() => {
  trackClientEvent.mockClear();
  values = new Map();
  const store: GoGoPassUpsellCapStore = {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      values.set(key, value);
    }),
  };
  setGoGoPassUpsellCapStoreForTests(store);
});

afterEach(() => {
  cleanup();
  setGoGoPassUpsellCapStoreForTests(null);
});

describe("member Quest bonus line", () => {
  for (const [theme, palette] of [
    ["light", lightColors],
    ["dark", darkColors],
  ] as const) {
    it(`reads at AA on the task card (${theme})`, () => {
      render(
        <ThemePreferenceOverride preference={theme}>
          <View style={{ backgroundColor: palette.card, width: 320 }}>
            <GoGoPassQuestBonusLine points={1_250} />
          </View>
        </ThemePreferenceOverride>,
      );
      const line = screen.getByTestId("gogopass-quest-bonus");
      const fg = parseRgb(getComputedStyle(line).color);
      expect(fg).not.toBeNull();
      expect(contrast(fg!, hexRgb(palette.card))).toBeGreaterThanOrEqual(4.5);
    });
  }

  it("never ellipsizes the points at 200% text on a 320pt phone", () => {
    render(
      <View style={{ width: 320 }}>
        <GoGoPassQuestBonusLine points={1_234_567} />
      </View>,
    );
    const line = screen.getByTestId("gogopass-quest-bonus");
    expect(line.textContent).toContain("1,234,567");
    expect(line.className).not.toMatch(/r-textOverflow|WebkitBoxOrient|WebkitLineClamp/);
  });
});

describe("withdraw-fee row analytics", () => {
  const upsell = {
    feeSatang: 2_000,
    kind: "prospect" as const,
    remainingSatang: 0,
    waivedSatang: 2_000,
    waiversPerMonth: 2,
  };

  it("shown once, then a tap and a dismiss, each carrying only the surface", async () => {
    const push = vi.spyOn(router, "push").mockImplementation(() => undefined);
    const { rerender } = render(<GoGoPassWithdrawUpsellCard upsell={upsell} />);
    const link = await screen.findByRole("link");
    rerender(<GoGoPassWithdrawUpsellCard upsell={upsell} />);
    fireEvent.click(link);
    fireEvent.click(screen.getByRole("button"));
    expect(screen.queryByTestId("gogopass-upsell-withdraw-fee")).toBeNull();
    expect(push).toHaveBeenCalledWith("/membership");
    push.mockRestore();
    expect(trackClientEvent.mock.calls).toEqual([
      ["gogopass_entry_viewed", { surface: "withdraw_fee" }],
      ["gogopass_entry_tapped", { surface: "withdraw_fee" }],
      ["gogopass_upsell_dismissed", { surface: "withdraw_fee" }],
    ]);
  });

  it("a hidden answer (member, coupon, non-THB, no fee) renders and reports nothing", async () => {
    const { container } = render(<GoGoPassWithdrawUpsellCard upsell={{ kind: "hidden" }} />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container.textContent).toBe("");
    expect(trackClientEvent).not.toHaveBeenCalled();
  });
});
