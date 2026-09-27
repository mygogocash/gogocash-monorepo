import { createElement, forwardRef, type ComponentRef } from "react";
import { StyleSheet, type TextProps } from "react-native";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * v2 Home at iOS accessibility text sizes (owner-approved native iOS pass
 * 2026-09-27, Larger Text = accessibility extra large). The screenshot showed
 * the search pill cutting the bottom off its typing hint ('Try "Klook Tra"')
 * and the region notice squeezed to "Showi…" next to a full-size "Change".
 *
 * React Native's iOS multipliers per content size category: AX Large 2.143,
 * AX Extra Large 2.643 (the device pass), AX XXXL 3.571 (the largest).
 * happy-dom does no OS font scaling, so the test applies what the platform
 * would: the effective multiplier is the OS scale, capped by
 * maxFontSizeMultiplier when that is 1 or more (0 or unset means no cap). RN
 * multiplies lineHeight by the same factor as fontSize.
 */

const IOS_AX_LARGE = 2.143;
const IOS_AX_EXTRA_LARGE = 2.643;
const IOS_AX_XXXL = 3.571;

const state = vi.hoisted(() => ({ fontScale: 1 }));
const textProps = vi.hoisted(() => new Map<string, Record<string, unknown>>());

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({
      fontScale: state.fontScale,
      height: 874,
      scale: 3,
      width: 402,
    }),
  };
});

vi.mock("@mobile/theme/AppText", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/theme/AppText")>();
  const RecordingText = forwardRef<ComponentRef<typeof actual.Text>, TextProps>(
    function RecordingText(props, ref) {
      if (typeof props.children === "string") {
        textProps.set(props.children, props as Record<string, unknown>);
      }
      return createElement(actual.Text, { ...props, ref });
    },
  );
  return { ...actual, Text: RecordingText };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useLocalSearchParams: () => ({}),
    usePathname: () => "/",
    useRouter: () => ({ navigate: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  };
});

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: true, ready: true }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => null,
}));

import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { DetectedRegionBanner } from "@mobile/screens/home/DetectedRegionBanner";
import { TYPING_HINT_TIMING } from "@mobile/screens/home/HomeSearchTypingHint";
import { HomeV2Header } from "@mobile/screens/home/HomeV2Header";

// Device-locale state the render setup's expo-localization mock exposes.
type MockDeviceLocale = { languageTag: string; languageCode: string; regionCode?: string };
const deviceLocale = (globalThis as { __mockDeviceLocale?: MockDeviceLocale }).__mockDeviceLocale;

beforeEach(() => {
  state.fontScale = 1;
  textProps.clear();
  resetSessionEntrances();
  globalThis.localStorage?.clear();
});

afterEach(() => {
  globalThis.localStorage?.clear();
  if (deviceLocale) delete deviceLocale.regionCode;
});

function propsFor(text: string): Record<string, unknown> {
  const props = textProps.get(text);
  if (!props) throw new Error(`No AppText rendered "${text}"`);
  return props;
}

function propsMatching(pattern: RegExp): Record<string, unknown> {
  for (const [text, props] of textProps) {
    if (pattern.test(text)) return props;
  }
  throw new Error(`No AppText rendered ${pattern}`);
}

/** What the platform multiplies this text's fontSize and lineHeight by. */
function effectiveScale(props: Record<string, unknown>, osScale: number): number {
  const cap = props.maxFontSizeMultiplier;
  return typeof cap === "number" && cap >= 1 ? Math.min(osScale, cap) : osScale;
}

function lineHeightOf(props: Record<string, unknown>): number {
  const flat = StyleSheet.flatten(props.style as TextProps["style"]) as { lineHeight?: number };
  if (typeof flat?.lineHeight !== "number") throw new Error("No lineHeight");
  return flat.lineHeight;
}

/** The search pill's content box: its fixed height less the top and bottom border. */
function searchPillInnerHeight(): { height: number; inner: number } {
  const button = screen.getByRole("button", {
    name: "Search brands, stores, products, and cashback offers",
  });
  const pill = button.firstElementChild as HTMLElement | null;
  if (!pill) throw new Error("No search pill content view");
  const style = getComputedStyle(pill);
  const height = Number.parseFloat(style.height);
  const border =
    Number.parseFloat(style.borderTopWidth || "0") + Number.parseFloat(style.borderBottomWidth || "0");
  return { height, inner: height - border };
}

describe("Home v2 search pill at iOS accessibility text sizes", () => {
  for (const osScale of [2, IOS_AX_LARGE, IOS_AX_EXTRA_LARGE, IOS_AX_XXXL]) {
    it(`keeps the whole typing hint inside the pill at ${osScale}x`, () => {
      state.fontScale = osScale;
      render(createElement(HomeV2Header, { onSearch: vi.fn() }));
      const hint = propsFor("Find your next shop");
      const { inner } = searchPillInnerHeight();
      // The hint may be capped, but it still grows with the OS setting.
      expect(effectiveScale(hint, osScale)).toBeGreaterThan(1);
      expect(lineHeightOf(hint) * effectiveScale(hint, osScale)).toBeLessThanOrEqual(inner);
      expect(hint.numberOfLines).toBe(1);
    });
  }

  it("caps a typed suggestion exactly like the static placeholder", () => {
    vi.useFakeTimers();
    try {
      state.fontScale = IOS_AX_EXTRA_LARGE;
      render(createElement(HomeV2Header, { onSearch: vi.fn() }));
      const placeholder = propsFor("Find your next shop");
      // Type a few characters of the first real suggestion.
      for (let step = 0; step < 4; step += 1) {
        act(() => {
          vi.advanceTimersByTime(TYPING_HINT_TIMING.typeMs);
        });
      }
      const typed = propsMatching(/^Try "/);
      expect(typed.maxFontSizeMultiplier).toBe(placeholder.maxFontSizeMultiplier);
      expect(typed.style).toEqual(placeholder.style);
      const { inner } = searchPillInnerHeight();
      expect(lineHeightOf(typed) * effectiveScale(typed, IOS_AX_EXTRA_LARGE)).toBeLessThanOrEqual(inner);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps today's exact 44dp pill at the default text size", () => {
    render(createElement(HomeV2Header, { onSearch: vi.fn() }));
    expect(searchPillInnerHeight().height).toBe(44);
    const hint = propsFor("Find your next shop");
    expect(lineHeightOf(hint)).toBe(20);
  });
});

describe("Detected-region notice at iOS accessibility text sizes", () => {
  async function renderNotice(osScale: number) {
    state.fontScale = osScale;
    if (deviceLocale) deviceLocale.regionCode = "TH";
    render(createElement(DetectedRegionBanner, { onChangePress: vi.fn(), surface: "neutral" }));
    await screen.findByText(/Showing deals for/);
    return { label: propsMatching(/^Showing deals for/), change: propsFor("Change") };
  }

  for (const osScale of [IOS_AX_EXTRA_LARGE, IOS_AX_XXXL]) {
    it(`lets the message wrap and scales it with "Change" at ${osScale}x`, async () => {
      const { label, change } = await renderNotice(osScale);
      // One shared cap: "Change" can never outgrow the message it sits beside.
      expect(typeof label.maxFontSizeMultiplier).toBe("number");
      expect(label.maxFontSizeMultiplier).toBe(change.maxFontSizeMultiplier);
      const scale = effectiveScale(label, osScale);
      expect(scale).toBeGreaterThan(1);
      expect(scale).toBeLessThanOrEqual(1.5);
      expect(effectiveScale(change, osScale)).toBe(scale);
      // The message wraps instead of collapsing to "Showi…".
      expect(label.numberOfLines as number).toBeGreaterThanOrEqual(2);
    });
  }

  it("keeps today's one-line notice at the default text size", async () => {
    const { label } = await renderNotice(1);
    expect(label.numberOfLines).toBe(1);
  });
});
