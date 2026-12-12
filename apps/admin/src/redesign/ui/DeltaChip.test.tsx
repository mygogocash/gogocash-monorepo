// @vitest-environment happy-dom
/**
 * The DeltaChip, Loopo's change pill on the ggc tokens: up in the accent with
 * the triangle pointing up, down in the danger tone with it turned over, and
 * no change with no triangle. The words are the page's own.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import DeltaChip from "./DeltaChip";

afterEach(cleanup);

describe("DeltaChip", () => {
  it("given up > then it is the accent pill with the triangle pointing up", () => {
    render(<DeltaChip direction="up">Up 8.2%</DeltaChip>);
    const chip = screen.getByText("Up 8.2%");
    expect(chip.className).toContain("bg-ggc-accent-soft");
    expect(chip.className).toContain("text-ggc-accent-strong");
    const triangle = chip.querySelector("svg");
    expect(triangle).not.toBeNull();
    expect(triangle?.getAttribute("aria-hidden")).toBe("true");
    expect(triangle?.getAttribute("class") ?? "").not.toContain("rotate-180");
  });

  it("given down > then it is the danger pill with the triangle turned over", () => {
    render(<DeltaChip direction="down">Down 3.1%</DeltaChip>);
    const chip = screen.getByText("Down 3.1%");
    expect(chip.className).toContain("bg-ggc-danger-soft");
    expect(chip.querySelector("svg")?.getAttribute("class")).toContain(
      "rotate-180",
    );
  });

  it("given no change > then it is the quiet pill with no triangle", () => {
    render(<DeltaChip direction="flat">No change</DeltaChip>);
    const chip = screen.getByText("No change");
    expect(chip.className).toContain("bg-ggc-subtle");
    expect(chip.querySelector("svg")).toBeNull();
  });
});
