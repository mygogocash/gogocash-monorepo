import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * The Quest band's tabs (Leaderboard · Tasks · How to earn points) each got an
 * equal third of the track. "How to earn points" in 14 bold does not fit a
 * third of a phone, so it wrapped onto a second line inside the 36-high pill:
 * the pill showed "How to earn point", its words pinned to the top edge.
 * A tab now sizes to its label first and shares only the spare width, and a
 * label never wraps (it shrinks a little before it would, e.g. in Thai).
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { GuideSegmented } from "@mobile/design/guide/GuideBlocks";

const TABS = [
  { label: "Leaderboard", value: "leaderboard" },
  { label: "Tasks", value: "tasks" },
  { label: "How to earn points", value: "how" },
] as const;

function renderTabs(value: (typeof TABS)[number]["value"] = "how") {
  render(createElement(GuideSegmented, { onChange: () => {}, options: TABS, tone: "onBand", value }));
}

describe("GuideSegmented fits its labels", () => {
  it.each(TABS.map((tab) => tab.label))("%s stays on one line", (label) => {
    renderTabs();
    const words = screen.getByText(label);
    expect(getComputedStyle(words).whiteSpace).toBe("nowrap");
  });

  it("a long label's tab is not squeezed into an equal share (it sizes to its words first)", () => {
    renderTabs();
    for (const tab of screen.getAllByRole("tab")) {
      expect(getComputedStyle(tab).flexBasis).toBe("auto");
    }
  });

  it("the selected tab is still marked and every tab is still a tab", () => {
    renderTabs("how");
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(3);
    expect(tabs[2].getAttribute("aria-selected")).toBe("true");
  });
});
