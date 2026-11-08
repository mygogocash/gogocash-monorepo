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

  // 13 classic screens use the default; the frame tone is opt-in (#5809 r1 M2).
  it("given no tone > then draws the classic classes, unchanged", () => {
    render(<SearchBar aria-label="Search" className="extra" />);
    expect(screen.getByLabelText("Search").className).toBe(
      "focus:border-brand-300 focus:ring-brand-500/10 h-9 w-full max-w-full min-w-0 rounded-lg border border-gray-300 bg-white px-2 text-xs text-gray-500 placeholder:text-gray-400 focus:ring-3 focus:outline-none sm:w-auto dark:border-gray-600 dark:bg-gray-900 dark:text-gray-400 dark:placeholder:text-gray-500 extra",
    );
  });

  it("given tone ggc > then draws the frame's ggc classes", () => {
    render(<SearchBar aria-label="Search" tone="ggc" />);
    expect(screen.getByLabelText("Search").className).toBe(
      "rounded-ggc-md border-ggc-line-strong bg-ggc-field text-ggc-ink placeholder:text-ggc-ink-faint text-ggc-caption focus-visible:outline-ggc-focus h-9 w-full max-w-full min-w-0 border px-2 focus-visible:outline-2 sm:w-auto ",
    );
  });
});
