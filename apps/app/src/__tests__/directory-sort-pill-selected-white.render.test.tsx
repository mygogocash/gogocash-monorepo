import { createElement, useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { DirectorySearchPanel } from "@mobile/screens/discovery/DirectorySearchPanel";
import { lightColors } from "@mobile/theme/colorPalettes";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

const SORT_PILLS = [
  { label: "All", value: "all" },
  { label: "Popular", value: "popular" },
  { label: "Highest Cashback", value: "highest_cashback" },
] as const;

function hexChannels(hex: string): { r: number; g: number; b: number } {
  const normalized = hex.replace("#", "");
  return {
    r: Number.parseInt(normalized.slice(0, 2), 16),
    g: Number.parseInt(normalized.slice(2, 4), 16),
    b: Number.parseInt(normalized.slice(4, 6), 16),
  };
}

function cssRgb(value: string): { r: number; g: number; b: number } {
  const match = value.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/);
  if (!match) throw new Error(`unparsed color: ${value}`);
  return { r: Number(match[1]), g: Number(match[2]), b: Number(match[3]) };
}

function Panel() {
  const [sort, setSort] = useState("all");
  return createElement(DirectorySearchPanel, {
    activeSort: sort,
    onSearchChange: () => undefined,
    onSelectSort: setSort,
    resultsLabel: "6 brands",
    searchLabel: "Search partners",
    searchPlaceholder: "Search partners",
    searchValue: "",
    sortLabel: "Sort by:",
    sortPills: SORT_PILLS,
  });
}

function mount() {
  return render(createElement(ThemeProvider, {}, createElement(Panel)));
}

describe("DirectorySearchPanel selected sort pill", () => {
  it("selected Sort by label is white on the brand-green fill", () => {
    mount();

    const selected = screen.getByRole("button", { name: "All" });
    const idle = screen.getByRole("button", { name: "Popular" });
    expect(cssRgb(getComputedStyle(selected).backgroundColor)).toEqual(
      hexChannels(lightColors.primary),
    );
    expect(
      cssRgb(getComputedStyle(selected.querySelector("div") ?? selected).color),
    ).toEqual(hexChannels(lightColors.onPrimary));

    fireEvent.click(idle);
    const nowSelected = screen.getByRole("button", { name: "Popular" });
    expect(cssRgb(getComputedStyle(nowSelected).backgroundColor)).toEqual(
      hexChannels(lightColors.primary),
    );
    const label = nowSelected.querySelector("div");
    expect(cssRgb(getComputedStyle(label ?? nowSelected).color)).toEqual(
      hexChannels(lightColors.onPrimary),
    );
  });
});
