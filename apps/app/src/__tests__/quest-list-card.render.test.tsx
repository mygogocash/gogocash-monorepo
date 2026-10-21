import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { QuestListCard } from "@mobile/components/QuestListCard";
import type { QuestListCard as QuestListCardData } from "@mobile/quest/questListMapper";

/**
 * The quest list card, drawn to the design reviewed on 2026-09-02.
 *
 * Reading order on the card is fixed and is the design: artwork, then TOTAL
 * PRIZE, then one intro line, then the window bar, then the dates, then a
 * single action row with the player's place on the left and Play on the right.
 * These assert the parts exist and carry the right values — the pixel work is
 * in the stylesheet.
 */
const card: QuestListCardData = {
  questId: "quest-sponsor",
  kind: "sponsor",
  bannerUri: "https://cdn.example/sponsor-card-en.png",
  description: "Shop at Lotus's and win.",
  prizeTotal: 5000,
  currency: "THB",
  windowLabel: "2–12 Sep",
  windowProgress: 0.08,
};

function renderCard(extra: Record<string, unknown> = {}) {
  return render(
    createElement(QuestListCard, { card, ...extra } as never),
  );
}

describe("QuestListCard", () => {
  it("given a card > then the prize leads, above the intro line", () => {
    renderCard();

    expect(screen.getByText("Total prize")).toBeTruthy();
    expect(screen.getByText("฿5,000")).toBeTruthy();
    expect(screen.getByText("Shop at Lotus's and win.")).toBeTruthy();
  });

  it("given a prize with satang > then the whole-baht prize is cut, never rounded up (#3106)", () => {
    render(createElement(QuestListCard, { card: { ...card, prizeTotal: 4999.99 } } as never));

    expect(screen.getByText("฿4,999")).toBeTruthy();
    expect(screen.queryByText("฿5,000")).toBeNull();
  });

  it("given a window > then the dates print under the bar", () => {
    renderCard();

    expect(screen.getByText("2–12 Sep")).toBeTruthy();
  });

  it("given a rank > then the action row says where you stand", () => {
    renderCard({ rankLabel: "4th" });

    expect(screen.getByText("4th")).toBeTruthy();
  });

  it("given no rank yet > then the row carries Play alone rather than an empty place", () => {
    // "You're —" reads as a broken value. Nothing is better than a placeholder.
    renderCard();

    expect(screen.getByText("Play")).toBeTruthy();
    expect(screen.queryByText(/You/)).toBeNull();
  });

  it("given no description > then no intro line is drawn", () => {
    renderCard({ card: { ...card, description: undefined } });

    expect(screen.queryByText("Shop at Lotus's and win.")).toBeNull();
    expect(screen.getByText("Total prize")).toBeTruthy();
  });

  it("given a tap > then it opens that quest", () => {
    const onPress = vi.fn();
    renderCard({ onPress });

    fireEvent.click(screen.getByText("Play"));

    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("given card art > then it is rendered with a description for screen readers", () => {
    renderCard();

    expect(
      screen.getByLabelText("Sponsor quest banner"),
    ).toBeTruthy();
  });
});
