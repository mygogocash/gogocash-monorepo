import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideQuest";
});

// Same seams as customer-quest.render.test.tsx.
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
const { CustomerQuestScreen } = await import("@mobile/screens/CustomerQuestScreen");

function renderQuest(history = false) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(QueryClientProvider, { client: queryClient }, createElement(ToastProvider, {}, createElement(CustomerQuestScreen, { history }))),
  );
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

describe("Quest from the design guide (owner approved, 2026-10-08)", () => {
  it("band > given the quest page > then the round title is 22 Bold on the green band with the days left above it", async () => {
    renderQuest();
    const title = await screen.findByTestId("guide-quest-title");
    expect(title.textContent).toBe("Shop & Get Bonus");
    expect(getComputedStyle(title).fontSize).toBe("22px");
    // Real clock: the last two days of a month read '1 day left' / 'Last day of this round'.
    expect(screen.getByText(/^GoGoQuest · (\d+ days left|1 day left|Last day of this round)$/)).toBeTruthy();
  });

  it("tabs > given the band > then ranking and tasks sit in the drawn order, and how-to-earn is no tab (founder, 8 Nov 2026)", async () => {
    renderQuest();
    const tabs = await screen.findAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Leaderboard", "Tasks"]);
  });

  it("ranking > given the board > then the leader leads with points and reward, and my rank shows the gap to 1st", async () => {
    renderQuest();
    await openTab("Leaderboard");
    expect(await screen.findByText("Sta...ter")).toBeTruthy();
    // Owner, 2026-10-22: "reward", not "prize", here and in "Rewards by rank".
    expect(screen.getByText("2,100 points · reward 1,500 baht")).toBeTruthy();
    expect(screen.getByText("Rewards by rank")).toBeTruthy();
    expect(screen.queryByText("Prizes by rank")).toBeNull();
    expect(screen.getByText("My rank 12")).toBeTruthy();
    expect(screen.getByText("850 points behind 1st · shopping 950 + tasks 300")).toBeTruthy();
  });

  it("ranking > given 'See all ranks' > then a sheet lists ranks 1 to 10", async () => {
    renderQuest();
    await openTab("Leaderboard");
    fireEvent.click(await screen.findByRole("button", { name: "See all ranks" }));
    const sheet = await screen.findByTestId("guide-quest-ranks-sheet");
    expect(within(sheet).getByText("Bon...der")).toBeTruthy();
    expect(within(sheet).queryByText("Que...ova")).toBeNull();
  });

  it("tasks > given the preview tasks > then Shopee shows 'Got it' and Lazada offers 'Go shop'", async () => {
    renderQuest();
    await openTab("Tasks");
    const shopee = await screen.findByTestId("guide-quest-task-sample:Shopee");
    expect(shopee.textContent).toContain("Got it");
    expect(screen.getByTestId("guide-quest-task-sample:Lazada").textContent).toContain("Go shop");
  });

  it("how to earn > given the ? sheet > then '1 Baht = 1 Point' heads it and the three ways are listed", async () => {
    renderQuest();
    const sheet = within(await openHowToEarn());
    // Owner, 2026-10-22: the rate on its own, "1 Baht = 1 Point" (was "Shop 1 baht = 1 point").
    expect(await sheet.findByText("1 Baht")).toBeTruthy();
    expect(sheet.getByText("= 1 Point")).toBeTruthy();
    expect(screen.queryByText("Shop 1 baht")).toBeNull();
    expect(sheet.getByText("3 ways to earn points")).toBeTruthy();
    for (const way of ["Shop through GoGoCash", "Shop a listed brand for the first time", "Invite friends", "Finish in the top 10 to win cash"]) {
      expect(sheet.getByText(way)).toBeTruthy();
    }
  });

  it("how to earn > given the green 'No limit' tags on their mint fill > their words are the Home menu icon green #00AA80 (owner, 2026-10-15)", async () => {
    renderQuest();
    const tags = await within(await openHowToEarn()).findAllByText("No limit");
    // Invite friends; ads left the ways to earn points (founder, 11 Nov 2026, option A).
    expect(tags.map((tag) => channels(getComputedStyle(tag).color))).toEqual([rgb("#00AA80")]);
  });

  it("history > given the history page > then this round and the past months are chips, and four months of bars show", async () => {
    renderQuest(true);
    expect(await screen.findByText("GoGoQuest history")).toBeTruthy();
    expect(screen.getByRole("button", { name: "This round" })).toBeTruthy();
    expect(screen.getAllByTestId("guide-quest-month-bar")).toHaveLength(4);
  });
});
