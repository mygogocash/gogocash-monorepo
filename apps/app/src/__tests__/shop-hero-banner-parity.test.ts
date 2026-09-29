import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { readCustomerShopDetailSources } from "../test-support/customerShopDetailSource";

const screenSource = readCustomerShopDetailSources(resolve(__dirname, "../.."));

/** Extract the heroBanner style block from the screen source. */
function heroBannerStyleBlock(): string {
  const match = screenSource.match(/heroBanner:\s*\{[\s\S]*?\},/);
  expect(match, "heroBanner style block not found").toBeTruthy();
  return match![0];
}

/** Extract the summaryCard style block from the screen source. */
function summaryCardStyleBlock(): string {
  const match = screenSource.match(/\n {4}summaryCard:\s*\{[\s\S]*?\n {4}\},/);
  expect(match, "summaryCard style block not found").toBeTruthy();
  return match![0];
}

describe("shop hero banner", () => {
  it("keeps the 1200/410 design aspect ratio on the banner frame", () => {
    expect(heroBannerStyleBlock()).toContain("aspectRatio: 1200 / 410");
  });

  it("never fights the aspect ratio with a minimum height", () => {
    // Regression: minHeight: 220 overrode the 2.93:1 aspect ratio on phone
    // widths (~375px → 128px natural height), squaring the frame. With
    // contentFit="cover", brand banner art (authored at 2400x820 = the same
    // 2.93:1) was cropped hard on both sides — the Shopee cover rendered with
    // the logo chopped at the left edge. The frame must follow the design
    // ratio at every width; cover then maps same-ratio art 1:1 with no crop.
    expect(heroBannerStyleBlock()).not.toContain("minHeight");
  });
});

describe("shop hero summary card overlap", () => {
  // #1090 — the summary card (brand name + heart + Shop Now) straddles the
  // bottom edge of the hero banner. The overlap was a fixed `marginTop: -39`,
  // but the banner has NO fixed height: it is `aspectRatio: 1200 / 410`, so its
  // height is width / 2.9268 and ranges ~117px on a 375px phone to 410px on
  // desktop. A constant 39px bite is therefore a wildly different share of the
  // art at each breakpoint — measured on beta:
  //
  //   hero width  banner height   overlap   % of banner height
  //   343 (phone)     117.2px       39px         33.3%   <- eats a third of the art
  //   768 (tablet)    262.4px       39px         14.9%
  //   1200 (desktop)  410px         39px          9.5%   <- the approved design
  //
  // On a phone that pushed the card over 33% of the cover and hid the brand
  // logo behind it, which is what "doesn't align smoothly with the hero cover"
  // reported. The fix expresses the overlap as a percentage: CSS and Yoga both
  // resolve percentage margins against the PARENT'S WIDTH, and heroWrap's width
  // equals the banner's width, so `-3.25%` of width == 9.51% of banner height at
  // every breakpoint (0.0951 / 2.9268 = 0.0325). Desktop is unchanged at 39px.
  it("holds the overlap at a constant share of the banner height", () => {
    expect(summaryCardStyleBlock()).toMatch(/marginTop:\s*"-3\.25%"/);
  });

  // Owner, 2026-09-04: mobile pulls the card 10px further over the banner than
  // desktop. Expressed as a percentage for the same reason as the base value —
  // a flat pixel pull is #1090 all over again on a narrow phone.
  it("keeps the mobile overlap proportional too", () => {
    const mobile =
      screenSource.match(
        /\n {4}summaryCardMobile:\s*\{[\s\S]*?\n {4}\},/,
      )?.[0] ?? "";
    expect(mobile, "summaryCardMobile style block not found").not.toBe("");
    expect(mobile).toMatch(/marginTop:\s*"-6\.16%"/);
    expect(mobile).not.toMatch(/marginTop:\s*-?[\d.]+\s*,/);
  });

  it("never pins the overlap to a fixed pixel value", () => {
    // A bare number here is px in React Native and reintroduces the regression.
    expect(summaryCardStyleBlock()).not.toMatch(/marginTop:\s*-?[\d.]+\s*,/);
  });

  // #1332 set both to 8 so the cover and the card read as one composition.
  // Owner, 2026-09-04, looking at the live page: the cover rounds at 20 and the
  // card at 12 — the NOTE box radius — deliberately no longer matching. Raised
  // with them first; they chose the mismatch. Both are literals because 20 and
  // 12 are not on the token scale, which web-design-parity.test.ts freezes.
  it("rounds the cover at 20 and the intro card as a full pill", () => {
    expect(heroBannerStyleBlock()).toMatch(/borderRadius:\s*20\s*,/);
    // Owner, 2026-09-04: fully rounded at both sizes, so it lives on the
    // shared block and neither breakpoint overrides it.
    expect(summaryCardStyleBlock()).toMatch(/borderRadius:\s*radii\.chip/);
  });
});
