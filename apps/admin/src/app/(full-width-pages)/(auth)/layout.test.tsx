// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import AuthLayout from "./layout";

describe("auth layout (#5705, ux-audit P3-24)", () => {
  afterEach(cleanup);

  it("puts the page on the ggc page colour, which follows the day and night choice, not a navy gray", () => {
    const { container } = render(
      <AuthLayout>
        <p>child</p>
      </AuthLayout>,
    );
    expect(screen.getByText("child")).toBeTruthy();
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toContain("bg-ggc-page");
    expect(root.className).not.toMatch(/gray|white|blue/);
  });

  it("draws no floating theme button over the form", () => {
    const { container } = render(
      <AuthLayout>
        <p>child</p>
      </AuthLayout>,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(container.querySelector(".fixed")).toBeNull();
  });
});
