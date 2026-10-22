import { createElement, useState } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Owner ask, 2026-10-18: after the sliding Quest tabs, "find the ways to
 * improve the dopamine and add premium animation" on other switches.
 *   - Dock: the selected stadium slides between Home, Wallet, Quest and
 *     Profile (the tabs' segment spring), and the newly picked icon pops.
 *   - Heart: saving pops the red fill on the good-news spring with a toggle
 *     tick; un-saving is quiet. A heart that loads saved never pops.
 *   - Copy pill: a copy ticks once and the check pops in.
 * Reduce Motion: nothing moves; the ticks stay (they are touch, not motion).
 */

const motionState = vi.hoisted(() => ({ reduced: false }));
vi.mock("@mobile/hooks/useReducedMotion", () => ({ useReducedMotion: () => motionState.reduced }));

// playHaptic drives the wrapper's `moment(kind)`; the kind is what the member feels.
const haptic = vi.hoisted(() => ({ moment: vi.fn(async (_kind: string) => {}) }));
vi.mock("@mobile/lib/haptics", () => ({
  haptics: { moment: haptic.moment },
}));

const saved = vi.hoisted(() => ({ initial: new Set<string>() }));
vi.mock("@mobile/account/useSavedItems", () => ({
  useSavedItems: () => {
    const [ids, setIds] = useState(() => new Set(saved.initial));
    return {
      isSaved: (id: string) => ids.has(id),
      toggle: (id: string) =>
        setIds((now) => {
          const next = new Set(now);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        }),
    };
  },
}));
vi.mock("@mobile/lib/clipboard", () => ({ copyToClipboard: vi.fn(async () => true) }));
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { GuideCopyPill } from "@mobile/design/guide/GuideBlocks";
import { GuideDock } from "@mobile/design/guide/GuideDock";
import { GuideSavedHeart } from "@mobile/design/guide/GuideShops";
import { guidePop } from "@mobile/design/guide/guideSegmentedModel";
import type { MobileBottomNavItem } from "@mobile/navigation/bottomNavMarketItems";

const ITEMS = [
  { href: "/", label: "Home" },
  { href: "/wallet", label: "Wallet" },
  { href: "/quest", label: "Quest" },
  { href: "/profile", label: "Profile" },
] as unknown as MobileBottomNavItem[];

beforeEach(() => {
  motionState.reduced = false;
  haptic.moment.mockClear();
  saved.initial = new Set();
});

describe("pop rule", () => {
  it("given something newly picked or saved by a touch > then it pops; on load, unchanged, or under Reduce Motion > it rests", () => {
    expect(guidePop({ now: true, reducedMotion: false, was: false })).toBe(true);
    expect(guidePop({ now: true, reducedMotion: false, was: undefined })).toBe(false);
    expect(guidePop({ now: true, reducedMotion: false, was: true })).toBe(false);
    expect(guidePop({ now: false, reducedMotion: false, was: true })).toBe(false);
    expect(guidePop({ now: true, reducedMotion: true, was: false })).toBe(false);
  });
});

describe("dock: the stadium", () => {
  it("given the four tabs > then one decorative stadium sits under them, never in the way of a tap", () => {
    render(createElement(GuideDock, { activeRouteId: "quest", bottomInset: 0, items: ITEMS, onPress: () => {} }));
    const thumbs = screen.getAllByTestId("guide-dock-thumb");
    expect(thumbs).toHaveLength(1);
    expect(thumbs[0].getAttribute("aria-hidden")).toBe("true");
    expect(getComputedStyle(thumbs[0]).pointerEvents).toBe("none");
  });

  it("given no tab measured yet > then the picked tab keeps its own stadium, so the first frame is never bare", () => {
    render(createElement(GuideDock, { activeRouteId: "quest", bottomInset: 0, items: ITEMS, onPress: () => {} }));
    const quest = screen.getByRole("tab", { name: "Quest" });
    const home = screen.getByRole("tab", { name: "Home" });
    expect(getComputedStyle(quest).backgroundColor).not.toBe(getComputedStyle(home).backgroundColor);
  });

  it("given a page outside the four tabs > then no stadium shows", () => {
    render(createElement(GuideDock, { activeRouteId: undefined, bottomInset: 0, items: ITEMS, onPress: () => {} }));
    expect(getComputedStyle(screen.getByTestId("guide-dock-thumb")).opacity).toBe("0");
  });

  it("given another tab picked > then its icon starts its pop (scaled), the others rest", () => {
    const view = render(createElement(GuideDock, { activeRouteId: "quest", bottomInset: 0, items: ITEMS, onPress: () => {} }));
    view.rerender(createElement(GuideDock, { activeRouteId: "wallet", bottomInset: 0, items: ITEMS, onPress: () => {} }));
    const icon = within(screen.getByRole("tab", { name: "Wallet" })).getByTestId("guide-dock-icon");
    expect(getComputedStyle(icon).transform).toContain("scale");
    const rest = within(screen.getByRole("tab", { name: "Home" })).getByTestId("guide-dock-icon");
    expect(getComputedStyle(rest).transform || "none").not.toContain("scale(0");
  });
});

describe("heart", () => {
  it("given a tap that saves > then a toggle tick, and the red fill pops in from small", () => {
    render(createElement(GuideSavedHeart, { kind: "shop", refId: "s1" }));
    expect(screen.queryByTestId("guide-heart-fill")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add to favorites" }));
    expect(haptic.moment.mock.calls).toEqual([["valueChanged"]]);
    const pop = screen.getByTestId("guide-heart-pop");
    expect(within(pop).getByTestId("guide-heart-fill")).toBeTruthy();
    expect(getComputedStyle(pop).transform).toMatch(/scale\(0\.\d+\)/);
  });

  it("given a heart that loads saved > then the fill is simply there, at full size", () => {
    saved.initial = new Set(["s1"]);
    render(createElement(GuideSavedHeart, { kind: "shop", refId: "s1" }));
    const pop = screen.getByTestId("guide-heart-pop");
    expect(getComputedStyle(pop).transform || "none").not.toMatch(/scale\(0\.\d+\)/);
  });

  it("given a tap that un-saves > then a tick and the fill goes, no pop", () => {
    saved.initial = new Set(["s1"]);
    render(createElement(GuideSavedHeart, { kind: "shop", refId: "s1" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove from favorites" }));
    expect(haptic.moment.mock.calls).toEqual([["valueChanged"]]);
    expect(screen.queryByTestId("guide-heart-fill")).toBeNull();
  });
});

describe("copy pill", () => {
  it("given a copy > then one tick, Copied, and the check starts its pop", async () => {
    render(createElement(GuideCopyPill, { value: "WD-1234" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy WD-1234" }));
    });
    expect(await screen.findByText("Copied")).toBeTruthy();
    expect(haptic.moment.mock.calls).toEqual([["valueChanged"]]);
    expect(getComputedStyle(screen.getByTestId("guide-copy-icon")).transform).toMatch(/scale\(0\.\d+\)/);
  });
});
