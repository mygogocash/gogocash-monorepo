import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideQuest";
});

/** Flip Reduce Motion per test; the app's own hook reads the OS setting asynchronously. */
const motionState = vi.hoisted(() => ({ reduced: false }));
vi.mock("@mobile/hooks/useReducedMotion", () => ({ useReducedMotion: () => motionState.reduced }));

// Same seams as design-guide-quest.render.test.tsx.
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
  const React = await vi.importActual<typeof import("react")>("react");
  /**
   * react-native-web's RefreshControl drops onRefresh and tintColor, so a test
   * cannot pull. This one keeps the scroller (its children) and adds a button
   * that does what a pull does, labelled with the spinner's tint.
   */
  function RefreshControl({ children, onRefresh, style, tintColor }: { children?: ReactNode; onRefresh?: () => void; style?: unknown; tintColor?: string }) {
    return React.createElement(
      actual.View,
      { style: [{ flex: 1 }, style] as never },
      React.createElement(actual.Pressable, { accessibilityLabel: `Pull to refresh (${tintColor ?? "default"})`, accessibilityRole: "button", onPress: onRefresh }),
      children,
    );
  }
  return { ...actual, RefreshControl, useWindowDimensions: () => viewport };
});

import { ToastProvider } from "@mobile/components/Toast";
import { GUIDE } from "@mobile/design/guide/guideTokens";
import { QUEST_GUIDE_SAMPLE_PRIZES, groupNumber, questPrizeBands } from "@mobile/screens/guide/quest/questGuideModel";
const { CustomerQuestScreen } = await import("@mobile/screens/CustomerQuestScreen");
const { GuideAnimatedNumber } = await import("@mobile/design/guide/GuideAnimatedNumber");

function renderQuest(history = false) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    createElement(QueryClientProvider, { client: queryClient }, createElement(ToastProvider, {}, createElement(CustomerQuestScreen, { history }))),
  );
  return { ...view, queryClient };
}

/** Only the clock is faked, so queries, frames and findBy timers still run. */
function onDay(day: Date) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(day);
}

async function openTab(label: "Leaderboard" | "Tasks") {
  fireEvent.click(await screen.findByRole("tab", { name: label }));
}

/** How to earn points is a sheet the header's "?" opens (founder decision, 8 Nov 2026, option A). */
async function openHowToEarn() {
  fireEvent.click(await screen.findByRole("button", { name: "How to earn points" }));
  return screen.findByTestId("guide-quest-how-sheet");
}

/** Hex → the channel list a computed colour reports (react-native-web writes rgb() or rgba(…, 1.00)). */
const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
};
const channels = (css: string) => (css.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => String(Math.round(Number(v)))).join(",");

beforeEach(() => {
  motionState.reduced = false;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Quest motion (owner asks from iOS screenshots, 2026-10-18)", () => {
  describe("points count to their new value", () => {
    it("number > given a new figure > then it starts from 0 and lands on it, grouped", async () => {
      render(createElement(GuideAnimatedNumber, { size: 20, testID: "count", value: 1250 }));
      const count = screen.getByTestId("count");
      expect(count.textContent).toBe("0");
      await waitFor(() => expect(count.textContent).toBe("1,250"), { timeout: 3000 });
    });

    it("number > given Reduce Motion > then the final figure shows at once", () => {
      motionState.reduced = true;
      render(createElement(GuideAnimatedNumber, { size: 20, testID: "count", value: 1250 }));
      expect(screen.getByTestId("count").textContent).toBe("1,250");
    });

    it("number > given the figure changes > then it counts on to the new one", async () => {
      motionState.reduced = true;
      const view = render(createElement(GuideAnimatedNumber, { size: 20, testID: "count", value: 1250 }));
      motionState.reduced = false;
      view.rerender(createElement(GuideAnimatedNumber, { size: 20, testID: "count", value: 1300 }));
      const count = screen.getByTestId("count");
      await waitFor(() => expect(count.textContent).toBe("1,300"), { timeout: 3000 });
    });

    it("tasks band > given the member's points > then 'Points so far' lands on 1,250", async () => {
      renderQuest();
      await openTab("Tasks");
      const points = await screen.findByTestId("guide-quest-points-so-far");
      await waitFor(() => expect(points.textContent).toBe("1,250"), { timeout: 3000 });
    });

    it("my rank card > given 1,250 of the leader's 2,100 > then the figure lands on 1,250 and the bar on 60%", async () => {
      renderQuest();
      await openTab("Leaderboard");
      const mine = await screen.findByTestId("guide-quest-my-points");
      await waitFor(() => expect(mine.textContent).toBe("1,250"), { timeout: 3000 });
      const bar = screen.getByTestId("guide-quest-my-bar");
      expect(bar.getAttribute("role")).toBe("progressbar");
      expect(bar.getAttribute("aria-valuenow")).toBe("60");
    });

    it("tasks band > given Reduce Motion > then 'Points so far' is 1,250 from the first frame", async () => {
      motionState.reduced = true;
      renderQuest();
      await openTab("Tasks");
      expect((await screen.findByTestId("guide-quest-points-so-far")).textContent).toBe("1,250");
    });
  });

  describe("round line moves (time is running)", () => {
    it("how to earn > given 8 Oct of a 1–31 Oct round > then the line is at 23% with its labels as drawn", async () => {
      onDay(new Date(2026, 9, 8, 12));
      renderQuest();
      // The round line is in the How to earn points sheet, which the header's "?" opens.
      await openHowToEarn();
      const line = await screen.findByTestId("guide-quest-timeline");
      expect(line.getAttribute("role")).toBe("progressbar");
      expect(line.getAttribute("aria-valuenow")).toBe("23");
      expect(screen.getByText("Starts Oct 1")).toBeTruthy();
      expect(screen.getByText("Round ends Oct 31")).toBeTruthy();
    });

    it("how to earn > given many days left > then today's dot pulses in Gold light", async () => {
      onDay(new Date(2026, 9, 8, 12));
      renderQuest();
      await openHowToEarn();
      expect(await screen.findByTestId("guide-quest-timeline-pulse")).toBeTruthy();
      expect(channels(getComputedStyle(screen.getByTestId("guide-quest-timeline-dot")).backgroundColor)).toBe(rgb(GUIDE.goldLight));
    });

    it("how to earn > given the last days of the round > then the dot turns a warmer Gold and still pulses", async () => {
      onDay(new Date(2026, 9, 29, 12));
      renderQuest();
      await openHowToEarn();
      expect(await screen.findByTestId("guide-quest-timeline-pulse")).toBeTruthy();
      expect(channels(getComputedStyle(screen.getByTestId("guide-quest-timeline-dot")).backgroundColor)).toBe(rgb(GUIDE.gold));
    });

    it("how to earn > given Reduce Motion > then no pulse or shimmer loops, and the line still shows today", async () => {
      motionState.reduced = true;
      onDay(new Date(2026, 9, 8, 12));
      renderQuest();
      await openHowToEarn();
      const line = await screen.findByTestId("guide-quest-timeline");
      expect(line.getAttribute("aria-valuenow")).toBe("23");
      expect(screen.queryByTestId("guide-quest-timeline-pulse")).toBeNull();
      expect(screen.queryByTestId("guide-quest-timeline-shimmer")).toBeNull();
      expect(screen.getByTestId("guide-quest-timeline-dot")).toBeTruthy();
    });
  });

  describe("prizes by rank swipe", () => {
    it("leaderboard > given the prize tiers > then they sit in a horizontal scroller with every tier, the last one included", async () => {
      renderQuest();
      await openTab("Leaderboard");
      const row = await screen.findByTestId("guide-quest-prize-row");
      expect(getComputedStyle(row).overflowX).toBe("auto");
      for (const band of questPrizeBands(QUEST_GUIDE_SAMPLE_PRIZES)) {
        expect(within(row).getByText(`Rank ${band.label}`)).toBeTruthy();
        expect(within(row).getByText(`${groupNumber(band.prize)} baht`)).toBeTruthy();
      }
    });
  });

  describe("pull to refresh", () => {
    it("quest page > given a pull > then the quest queries refetch, under a white spinner on the green band", async () => {
      const { queryClient } = renderQuest();
      const refetch = vi.spyOn(queryClient, "refetchQueries");
      const pull = await screen.findByRole("button", { name: /^Pull to refresh/ });
      expect(pull.getAttribute("aria-label")).toBe("Pull to refresh (#FFFFFF)");
      await act(async () => {
        fireEvent.click(pull);
      });
      await waitFor(() => expect(refetch).toHaveBeenCalled());
      const questCall = refetch.mock.calls.find(([filters]) => filters?.type === "active" && typeof filters.predicate === "function");
      const predicate = questCall?.[0]?.predicate as ((query: { queryKey: unknown[] }) => boolean) | undefined;
      for (const key of ["quest-window", "quest-leaderboard", "quest-my-rank", "quest-task-progress", "quest-task-catalog"]) {
        expect(predicate?.({ queryKey: [key, "api"] })).toBe(true);
      }
      expect(predicate?.({ queryKey: ["customer-account-resource", "wallet"] })).toBe(false);
    });

    it("history page > given a pull > then it refetches too, with the same white spinner", async () => {
      const { queryClient } = renderQuest(true);
      const refetch = vi.spyOn(queryClient, "refetchQueries");
      const pull = await screen.findByRole("button", { name: /^Pull to refresh/ });
      expect(pull.getAttribute("aria-label")).toBe("Pull to refresh (#FFFFFF)");
      await act(async () => {
        fireEvent.click(pull);
      });
      await waitFor(() => expect(refetch).toHaveBeenCalled());
    });

    it("band > given a pull past the top > then the band's own green runs up behind the spinner", async () => {
      renderQuest();
      const fill = await screen.findByTestId("guide-quest-band-overscroll");
      expect(getComputedStyle(fill).position).toBe("absolute");
      expect(getComputedStyle(fill).bottom).toBe("100%");
    });
  });
});
