// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import ShareTable from "./ShareTable";
import type { LogoTone, ShareRow } from "./dashboardModel";

afterEach(cleanup);

function row(name: string, initials: string, tone: LogoTone): ShareRow {
  return {
    key: name,
    name,
    conversions: "1",
    share: "10%",
    sharePct: 10,
    payout: "10.00 THB",
    logo: { initials, tone, url: null },
  };
}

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
