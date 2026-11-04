// @vitest-environment happy-dom
/**
 * The PhonePreview card (#4352): its children at a fixed phone size, with an
 * accessible label.
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import PhonePreview from "./PhonePreview";

afterEach(() => {
  cleanup();
});

describe("PhonePreview", () => {
  it("a figure named by its label that draws its children on the phone's screen", () => {
    render(
      <PhonePreview label="Home screen preview, Thailand">
        <p>Top brands</p>
      </PhonePreview>,
    );
    const figure = screen.getByRole("figure", {
      name: "Home screen preview, Thailand",
    });
    expect(figure.contains(screen.getByText("Top brands"))).toBe(true);
  });

  it("the screen is a fixed 390 × 844 that clips and holds pop-ups, and the frame never shrinks", () => {
    render(
      <PhonePreview label="Pop-up preview">
        <p>Pop-up</p>
      </PhonePreview>,
    );
    const phoneScreen = screen.getByText("Pop-up").parentElement as HTMLElement;
    for (const token of [
      "w-[390px]",
      "h-[844px]",
      "overflow-hidden",
      "relative",
    ]) {
      expect(phoneScreen.className).toContain(token);
    }
    expect(
      screen.getByRole("figure", { name: "Pop-up preview" }).className,
    ).toContain("shrink-0");
  });

  it("the screen is inert, so the link a page draws inside it sits in an inert element", () => {
    render(
      <PhonePreview label="Brands preview">
        <a href="/brands">Shopee TH</a>
      </PhonePreview>,
    );
    const link = screen.getByRole("link", { name: "Shopee TH" });
    expect(link.parentElement).toHaveAttribute("inert");
  });

  it("a link inside the inert screen is not reachable by Tab", async () => {
    const user = userEvent.setup();
    render(
      <>
        <button type="button">Before</button>
        <PhonePreview label="Brands preview">
          <a href="/brands">Shopee TH</a>
        </PhonePreview>
      </>,
    );
    const before = screen.getByRole("button", { name: "Before" });
    before.focus();
    expect(document.activeElement).toBe(before);
    await user.tab();
    expect(document.activeElement).not.toBe(
      screen.getByRole("link", { name: "Shopee TH" }),
    );
  });
});
