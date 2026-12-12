// @vitest-environment happy-dom
/**
 * SummaryFrames in the Loopo look (`loopo` piece): each big frame is Loopo's
 * KPI card, the label on the card and the number, foot and bar in an inner
 * well. The small state frames and every press stay as they are, and without
 * the piece the big frames are the board's.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import SummaryFrames, { type SummaryTotal } from "./SummaryFrames";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

const totals: SummaryTotal[] = [
  {
    label: "Open claims",
    value: "19",
    unit: "claims",
    foot: "Oldest waiting since 02/12/2026",
    barLabel: "To send 7, submitted 12",
    segments: [
      { value: 7, color: "green" },
      { value: 12, color: "blue" },
    ],
  },
];

describe("SummaryFrames > the Loopo look", () => {
  it("given frame and loopo > then the big frame is Loopo's KPI card, its figure, foot and bar in the well", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,loopo");
    render(<SummaryFrames totals={totals} still />);

    const label = screen.getByText("Open claims");
    const card = label.parentElement;
    expect(card?.className).toContain("shadow-ggc-selected");
    const well = screen.getByText("19").closest(".bg-ggc-subtle");
    expect(well).not.toBeNull();
    expect(well?.contains(label)).toBe(false);
    expect(
      well?.contains(screen.getByText("Oldest waiting since 02/12/2026")),
    ).toBe(true);
    expect(
      well?.contains(
        screen.getByRole("img", { name: "To send 7, submitted 12" }),
      ),
    ).toBe(true);
  });

  it("given production's mix > then the big frame is the board's", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
      "frame,auth,errors,account,admin-users",
    );
    render(<SummaryFrames totals={totals} still />);

    expect(screen.getByText("19").closest(".bg-ggc-subtle")).toBeNull();
    expect(screen.getByText("Open claims").parentElement?.className).toContain(
      "px-6",
    );
  });
});
