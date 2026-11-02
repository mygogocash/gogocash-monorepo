// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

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
});
