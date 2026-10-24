// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import MemberCell from "./MemberCell";

afterEach(() => {
  cleanup();
});

describe("redesign MemberCell", () => {
  it("shows the full name in body-strong, never mono", () => {
    render(<MemberCell name="Somchai Jaidee" id="66f1c2a9e4b07d3a1c5e8f20" />);
    const name = screen.getByText("Somchai Jaidee");
    expect(name.className).toContain("font-bold");
    expect(name.className).toContain("text-ggc-body");
    expect(name.className).not.toContain("font-ggc-mono");
  });

  it("shows the user ID in mono under the name with a copy button that names the member", () => {
    render(<MemberCell name="Mali Thongdee" id="66f1c2a9e4b07d3a1c5e8f21" />);
    const id = screen.getByText("66f1c2a9e4b07d3a1c5e8f21");
    expect(id.className).toContain("font-ggc-mono");
    expect(id.className).toContain("whitespace-nowrap");

    const button = screen.getByRole("button", {
      name: "Copy user ID of Mali Thongdee",
    });
    expect(button.getAttribute("title")).toBe("Copy user ID of Mali Thongdee");
  });
});
