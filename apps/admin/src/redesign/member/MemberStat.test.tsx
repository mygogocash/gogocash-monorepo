// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import MemberStat from "./MemberStat";

import { contrastRatio, drawnColour } from "@/redesign/testing/themeColours";

afterEach(cleanup);

describe("MemberStat > the red figure card (#5705)", () => {
  it("given the red tone > then light keeps the board's #F3C2AE line and #FFF8F5 fill; in dark the line is at least 3:1 on the card yet quieter than the figure, which reads 4.5:1", () => {
    render(
      <MemberStat
        icon="warning"
        label="Rejected"
        value="3"
        sub="by partners"
        tone="red"
      />,
    );
    const figure = screen.getByText("3");
    const card = figure.parentElement?.parentElement as Element;
    expect(drawnColour(card, "border", "light")).toBe("#f3c2ae");
    expect(drawnColour(card, "bg", "light")).toBe("#fff8f5");
    const fill = drawnColour(card, "bg", "dark");
    const line = contrastRatio(drawnColour(card, "border", "dark"), fill);
    const word = contrastRatio(drawnColour(figure, "text", "dark"), fill);
    expect(word).toBeGreaterThanOrEqual(4.5);
    expect(line).toBeGreaterThanOrEqual(3);
    expect(line).toBeLessThan(word);
  });
});
