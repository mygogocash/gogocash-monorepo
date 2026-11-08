import { createElement } from "react";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Text } from "react-native";

import { SideScrollRow } from "@mobile/components/SideScrollRow";

function renderRow(props: { edge?: number; gap: number }) {
  const children = ["A", "B", "C"].map((label) => createElement(Text, { key: label }, label));
  return render(createElement(SideScrollRow, { ...props, children, testID: "row" }));
}

describe("SideScrollRow (one sideways row for logo, card, coupon and chip rows)", () => {
  it("given the new design's 16 edge > then it is a horizontal scroller that bleeds 16 past the page edge and pads its end by 16", () => {
    renderRow({ gap: 12 });
    const row = screen.getByTestId("row");
    expect(getComputedStyle(row).overflowX).toBe("auto");
    expect(getComputedStyle(row).marginRight).toBe("-16px");
    const content = row.firstElementChild as HTMLElement;
    expect(getComputedStyle(content).paddingRight).toBe("16px");
    expect(getComputedStyle(content).flexDirection).toBe("row");
    expect(getComputedStyle(content).gap).toBe("12px");
    expect(within(row).getAllByText(/^[ABC]$/)).toHaveLength(3);
  });

  it("given the bank Home's 24 edge > then the bleed and the end padding follow it", () => {
    renderRow({ edge: 24, gap: 20 });
    const row = screen.getByTestId("row");
    expect(getComputedStyle(row).marginRight).toBe("-24px");
    expect(getComputedStyle(row.firstElementChild as HTMLElement).paddingRight).toBe("24px");
  });
});
