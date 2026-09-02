import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CustomerQuestListScreen } from "@mobile/screens/CustomerQuestListScreen";
import type { QuestListCard } from "@mobile/quest/questListMapper";

/**
 * The quest chooser — the one new screen in the sponsor-quest work.
 *
 * It exists only when more than one quest is live. With a single quest running
 * the Quest tab still opens that quest directly, so this screen never appears
 * for the eleven months a year when only the monthly campaign runs.
 */
const ggq: QuestListCard = {
  questId: "quest-ggq",
  kind: "ggq",
  bannerUri: "https://cdn.example/ggq.png",
  prizeTotal: 3000,
  currency: "THB",
  windowLabel: "16 Aug – 15 Sep",
  windowProgress: 0.57,
};

const sponsor: QuestListCard = {
  questId: "quest-sponsor",
  kind: "sponsor",
  bannerUri: "https://cdn.example/sponsor.png",
  description: "Shop at Lotus's and win.",
  prizeTotal: 5000,
  currency: "THB",
  windowLabel: "2–12 Sep",
  windowProgress: 0.08,
};

function renderScreen(extra: Record<string, unknown> = {}) {
  return render(
    createElement(CustomerQuestListScreen, {
      cards: [ggq, sponsor],
      ...extra,
    } as never),
  );
}

describe("CustomerQuestListScreen", () => {
  it("given two live quests > then it says how many are running", () => {
    renderScreen();

    expect(screen.getByText("2 quests running now")).toBeTruthy();
  });

  it("given two live quests > then both cards are drawn", () => {
    renderScreen();

    expect(screen.getByText("฿3,000")).toBeTruthy();
    expect(screen.getByText("฿5,000")).toBeTruthy();
    expect(screen.getByText("Shop at Lotus's and win.")).toBeTruthy();
  });

  it("given the server's order > then the cards keep it", () => {
    // GoGoQuest first, sponsors after. The server fixes that order and it is
    // stable by construction, so a card cannot move out from under a thumb.
    renderScreen();

    const windows = screen.getAllByText(/Sep/).map((node) => node.textContent);

    expect(windows).toEqual(["16 Aug – 15 Sep", "2–12 Sep"]);
  });

  it("given a card is tapped > then that quest is opened, not the other one", () => {
    const onOpenQuest = vi.fn();
    renderScreen({ onOpenQuest });

    fireEvent.click(screen.getByText("Shop at Lotus's and win."));

    expect(onOpenQuest).toHaveBeenCalledWith("quest-sponsor");
  });

  it("given a known place in a quest > then that card shows it and the other does not", () => {
    // Ranks arrive per quest. A card with no rank yet shows Play alone rather
    // than borrowing the other quest's number.
    renderScreen({ rankByQuestId: { "quest-sponsor": "4th" } });

    expect(screen.getByText("4th")).toBeTruthy();
    expect(screen.getAllByText("Play")).toHaveLength(2);
  });
});
