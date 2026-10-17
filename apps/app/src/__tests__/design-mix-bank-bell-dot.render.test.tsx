import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The bank header's bell (design mix `homeBankHeader`) opens the "GoGoCash
 * updates" feed (`/wallet/updates`). gogocash-v2 puts an unread dot on it,
 * read from that feed behind EXPO_PUBLIC_ENABLE_CHAT_HUB. Here the dot also
 * needs the `updatesHub` piece, the piece that brings the feed itself, so a
 * build without it looks exactly as before.
 */

const feed = vi.hoisted(() => ({
  enabledCalls: [] as boolean[],
  state: { kind: "off" } as { kind: string; items?: unknown[] },
}));

vi.mock("@mobile/chat/campaignUpdatesResource", () => ({
  useCampaignUpdatesFeed: ({ enabled }: { enabled: boolean }) => {
    feed.enabledCalls.push(enabled);
    return { state: enabled ? feed.state : { kind: "off" } };
  },
}));
vi.mock("@mobile/screens/home/HomeV2ProfileButton", () => ({
  HomeV2ProfileButton: () => null,
}));
vi.mock("expo-router", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

import { HomeBankHeaderTop } from "@mobile/screens/home/HomeBankHeaderTop";

const unreadItem = {
  body: "Body",
  category: "service",
  cta: null,
  expires_at: null,
  id: "6512a1b2c3d4e5f6a7b8c9d0",
  sent_at: "2026-10-01T00:00:00.000Z",
  state: "active",
  title: "Title",
  unread: true,
};

beforeEach(() => {
  feed.enabledCalls.length = 0;
  feed.state = { kind: "ready", items: [unreadItem] };
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("bank header bell unread dot", () => {
  it("given the updatesHub piece is off > then no dot and the feed is never asked, even with the chat flag on", () => {
    vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "homeBankHeader");
    vi.stubEnv("EXPO_PUBLIC_ENABLE_CHAT_HUB", "1");
    render(createElement(HomeBankHeaderTop, {}));
    expect(screen.queryByTestId("home-bank-header-unread")).toBeNull();
    expect(feed.enabledCalls.every((enabled) => !enabled)).toBe(true);
  });

  it("given the chat flag is off > then no dot and the feed is never asked", () => {
    vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "homeBankHeader,updatesHub");
    vi.stubEnv("EXPO_PUBLIC_ENABLE_CHAT_HUB", "0");
    render(createElement(HomeBankHeaderTop, {}));
    expect(screen.queryByTestId("home-bank-header-unread")).toBeNull();
    expect(feed.enabledCalls.every((enabled) => !enabled)).toBe(true);
  });

  it("given the piece and the flag are on and an update is unread > then the bell carries the dot", () => {
    vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "homeBankHeader,updatesHub");
    vi.stubEnv("EXPO_PUBLIC_ENABLE_CHAT_HUB", "1");
    render(createElement(HomeBankHeaderTop, {}));
    expect(screen.getByTestId("home-bank-header-unread")).toBeTruthy();
  });

  it("given every update is read > then no dot", () => {
    vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "homeBankHeader,updatesHub");
    vi.stubEnv("EXPO_PUBLIC_ENABLE_CHAT_HUB", "1");
    feed.state = { kind: "ready", items: [{ ...unreadItem, unread: false }] };
    render(createElement(HomeBankHeaderTop, {}));
    expect(screen.queryByTestId("home-bank-header-unread")).toBeNull();
  });
});
