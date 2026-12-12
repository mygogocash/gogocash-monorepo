// @vitest-environment happy-dom
/**
 * The section overviews' tiles in the Loopo look (`loopo` piece): Loopo's KPI
 * card, with the label on the card and the number and its lines in an inner
 * well. The tile still opens its page; without the piece it is the board's.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OverviewTile } from "./OverviewTiles";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

function tile() {
  return (
    <ul>
      <OverviewTile
        label="Withdraw requests"
        href="/withdraw"
        value={42}
        unit="waiting"
        lines={["Oldest since 09/12/2026"]}
      />
    </ul>
  );
}

describe("OverviewTile > the Loopo look", () => {
  it("given frame and loopo > then it is Loopo's KPI card that still opens its page", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,loopo");
    render(tile());

    const link = screen.getByRole("link");
    expect(link.getAttribute("href")).toBe("/withdraw");
    expect(link.className).toContain("shadow-ggc-selected");
    const well = screen.getByText("42").closest(".bg-ggc-subtle");
    expect(well).not.toBeNull();
    expect(well?.contains(screen.getByText("Oldest since 09/12/2026"))).toBe(
      true,
    );
    expect(well?.contains(screen.getByText("Withdraw requests"))).toBe(false);
  });

  it("given production's mix > then it is the board's tile", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
      "frame,auth,errors,account,admin-users",
    );
    render(tile());

    expect(screen.getByRole("link").className).not.toContain(
      "shadow-ggc-selected",
    );
    expect(screen.getByText("42").closest(".bg-ggc-subtle")).toBeNull();
  });
});
