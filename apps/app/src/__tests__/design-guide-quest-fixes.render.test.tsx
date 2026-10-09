import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideQuest";
});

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
  return { ...actual, useWindowDimensions: () => viewport };
});

import { ToastProvider } from "@mobile/components/Toast";
const { CustomerQuestScreen } = await import("@mobile/screens/CustomerQuestScreen");

function renderQuestOn(day: Date) {
  // Only the clock is faked, so queries and findBy timers still run.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(day);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(QueryClientProvider, { client: queryClient }, createElement(ToastProvider, {}, createElement(CustomerQuestScreen, { history: false }))),
  );
}

describe("Quest band days-left line (preview bug pass)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // The preview build has no live window, so the round is this calendar month (ends 31 Oct).
  it("band > given the round's last day > then it says last day instead of '0 days left'", async () => {
    renderQuestOn(new Date(2026, 9, 31, 12));
    expect(await screen.findByText("GoGoQuest · Last day of this round")).toBeTruthy();
    expect(screen.queryByText("GoGoQuest · 0 days left")).toBeNull();
  });

  it("band > given one day left > then it says '1 day left'", async () => {
    renderQuestOn(new Date(2026, 9, 30, 12));
    expect(await screen.findByText("GoGoQuest · 1 day left")).toBeTruthy();
  });

  it("band > given many days left > then the drawn line stays as it was", async () => {
    renderQuestOn(new Date(2026, 9, 8, 12));
    expect(await screen.findByText("GoGoQuest · 23 days left")).toBeTruthy();
  });
});
