// @vitest-environment happy-dom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import BrandLogo from "./BrandLogo";
import LogoCoverSection from "./brandPage/LogoCoverSection";
import type { BrandPageView } from "@/types/brandPages";

/**
 * #5705: the crawl logged Next's "has either width or height modified, but
 * not the other" for the merchant logos on Store shops and the program page.
 * Each logo sits in a tile with a 1px border, so the inside of a 40px tile is
 * 38px. An image sized to the tile's outer 40px is then too big on both axes,
 * and the image's `max-width: 100%` trims only its width (38 x 40). An image
 * that fills the tile's inside on both axes is changed the same way on both,
 * so it keeps its aspect ratio and Next has nothing to warn about.
 */
const SIZE = /^(?:h|w|size)-(?:\d+|\[[^\]]+\])$/;

function sizeClasses(element: Element): string[] {
  return [...element.classList].filter((name) => SIZE.test(name));
}

/** Every image is sized by its bordered tile on both axes, never at the tile's outer size. */
function expectFillsItsTile(img: HTMLImageElement) {
  const tile = img.parentElement;
  expect(tile, "the image sits in a tile").not.toBeNull();
  expect(tile!.classList.contains("border")).toBe(true);
  expect(sizeClasses(tile!).length).toBeGreaterThan(0);
  expect(img.classList.contains("h-full")).toBe(true);
  expect(img.classList.contains("w-full")).toBe(true);
  expect(sizeClasses(img)).toEqual([]);
}

describe("BrandLogo (#5705)", () => {
  it("draws the merchant logo filling its bordered 40px tile on both axes, with matching width and height", () => {
    const { container } = render(
      <BrandLogo
        name="GadgetHub TH"
        logo="/images/merchant-logos/gadgethub-th.png"
      />,
    );
    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    expect(img!.getAttribute("width")).toBe("40");
    expect(img!.getAttribute("height")).toBe("40");
    expect(img!.className).toContain("object-contain");
    expectFillsItsTile(img!);
  });

  it("draws initials and no image when the brand has no logo", () => {
    const { container } = render(<BrandLogo name="BookNook TH" logo="" />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toBe("BT");
  });
});

describe("LogoCoverSection previews (#5705, the same tile pattern)", () => {
  const page = {
    media: {
      logo: "/images/merchant-logos/stylemart-id.png",
      logo_is_brand: true,
      logo_file: null,
      cover: "/images/merchant-logos/stylemart-id.png",
      cover_is_brand: true,
      cover_file: null,
    },
  } as unknown as BrandPageView;

  it("fills the square, round and cover tiles on both axes, with each image's width and height kept", () => {
    const { container } = render(
      <LogoCoverSection
        page={page}
        canEditLogo={false}
        canEditCover={false}
        onSave={async () => {}}
      />,
    );
    const images = [...container.querySelectorAll("img")];
    // The square logo, the round logo and the cover.
    expect(images).toHaveLength(3);
    expect(
      images.map((img) => [
        img.getAttribute("width"),
        img.getAttribute("height"),
      ]),
    ).toEqual([
      ["72", "72"],
      ["72", "72"],
      ["210", "72"],
    ]);
    for (const img of images) expectFillsItsTile(img);
  });
});
