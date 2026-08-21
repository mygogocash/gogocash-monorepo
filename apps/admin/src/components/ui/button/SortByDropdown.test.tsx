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
});
