import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ShopDirectoryPagination } from "@mobile/screens/discovery/ShopDirectoryPagination";

/*
 * The page bar under a list. The shop page now pages through every shop
 * (about 180 pages, owner 2026-10-11), so past 7 pages it shows the first,
 * the page in view and the last, with "…" between, and still fits a phone.
 */
function numbers(): string[] {
  return screen.getAllByRole("button").map((button) => button.textContent ?? "").filter((text) => /^\d+$/.test(text));
}

describe("ShopDirectoryPagination", () => {
  it("given 3 pages > then every number, as today", () => {
    render(createElement(ShopDirectoryPagination, { activePage: 2, onChangePage: vi.fn(), totalPages: 3 }));

    expect(numbers()).toEqual(["1", "2", "3"]);
    expect(screen.queryByText("…")).toBeNull();
  });

  it("given 182 pages on page 50 > then 1 … 50 … 182, and a tap moves there", () => {
    const onChangePage = vi.fn();
    render(createElement(ShopDirectoryPagination, { activePage: 50, onChangePage, totalPages: 182 }));

    expect(numbers()).toEqual(["1", "50", "182"]);
    expect(screen.getAllByText("…")).toHaveLength(2);
    fireEvent.click(screen.getByText("182"));
    expect(onChangePage).toHaveBeenCalledWith(182);
  });
});
