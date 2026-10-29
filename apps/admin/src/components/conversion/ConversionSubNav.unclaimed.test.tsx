// @vitest-environment happy-dom
/**
 * #3108 slice 3: Conversion management has an Unclaimed tab of its own. It is
 * a sub-nav tab only, with no sidebar row (frameNav pins the sidebar at 80).
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const navState = { pathname: "/conversion/unclaimed" };

vi.mock("next/navigation", () => ({
  usePathname: () => navState.pathname,
  useSearchParams: () => new URLSearchParams(),
}));

import ConversionSubNav from "./ConversionSubNav";

describe("ConversionSubNav > Unclaimed (#3108 slice 3)", () => {
  afterEach(() => {
    cleanup();
    navState.pathname = "/conversion/unclaimed";
  });

  it("marks Unclaimed as the current tab, and no list or Held tab as current", () => {
    render(<ConversionSubNav />);

    const unclaimed = screen.getByRole("tab", { name: "Unclaimed" });
    expect(unclaimed.getAttribute("href")).toBe("/conversion/unclaimed");
    expect(unclaimed.getAttribute("aria-selected")).toBe("true");
    expect(
      screen
        .getByRole("tab", { name: "Conversion Lists" })
        .getAttribute("aria-selected"),
    ).toBe("false");
    expect(
      screen.getByRole("tab", { name: "Held" }).getAttribute("aria-selected"),
    ).toBe("false");
  });
});
