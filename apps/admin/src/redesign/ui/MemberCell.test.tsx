// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { personalValuesOnPage } from "@/lib/diagnostics/redact";

import MemberCell from "./MemberCell";

afterEach(() => {
  cleanup();
});

describe("redesign MemberCell", () => {
  it("shows the username (D3) in body-strong, never mono", () => {
    render(<MemberCell name="somchai.p" id="66f1c2a9e4b07d3a1c5e8f20" />);
    const name = screen.getByText("somchai.p");
    expect(name.className).toContain("font-bold");
    expect(name.className).toContain("text-ggc-body");
    expect(name.className).not.toContain("font-ggc-mono");
  });

  it("marks the username as personal data, so Copy for AI removes it (#5710 E3)", () => {
    render(<MemberCell name="somchai.p" id="66f1c2a9e4b07d3a1c5e8f20" />);
    expect(screen.getByText("somchai.p")).toHaveAttribute("data-personal");
    expect(personalValuesOnPage()).toContain("somchai.p");
  });

  it("shows the user ID in mono under the username with a copy button that names the member", () => {
    render(<MemberCell name="mali.t" id="66f1c2a9e4b07d3a1c5e8f21" />);
    const id = screen.getByText("66f1c2a9e4b07d3a1c5e8f21");
    expect(id.className).toContain("font-ggc-mono");
    expect(id.className).toContain("whitespace-nowrap");

    const button = screen.getByRole("button", {
      name: "Copy user ID of mali.t",
    });
    expect(button.getAttribute("title")).toBe("Copy user ID of mali.t");
  });

  it("given no username > then the user ID alone with Copy user ID", () => {
    const { container } = render(
      <MemberCell name={null} id="66f1c2a9e4b07d3a1c5e8f22" />,
    );
    expect(container.querySelector(".font-bold")).toBeNull();
    expect(screen.getByText("66f1c2a9e4b07d3a1c5e8f22")).toBeTruthy();
    const button = screen.getByRole("button", { name: "Copy user ID" });
    expect(button.getAttribute("title")).toBe("Copy user ID");
    expect(
      screen.queryByRole("button", { name: /Copy user ID of / }),
    ).toBeNull();
  });

  it("given a blank username > then the user ID alone", () => {
    render(<MemberCell name="   " id="66f1c2a9e4b07d3a1c5e8f23" />);
    expect(screen.getByRole("button", { name: "Copy user ID" })).toBeTruthy();
  });
});
