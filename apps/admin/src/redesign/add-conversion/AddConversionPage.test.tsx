// @vitest-environment happy-dom
/**
 * Add conversion, switched off (leftover-pages canvas board, #3114 S1): the
 * page only explains the change and points to Give rewards.
 */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import AddConversionPage from "./AddConversionPage";

afterEach(() => {
  cleanup();
});

describe("AddConversionPage", () => {
  it("says adding by hand is off and links to Give rewards, with no form", () => {
    const { container } = render(<AddConversionPage />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Add conversion" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("heading", {
        level: 2,
        name: "Adding conversions by hand is switched off",
      }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Orders come only from partner records. To pay a member by hand, give them a reward instead.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Give rewards" }).getAttribute("href"),
    ).toBe("/reward");
    // No form at all, named or not, and Give rewards is the only control.
    expect(container.querySelector("form")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    const controls = container.querySelectorAll(
      "a[href], button, input, select, textarea, [tabindex]:not([tabindex='-1'])",
    );
    expect(Array.from(controls, (el) => el.textContent?.trim())).toEqual([
      "Give rewards",
    ]);
  });
});
