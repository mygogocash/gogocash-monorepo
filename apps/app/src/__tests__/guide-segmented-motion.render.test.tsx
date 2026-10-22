import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Owner ask, 2026-10-18: switching Leaderboard / Tasks / How to earn points
 * should carry a small, premium animation. The guide tabs now:
 *   - slide one white pill between tabs on the UI thread (the snappy segment
 *     spring: arrives and stops, no overshoot), measured from each tab;
 *   - dip the pressed tab's words (the shared press scale);
 *   - tick a selection haptic only when the tab really changes;
 *   - on Quest, fade the newly picked tab's band and sheet up into place.
 * Reduce Motion snaps every one of these.
 */

vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideQuest";
});

const motionState = vi.hoisted(() => ({ reduced: false }));
vi.mock("@mobile/hooks/useReducedMotion", () => ({ useReducedMotion: () => motionState.reduced }));

// playHaptic drives the wrapper's `moment(kind)`; the kind is what the member feels.
const haptic = vi.hoisted(() => ({ moment: vi.fn(async (_kind: string) => {}) }));
vi.mock("@mobile/lib/haptics", () => ({
  haptics: { moment: haptic.moment },
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("expo-constants", () => ({
  default: { expoConfig: { android: { versionCode: 1 }, ios: { buildNumber: "1" }, version: "1.0.0" } },
}));
vi.mock("@mobile/api/questTaskAnalytics", () => ({ recordQuestTaskActivity: vi.fn().mockResolvedValue(true) }));
vi.mock("@mobile/lib/clipboard", () => ({ copyToClipboard: vi.fn(async () => true) }));
const viewport = { fontScale: 1, height: 812, scale: 2, width: 375 };
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, useWindowDimensions: () => viewport };
});

import { ToastProvider } from "@mobile/components/Toast";
import { GuideSegmented } from "@mobile/design/guide/GuideBlocks";
import { segmentThumbMotion } from "@mobile/design/guide/guideSegmentedModel";
const { CustomerQuestScreen } = await import("@mobile/screens/CustomerQuestScreen");

const TABS = [
  { label: "Leaderboard", value: "leaderboard" },
  { label: "Tasks", value: "tasks" },
  { label: "How to earn points", value: "how" },
] as const;

function renderTabs(onChange = vi.fn(), value: (typeof TABS)[number]["value"] = "leaderboard") {
  render(createElement(GuideSegmented, { onChange, options: TABS, tone: "onBand", value }));
  return onChange;
}

function renderQuest() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(createElement(QueryClientProvider, { client: queryClient }, createElement(ToastProvider, {}, createElement(CustomerQuestScreen, { history: false }))));
}

beforeEach(() => {
  motionState.reduced = false;
  haptic.moment.mockClear();
});

describe("guide tabs: the pill", () => {
  it("motion > given the first measure, a later switch, or Reduce Motion > then it lands, springs, or snaps", () => {
    expect(segmentThumbMotion({ placed: false, reducedMotion: false })).toBe("place");
    expect(segmentThumbMotion({ placed: true, reducedMotion: false })).toBe("spring");
    expect(segmentThumbMotion({ placed: true, reducedMotion: true })).toBe("place");
  });

  it("thumb > given the tabs > then one decorative pill sits under them, never in the way of a tap", () => {
    renderTabs();
    const thumbs = screen.getAllByTestId("guide-segmented-thumb");
    expect(thumbs).toHaveLength(1);
    expect(thumbs[0].getAttribute("aria-hidden")).toBe("true");
    expect(getComputedStyle(thumbs[0]).pointerEvents).toBe("none");
  });

  it("thumb > given no tab measured yet > then the picked tab keeps its own white fill, so the first frame is never blank", () => {
    renderTabs(vi.fn(), "tasks");
    const tabs = screen.getAllByRole("tab");
    // react-native-web writes rgb() or rgba(…, 1.00); the channels are what matter.
    expect(getComputedStyle(tabs[1]).backgroundColor).toMatch(/^rgba?\(255, 255, 255(, 1(\.0+)?)?\)$/);
    expect(getComputedStyle(tabs[0]).backgroundColor).not.toMatch(/255, 255, 255/);
  });
});

describe("guide tabs: the touch", () => {
  it("haptic > given another tab > then one selection tick and the switch", () => {
    const onChange = renderTabs();
    fireEvent.click(screen.getByRole("tab", { name: "Tasks" }));
    expect(onChange).toHaveBeenCalledWith("tasks");
    expect(haptic.moment.mock.calls).toEqual([["valueChanged"]]);
  });

  it("haptic > given the tab already picked > then no tick: nothing changed", () => {
    renderTabs();
    fireEvent.click(screen.getByRole("tab", { name: "Leaderboard" }));
    expect(haptic.moment).not.toHaveBeenCalled();
  });

  it("words > given every tab > then each label is read once and stays one line", () => {
    renderTabs();
    for (const tab of TABS) {
      const words = screen.getByText(tab.label);
      expect(getComputedStyle(words).whiteSpace).toBe("nowrap");
    }
  });
});

describe("Quest: the switch", () => {
  it("content > given the page opens > then the first tab is simply there, not fading in", async () => {
    renderQuest();
    const band = await screen.findByTestId("guide-quest-tab-band");
    expect(getComputedStyle(band).opacity).toBe("1");
    expect(getComputedStyle(screen.getByTestId("guide-quest-tab-sheet")).opacity).toBe("1");
  });

  it("content > given another tab is picked > then its band and sheet start faded and rise into place", async () => {
    renderQuest();
    fireEvent.click(await screen.findByRole("tab", { name: "Tasks" }));
    const band = await screen.findByTestId("guide-quest-tab-band");
    expect(within(band).getByText("Points so far")).toBeTruthy();
    expect(getComputedStyle(band).opacity).toBe("0");
    expect(getComputedStyle(band).transform).toContain("translateY");
    expect(getComputedStyle(screen.getByTestId("guide-quest-tab-sheet")).opacity).toBe("0");
  });

  it("content > given Reduce Motion > then a switch shows the new tab at once", async () => {
    motionState.reduced = true;
    renderQuest();
    fireEvent.click(await screen.findByRole("tab", { name: "Tasks" }));
    const band = await screen.findByTestId("guide-quest-tab-band");
    expect(getComputedStyle(band).opacity).toBe("1");
  });
});
