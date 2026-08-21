// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import SearchBar from "./SearchBar";

afterEach(cleanup);

describe("SearchBar", () => {
  it("given default classes > then allows shrinking below 200px on a phone", () => {
    render(<SearchBar aria-label="Search" />);
    const input = screen.getByLabelText("Search");
    expect(input.className).toContain("min-w-0");
    expect(input.className).toContain("w-full");
    expect(input.className).not.toContain("min-w-[200px]");
  });
});
