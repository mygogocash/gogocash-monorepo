// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { KpiFrames } from "./PlatformNumbers";
import type { KpiFrame } from "./dashboardModel";

afterEach(cleanup);

const frames: KpiFrame[] = [
  {
    key: "conversions",
    label: "Conversions",
    value: "1,284",
    unit: "conversions",
    delta: { direction: "up", text: "Up 16.5%" },
  },
  {
    key: "sales",
    label: "Sales through GoGoCash",
    value: "2,480,320.00",
    unit: "THB",
    delta: { direction: "up", text: "Up 8.2%" },
  },
  {
    key: "payout",
    label: "Total payout",
    value: "96,412.50",
    unit: "THB",
    delta: { direction: "up", text: "Up 11.0%" },
  },
  {
    key: "members",
    label: "New members",
    value: "312",
    unit: "members",
    delta: { direction: "down", text: "Down 8.5%" },
  },
];

describe("KpiFrames", () => {
  it("given room for the board's row > then the four frames sit in one row at their own widths; else two to a row, never cut off", () => {
    render(<KpiFrames frames={frames} />);
    const grid = screen.getByText("Conversions").closest("div")?.parentElement;
    const classes = (grid?.className ?? "").split(/\s+/);
    expect(classes).toContain("grid-cols-2");
    expect(classes).toContain(
      "@min-[960px]:grid-cols-[repeat(4,minmax(max-content,1fr))]",
    );
  });

  it("given a change > then each frame shows it under the number, as on the board", () => {
    render(<KpiFrames frames={frames} />);
    expect(screen.getByText("Up 16.5%")).toBeTruthy();
    expect(screen.getByText("Down 8.5%")).toBeTruthy();
  });
});
