// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { gridColumnsAt, gridRowsAt } from "@/redesign/testing/gridColumns";

import { KpiFrames } from "./PlatformNumbers";
import type { KpiFrame } from "./dashboardModel";

afterEach(cleanup);

const frames: KpiFrame[] = [
  {
    key: "conversions",
    label: "Conversions",
    lines: [
      {
        key: "conversions",
        value: "1,284",
        unit: "conversions",
        delta: { direction: "up", text: "Up 16.5%" },
      },
    ],
  },
  {
    key: "sales",
    label: "Sales through GoGoCash",
    lines: [
      {
        key: "THB",
        value: "2,480,320.00",
        unit: "THB",
        delta: { direction: "up", text: "Up 8.2%" },
      },
    ],
  },
  {
    key: "payout",
    label: "Total payout",
    lines: [
      {
        key: "THB",
        value: "96,412.50",
        unit: "THB",
        delta: { direction: "up", text: "Up 11.0%" },
      },
    ],
  },
  {
    key: "members",
    label: "New members",
    lines: [
      {
        key: "members",
        value: "312",
        unit: "members",
        delta: { direction: "down", text: "Down 8.5%" },
      },
    ],
  },
];

/** The frame (its bordered box) a label sits in. */
function frameOf(label: string): HTMLElement {
  const box = screen.getByText(label).parentElement;
  if (!box) throw new Error(`no frame for ${label}`);
  return box;
}

describe("KpiFrames", () => {
  it("given room for the board's row > then the four frames sit in one row at their own widths; else two to a row, never cut off", () => {
    render(<KpiFrames frames={frames} />);
    const grid = screen.getByText("Conversions").closest("div")?.parentElement;
    const row = grid?.className ?? "";
    expect(grid?.children).toHaveLength(4);
    // Two to a row below 960px of room, one row of four from it, at every
    // wider panel too (the frames stretch across the row).
    expect(gridRowsAt(row, 600, 4)).toEqual([2, 2]);
    for (const room of [960, 1309, 1549, 2400]) {
      expect(gridRowsAt(row, room, 4), `${room}px of room`).toEqual([4]);
      // Each frame is at least as wide as its own number: a 9-digit figure
      // widens its own frame instead of running past its border (#5707
      // review round 1, L3).
      expect(gridColumnsAt(row, room).floor).toBe("max-content");
    }
  });

  it("given a change > then each frame shows it under the number, as on the board", () => {
    render(<KpiFrames frames={frames} />);
    expect(screen.getByText("Up 16.5%")).toBeTruthy();
    expect(screen.getByText("Down 8.5%")).toBeTruthy();
    // One currency: the board's single big number, no list.
    expect(
      within(frameOf("Sales through GoGoCash")).queryByRole("list"),
    ).toBeNull();
  });

  it("given money in two currencies > then one line each, with its own unit and change, never one total", () => {
    const mixed: KpiFrame[] = [
      frames[0],
      {
        key: "sales",
        label: "Sales through GoGoCash",
        lines: [
          {
            key: "THB",
            value: "2,480,320.00",
            unit: "THB",
            delta: { direction: "up", text: "Up 8.2%" },
          },
          {
            key: "USD",
            value: "1,520.40",
            unit: "USD",
            delta: { direction: "up", text: "Up 8.6%" },
          },
        ],
      },
      frames[2],
      frames[3],
    ];
    render(<KpiFrames frames={mixed} />);
    const list = within(frameOf("Sales through GoGoCash")).getByRole("list", {
      name: "Sales through GoGoCash by currency",
    });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["2,480,320.00THBUp 8.2%", "1,520.40USDUp 8.6%"]);
  });

  it("given money that is not available > then the frame says so", () => {
    render(
      <KpiFrames
        frames={[frames[0], { ...frames[1], lines: [] }, frames[2], frames[3]]}
      />,
    );
    expect(
      within(frameOf("Sales through GoGoCash")).getByText("Not available"),
    ).toBeTruthy();
  });
});
