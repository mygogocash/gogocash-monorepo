// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import SortByDropdown from "./SortByDropdown";

afterEach(cleanup);

describe("SortByDropdown", () => {
  it("given default classes > then can shrink on a phone instead of a 124px floor", () => {
    render(
      <SortByDropdown aria-label="Sort">
        <option value="a">A</option>
      </SortByDropdown>,
    );
    const select = screen.getByLabelText("Sort");
    expect(select.className).toContain("min-w-0");
    expect(select.className).toContain("w-full");
    expect(select.className).not.toContain("min-w-[124px]");
  });

  // 13 classic screens use the default; the frame tone is opt-in (#5809 r1 M2).
  it("given no tone > then draws the classic classes, unchanged", () => {
    render(
      <SortByDropdown aria-label="Sort" className="extra">
        <option value="a">A</option>
      </SortByDropdown>,
    );
    expect(screen.getByLabelText("Sort").className).toBe(
      "h-9 w-full max-w-full min-w-0 rounded-lg border border-gray-300 bg-white px-2 text-xs text-gray-500 sm:w-auto dark:border-gray-600 dark:bg-gray-900 dark:text-gray-400 extra",
    );
  });

  it("given tone ggc > then draws the frame's ggc classes", () => {
    render(
      <SortByDropdown aria-label="Sort" tone="ggc">
        <option value="a">A</option>
      </SortByDropdown>,
    );
    expect(screen.getByLabelText("Sort").className).toBe(
      "rounded-ggc-md border-ggc-line-strong bg-ggc-field text-ggc-ink-muted text-ggc-caption h-9 w-full max-w-full min-w-0 border px-2 sm:w-auto ",
    );
  });
});
