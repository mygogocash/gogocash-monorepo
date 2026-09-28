import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { trackClientEvent } = vi.hoisted(() => ({ trackClientEvent: vi.fn() }));
vi.mock("@mobile/analytics/bus", () => ({ trackClientEvent }));

import { MeGoGoPassCard, resetMeGoGoPassSheen } from "@mobile/screens/v2/me/MeGoGoPassCard";
import type { MeGoGoPassView } from "@mobile/screens/v2/me/meV2Model";
import { ThemePreferenceOverride } from "@mobile/theme/ThemeProvider";

/*
 * Stress pass over the Me GoGoPass card (brief section 2): every state at a
 * 320pt phone width, in light and dark, with no line clamped (200% text and
 * the longer Thai strings grow the card instead of cutting the date off),
 * readable text on every surface, one pressable per card, and entry analytics
 * that fire once and carry nothing but the surface.
 */

const FUTURE = "2026-10-27T05:00:00.000Z";
const PAST = "2026-08-30T05:00:00.000Z";
const WAIVER = {
  template: "Up to ฿{cap} off {count} withdrawals each membership month",
  values: { cap: "20", count: "2" },
};
const QUEST = { template: "{percent}% boost for GoGoQuest", values: { percent: "20" } };

type Case = {
  readonly name: string;
  readonly view: MeGoGoPassView;
  readonly testId: string;
  /** The one fact the card exists to show; it must render whole. */
  readonly fact: string | null;
};

const STATES: readonly Case[] = [
  { fact: null, name: "promo", testId: "me-v2-gogopass-promo", view: { kind: "promo", benefits: [WAIVER] } },
  {
    fact: "Your GoGoPass ended on 30 Aug 2026",
    name: "winback",
    testId: "me-v2-gogopass-winback",
    view: { kind: "winback", benefits: [WAIVER], endedIso: PAST },
  },
  {
    fact: "Renews on 27 Oct 2026",
    name: "active",
    testId: "me-v2-gogopass-active",
    view: { kind: "active", benefits: [WAIVER, QUEST], pendingChangeIso: null, renewsIso: FUTURE },
  },
  {
    fact: "Free trial ends on 27 Oct 2026",
    name: "trial",
    testId: "me-v2-gogopass-trial",
    view: { kind: "trial", endsIso: FUTURE },
  },
  {
    fact: "Benefits continue until 27 Oct 2026",
    name: "cancelled",
    testId: "me-v2-gogopass-cancelled",
    view: { kind: "cancelled", endsIso: FUTURE },
  },
  {
    fact: "Fix payment in Google Play",
    name: "billingIssue",
    testId: "me-v2-gogopass-billing-issue",
    view: { kind: "billingIssue", manageUrl: null, store: "play_store" },
  },
];

let onOpen = vi.fn();
let onRetry = vi.fn();

beforeEach(() => {
  onOpen = vi.fn();
  onRetry = vi.fn();
  trackClientEvent.mockClear();
  resetMeGoGoPassSheen();
});

afterEach(() => {
  cleanup();
});

function card(view: MeGoGoPassView): ReactElement {
  return <MeGoGoPassCard onOpen={onOpen} onRetry={onRetry} view={view} />;
}

/**
 * A 320pt-wide phone column, optionally forced to one theme. Thai and
 * Vietnamese completeness is gogopass-copy-i18n.test.ts (the render harness
 * stubs useCopy to English).
 */
function mount(view: MeGoGoPassView, theme: "dark" | "light" = "light") {
  return render(
    <ThemePreferenceOverride preference={theme}>
      <View style={{ width: 320 }} testID="phone-320">
        {card(view)}
      </View>
    </ThemePreferenceOverride>,
  );
}

// ---------------------------------------------------------------------------
// Contrast helpers (computed styles; RNW writes dynamic colours inline)
// ---------------------------------------------------------------------------

function parseRgb(value: string): [number, number, number, number] | null {
  const match = /rgba?\(([^)]+)\)/.exec(value);
  if (!match) return null;
  const parts = match[1].split(",").map((part) => Number.parseFloat(part.trim()));
  return [parts[0], parts[1], parts[2], parts[3] ?? 1];
}

function luminance([r, g, b]: [number, number, number, number]): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: [number, number, number, number], b: [number, number, number, number]) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function backgroundOf(element: HTMLElement): [number, number, number, number] | null {
  let node: HTMLElement | null = element;
  while (node) {
    const bg = parseRgb(getComputedStyle(node).backgroundColor);
    if (bg && bg[3] > 0) return bg;
    node = node.parentElement;
  }
  return null;
}

/** The brand CTA fill: white on it is the founder's one-green-button rule. */
const BRAND_GREEN: [number, number, number, number] = [0, 204, 153, 1];

function isBrandGreen(bg: [number, number, number, number]): boolean {
  return bg[0] === BRAND_GREEN[0] && bg[1] === BRAND_GREEN[1] && bg[2] === BRAND_GREEN[2];
}

function lowContrastTexts(container: HTMLElement): string[] {
  const failures: string[] = [];
  for (const node of Array.from(container.querySelectorAll<HTMLElement>('[dir="auto"]'))) {
    const text = node.textContent?.trim();
    if (!text || node.querySelector('[dir="auto"]')) continue;
    const fg = parseRgb(getComputedStyle(node).color);
    const bg = backgroundOf(node);
    if (!fg || !bg || isBrandGreen(bg)) continue;
    const ratio = contrast(fg, bg);
    if (ratio < 4.5) failures.push(`${text} (${ratio.toFixed(2)}:1)`);
  }
  return failures;
}

function clampedTexts(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[dir="auto"]'))
    .filter((node) => /r-textOverflow|WebkitBoxOrient|WebkitLineClamp/.test(node.className))
    .map((node) => node.textContent ?? "");
}

// ---------------------------------------------------------------------------

describe("every Me card state at 320pt, light and dark", () => {
  for (const theme of ["light", "dark"] as const) {
    for (const state of STATES) {
      it(`${state.name} (${theme}): renders whole, unclamped, readable, one pressable`, () => {
        const { container } = mount(state.view, theme);
        const pressable = screen.getByTestId(state.testId);
        expect(pressable).toBeTruthy();
        if (state.fact) expect(screen.getByText(state.fact)).toBeTruthy();
        expect(clampedTexts(container)).toEqual([]);
        expect(lowContrastTexts(container)).toEqual([]);
        // One action per card: the whole card is the control.
        expect(container.querySelectorAll('[role="button"], [role="link"]')).toHaveLength(1);
        fireEvent.click(pressable);
        expect(onOpen).toHaveBeenCalledTimes(1);
        expect(onRetry).not.toHaveBeenCalled();
      });
    }
  }

  it("error (dark): the retry row stays readable and unclamped at 320pt", () => {
    const { container } = mount({ kind: "error" }, "dark");
    expect(clampedTexts(container)).toEqual([]);
    expect(lowContrastTexts(container)).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("the status line carries the whole date in the screen-reader label", () => {
    for (const state of STATES) {
      if (!state.fact) continue;
      mount(state.view);
      expect(screen.getByTestId(state.testId).getAttribute("aria-label")).toContain(state.fact);
      cleanup();
    }
  });
});

describe("billing issue store variants", () => {
  it.each([
    ["app_store", "Fix payment in App Store"],
    ["play_store", "Fix payment in Google Play"],
    ["web", "Update payment method"],
    [null, "Update payment method"],
  ] as const)("store %s says %s and never names a website", (store, cta) => {
    const { container } = mount({ kind: "billingIssue", manageUrl: null, store });
    expect(screen.getByText(cta)).toBeTruthy();
    expect(container.textContent ?? "").not.toMatch(/https?:|website|www\.|stripe/i);
    // No direct page on this client: the card is a button to the manage view.
    expect(screen.getByTestId("me-v2-gogopass-billing-issue").getAttribute("role")).toBe("button");
  });
});

describe("entry analytics", () => {
  it("an offer card reports one view per mount, not per re-render, and nothing but the surface", () => {
    const view: MeGoGoPassView = { kind: "promo", benefits: [WAIVER] };
    const { rerender } = render(card(view));
    rerender(card({ kind: "promo", benefits: [WAIVER] }));
    rerender(card({ kind: "promo", benefits: [QUEST] }));
    const viewed = trackClientEvent.mock.calls.filter(([name]) => name === "gogopass_entry_viewed");
    expect(viewed).toEqual([["gogopass_entry_viewed", { surface: "me_card" }]]);
  });

  it("a double tap on the offer reports each tap with only the surface and opens once per tap", () => {
    render(card({ kind: "winback", benefits: [WAIVER], endedIso: PAST }));
    const offer = screen.getByTestId("me-v2-gogopass-winback");
    fireEvent.click(offer);
    fireEvent.click(offer);
    const tapped = trackClientEvent.mock.calls.filter(([name]) => name === "gogopass_entry_tapped");
    expect(tapped).toEqual([
      ["gogopass_entry_tapped", { surface: "me_card" }],
      ["gogopass_entry_tapped", { surface: "me_card" }],
    ]);
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it("a member's own card is not a funnel entry: no view or tap events", () => {
    for (const state of STATES.filter((s) => s.name !== "promo" && s.name !== "winback")) {
      render(card(state.view));
      fireEvent.click(screen.getByTestId(state.testId));
      cleanup();
    }
    expect(trackClientEvent).not.toHaveBeenCalled();
  });

  it("loading, error and hidden report nothing", () => {
    for (const view of [{ kind: "loading" }, { kind: "error" }, { kind: "hidden" }] as const) {
      render(card(view));
      cleanup();
    }
    expect(trackClientEvent).not.toHaveBeenCalled();
  });
});
