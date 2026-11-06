// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  contrastRatio,
  drawnColour,
  ggcColour,
} from "@/redesign/testing/themeColours";

import ShareTable from "./ShareTable";
import type { LogoTone, ShareRow } from "./dashboardModel";

afterEach(cleanup);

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
