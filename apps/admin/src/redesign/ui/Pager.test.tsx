// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import Pager, { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "./Pager";

afterEach(() => {
  cleanup();
});

function renderPager(
  placement: "below" | "inside",
  over: Partial<Parameters<typeof Pager>[0]> = {},
) {
  const onPageChange = vi.fn();
  const onPageSizeChange = vi.fn();
  render(
    <Pager
      title="Claims"
      placement={placement}
      page={1}
      pageSize={25}
      total={80}
      onPageChange={onPageChange}
      onPageSizeChange={onPageSizeChange}
      {...over}
    />,
  );
  return { onPageChange, onPageSizeChange };
}

describe("kit Pager", () => {
  it("defaults to 25 rows with the choices 10, 25 and 50", () => {
    expect(DEFAULT_PAGE_SIZE).toBe(25);
    expect([...PAGE_SIZE_OPTIONS]).toEqual([10, 25, 50]);
  });

  for (const placement of ["below", "inside"] as const) {
    describe(`placement ${placement}`, () => {
      it("offers Show with 10, 25 and 50, and reports the choice", () => {
        const { onPageSizeChange } = renderPager(placement);
        const nav = screen.getByRole("navigation", { name: "Claims pages" });
        const show = within(nav).getByLabelText("Show") as HTMLSelectElement;
        expect(show.value).toBe("25");
        expect(Array.from(show.options).map((option) => option.value)).toEqual([
          "10",
          "25",
          "50",
        ]);
        expect(show.disabled).toBe(false);
        fireEvent.change(show, { target: { value: "50" } });
        expect(onPageSizeChange).toHaveBeenCalledWith(50);
      });

      it("shows the range, the page and moves with Previous and Next", () => {
        const { onPageChange } = renderPager(placement, { page: 2 });
        expect(screen.getByText("Showing 26 to 50 of 80 results")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Next" }));
        expect(onPageChange).toHaveBeenCalledWith(3);
        fireEvent.click(screen.getByRole("button", { name: "Previous" }));
        expect(onPageChange).toHaveBeenCalledWith(1);
      });

      it("draws Show, Previous and Next 36px high, the boxed-control size D1 gives pagers (#5812 review r2, L3)", () => {
        renderPager(placement, { page: 2 });
        const nav = screen.getByRole("navigation", { name: "Claims pages" });
        const boxes = [
          within(nav).getByLabelText("Show"),
          within(nav).getByRole("button", { name: "Previous" }),
          within(nav).getByRole("button", { name: "Next" }),
        ];
        for (const box of boxes) {
          const classes = (box.getAttribute("class") ?? "").split(/\s+/);
          expect(classes).toContain("h-9");
          expect(classes).not.toContain("h-8");
        }
      });

      it("keeps a size the page chose that is off the list, sorted in", () => {
        renderPager(placement, { pageSize: 20 });
        const show = screen.getByLabelText("Show") as HTMLSelectElement;
        expect(Array.from(show.options).map((o) => o.value)).toEqual([
          "10",
          "20",
          "25",
          "50",
        ]);
      });

      // A Show that cannot change anything is drawn off, never live and
      // silent (#5812 review r3, L6).
      it("draws Show disabled when the page passes no size handler, and live when it does", () => {
        render(
          <Pager
            title="No size"
            placement={placement}
            page={1}
            pageSize={25}
            total={80}
            onPageChange={vi.fn()}
          />,
        );
        const off = within(
          screen.getByRole("navigation", { name: "No size pages" }),
        ).getByLabelText("Show") as HTMLSelectElement;
        expect(off.disabled).toBe(true);
        renderPager(placement);
        const live = within(
          screen.getByRole("navigation", { name: "Claims pages" }),
        ).getByLabelText("Show") as HTMLSelectElement;
        expect(live.disabled).toBe(false);
      });
    });
  }
});
