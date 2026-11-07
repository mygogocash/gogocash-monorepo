// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  contrastRatio,
  drawnColour,
  ggcColour,
} from "@/redesign/testing/themeColours";

import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { cardParts, stackedCard } from "@/redesign/testing/stackedCard";
import { moreDetailsColumns } from "@/redesign/testing/stackedViewport";

import ShareTable from "./ShareTable";
import type { LogoTone, ShareRow } from "./dashboardModel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function row(
  name: string,
  initials: string,
  tone: LogoTone,
  payout: string[] = ["10.00 THB"],
): ShareRow {
  return {
    key: name,
    name,
    conversions: "1",
    share: "10%",
    sharePct: 10,
    payout,
    logo: { initials, tone, url: null },
  };
}

describe("ShareTable > Total payout", () => {
  it("given a row with money in two currencies > then one line each, never one total", () => {
    render(
      <ShareTable
        title="Top brands"
        first="Brand"
        rows={[row("Klook", "K", "plus", ["100.00 THB", "1.50 USD"])]}
        emptyText="None"
      />,
    );
    const cell = screen.getByText("100.00 THB").parentElement as HTMLElement;
    expect(within(cell).getByText("1.50 USD")).toBeTruthy();
    expect(cell.textContent).toBe("100.00 THB1.50 USD");
  });

  it("given a row whose money is not available > then it says so", () => {
    render(
      <ShareTable
        title="Top brands"
        first="Brand"
        rows={[row("Agoda", "A", "violet", [])]}
        emptyText="None"
      />,
    );
    expect(screen.getByText("Not available")).toBeTruthy();
  });
});

describe("ShareTable below 768px (#5707 S12)", () => {
  it("draws one card per row under the list's h2, with its conversions, share and payout, and View all in reach", () => {
    stubViewportWidth(PHONE_WIDTH);
    render(
      <ShareTable
        title="Top brands"
        first="Brand"
        rows={[
          row("Klook", "K", "plus", ["100.00 THB", "1.50 USD"]),
          row("Agoda", "A", "violet", []),
        ]}
        emptyText="None"
        viewAllHref="/conversions"
      />,
    );
    expect(screen.queryByRole("table")).toBeNull();
    const list = screen.getByRole("list", { name: "Top brands" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);

    const klook = stackedCard(list, "Brand Klook");
    expect(klook.heading.tagName).toBe("H3");
    expect(klook.fact("conversions").textContent).toBe("1");
    expect(klook.fact("share").textContent).toContain("10%");
    expect(klook.fact("payout").textContent).toBe("100.00 THB1.50 USD");
    expect(stackedCard(list, "Brand Agoda").fact("payout").textContent).toBe(
      "Not available",
    );
    expect(
      screen.getByRole("link", { name: "View all: Top brands" }),
    ).toBeTruthy();
  });

  it("tells two rows with one name apart by the row's own words, and opens no More details on a repeat of the heading (review round 1, L1 and L3)", () => {
    stubViewportWidth(PHONE_WIDTH);
    render(
      <ShareTable
        title="Top brands"
        first="Brand"
        rows={[
          { ...row("Shopee TH", "S", "warm"), tieBreak: "involve offer 1" },
          { ...row("Shopee TH", "S", "blue"), tieBreak: "involve offer 9" },
          { ...row("Klook", "K", "plus"), tieBreak: "involve offer 4" },
        ]}
        emptyText="None"
      />,
    );
    const list = screen.getByRole("list", { name: "Top brands" });
    const cards = within(list).getAllByRole("listitem");
    expect(cards.map((item) => cardParts(item).heading.textContent)).toEqual([
      "Brand Shopee TH, involve offer 1",
      "Brand Shopee TH, involve offer 9",
      "Brand Klook",
    ]);
    // The name column holds only the name (and its logo), so the card leaves
    // it off and draws no More details at all.
    for (const card of cards) expect(moreDetailsColumns(card)).toEqual([]);
  });

  it("keeps the table from 768px", () => {
    stubViewportWidth(768);
    render(
      <ShareTable
        title="By partner"
        first="Partner"
        rows={[row("Involve", "I", "blue")]}
        emptyText="None"
      />,
    );
    expect(screen.getByRole("table", { name: "By partner" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "By partner" })).toBeNull();
  });
});

// The board's letter tiles: each tone draws its border in its own light line.
const BOARD_LINES: Array<[LogoTone, string]> = [
  ["warm", "border-ggc-notice-line"],
  ["blue", "border-[#C9D8F5]"],
  ["violet", "border-[#DDD3F3]"],
  ["plus", "border-[#F5C7DC]"],
  ["gold", "border-[#EDDFA6]"],
  ["plain", "border-ggc-line"],
];

describe("ShareTable > letter tiles", () => {
  it.each(BOARD_LINES)(
    "given the %s tone > then the tile's border is the board's line (%s)",
    (tone, line) => {
      render(
        <ShareTable
          title="Top brands"
          first="Brand"
          rows={[row("Shopee TH", "S", tone)]}
          emptyText="None"
        />,
      );
      expect(screen.getByText("S").className).toContain(line);
    },
  );

  // #5705: the four board lines are light pastels, which glare on a dark tile.
  // In dark each tone draws its own line: at least 3:1 on the tile's fill and
  // on the table row around it, yet quieter than the tile's letters, as the
  // pastel is in light.
  it.each([
    ["blue", "#c9d8f5"],
    ["violet", "#ddd3f3"],
    ["plus", "#f5c7dc"],
    ["gold", "#eddfa6"],
  ] as const)(
    "given the %s tone in dark > then its line is at least 3:1 on the fill and the row yet quieter than the letters, and light keeps %s",
    (tone, light) => {
      render(
        <ShareTable
          title="Top brands"
          first="Brand"
          rows={[row("Shopee TH", "S", tone)]}
          emptyText="None"
        />,
      );
      const tile = screen.getByText("S");
      expect(drawnColour(tile, "border", "light")).toBe(light);
      const fill = drawnColour(tile, "bg", "dark");
      const line = drawnColour(tile, "border", "dark");
      const word = contrastRatio(drawnColour(tile, "text", "dark"), fill);
      expect(word).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(line, fill)).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(line, fill)).toBeLessThan(word);
      expect(
        contrastRatio(line, ggcColour("surface", "dark")),
      ).toBeGreaterThanOrEqual(3);
    },
  );
});
