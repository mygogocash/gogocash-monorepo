// @vitest-environment happy-dom
/**
 * The Platform dashboard's number frames in the Loopo look (`loopo` piece):
 * Loopo's KPI card, with the label on the card, the figure in an inner well
 * and the change as Loopo's pill. Without the piece the frames are the
 * board's, unchanged.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { KpiFrames } from "./PlatformNumbers";
import type { KpiFrame } from "./dashboardModel";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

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

describe("KpiFrames > the Loopo look", () => {
  it("given frame and loopo > then each frame is Loopo's KPI card, the figure in its well", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,loopo");
    render(<KpiFrames frames={frames} />);

    const label = screen.getByText("Conversions");
    const card = label.parentElement;
    expect(card?.className).toContain("shadow-ggc-selected");
    const well = screen.getByText("1,284").closest(".bg-ggc-subtle");
    expect(well).not.toBeNull();
    expect(card?.contains(well)).toBe(true);
    expect(well?.contains(label)).toBe(false);
  });

  it("given frame and loopo > then each change is Loopo's pill, keeping its words", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,loopo");
    render(<KpiFrames frames={frames} />);

    expect(screen.getByText("Up 16.5%").getAttribute("data-direction")).toBe(
      "up",
    );
    expect(screen.getByText("Down 8.5%").getAttribute("data-direction")).toBe(
      "down",
    );
  });

  it("given production's mix > then the frames and changes are the board's", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
      "frame,auth,errors,account,admin-users",
    );
    render(<KpiFrames frames={frames} />);

    expect(screen.getByText("Up 16.5%").getAttribute("data-direction")).toBe(
      null,
    );
    expect(screen.getByText("1,284").closest(".bg-ggc-subtle")).toBeNull();
  });
});
