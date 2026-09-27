import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  cards: [] as { questId: string }[],
  status: "ready" as string,
  openLink: vi.fn(),
}));

vi.mock("@mobile/quest/questListResource", () => ({
  useLiveQuests: () => ({ cards: state.cards, status: state.status, refresh: vi.fn() }),
}));
vi.mock("@mobile/navigation/useOpenCustomerV2Link", () => ({
  useOpenCustomerV2Link: () => state.openLink,
}));

import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import {
  HomeV2QuestBadge,
  questBadgeCount,
  resetQuestBadgeNudges,
} from "@mobile/screens/home/HomeV2QuestBadge";

describe("questBadgeCount", () => {
  it("shows only a real live count", () => {
    expect(questBadgeCount("ready", 2)).toBe(2);
    expect(questBadgeCount("ready", 0)).toBeNull();
    expect(questBadgeCount("loading", 3)).toBeNull();
    expect(questBadgeCount("error", 3)).toBeNull();
    expect(questBadgeCount("fixtures", 3)).toBeNull();
  });
});

describe("HomeV2QuestBadge", () => {
  beforeEach(() => {
    resetSessionEntrances();
    resetQuestBadgeNudges();
    state.openLink.mockClear();
    state.cards = [];
    state.status = "ready";
  });

  it("shows the live quest count and opens GoGoQuest", () => {
    state.cards = [{ questId: "q1" }, { questId: "q2" }];
    render(<HomeV2QuestBadge />);
    const badge = screen.getByRole("link", { name: "GoGoQuest, 2 live quests" });
    expect(screen.getByText("2")).toBeTruthy();
    fireEvent.click(badge);
    expect(state.openLink).toHaveBeenCalledWith("/quest");
  });

  it("is the trophy alone while loading or with nothing live", () => {
    state.status = "loading";
    const view = render(<HomeV2QuestBadge />);
    expect(screen.getByRole("link", { name: "GoGoQuest" })).toBeTruthy();
    expect(screen.queryByText(/\d/)).toBeNull();

    state.status = "ready";
    state.cards = [{ questId: "q1" }];
    view.rerender(<HomeV2QuestBadge />);
    expect(screen.getByRole("link", { name: "GoGoQuest, 1 live quest" })).toBeTruthy();
  });
});
