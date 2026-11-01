import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { BrandCard } from "@mobile/components/BrandCard";

// #3885 — the card button's accessibilityLabel replaces its children for screen
// readers, so the visible "Platform brand" / "Top brand" tags must be in it.
function renderCard(size: "L" | "S", extra: Record<string, unknown> = {}) {
  return render(
    createElement(BrandCard, {
      size,
      brand: "Acme",
      cashback: "4%",
      cardHeight: 176,
      cardWidth: 140,
      ...extra,
    } as never),
  );
}

describe("BrandCard brand tags reach screen readers (#3885)", () => {
  it.each(["L", "S"] as const)(
    "size %s > given both tags > then the button label names the brand and both tags",
    (size) => {
      renderCard(size, { isPlatform: true, isTopBrand: true });

      expect(
        screen.getByRole("button", { name: "Acme, Platform brand, Top brand" }),
      ).toBeTruthy();
    },
  );

  it("given only the Top brand tag > then only that tag is appended", () => {
    renderCard("L", { isTopBrand: true });

    expect(
      screen.getByRole("button", { name: "Acme, Top brand" }),
    ).toBeTruthy();
  });

  it("given no tags > then the label stays the brand name", () => {
    renderCard("L");

    expect(screen.getByRole("button", { name: "Acme" })).toBeTruthy();
  });

  it("given a caller label > then the tags are appended to it", () => {
    renderCard("S", { accessibilityLabel: "Open Acme", isPlatform: true });

    expect(
      screen.getByRole("button", { name: "Open Acme, Platform brand" }),
    ).toBeTruthy();
  });
});
