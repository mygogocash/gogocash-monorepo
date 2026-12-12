import { expect, type Page } from "@playwright/test";

import {
  nodeKeepsTag,
  openAt,
  resizeTo,
  sidewaysOverflow,
  SIZES,
  tagNode,
  test,
  type WindowSize,
} from "./desktop-line-support";

/**
 * What the window width decides, at the sizes of slice 1.0 of
 * knowledge/surfaces/foldable-dual-pane.md (width table, medium and expanded
 * rows):
 *
 *   - the desktop header (and the page the website draws for it) from 1024;
 *   - the bottom dock below 1024, the profile rail from the medium class on a
 *     profile page (768 wide with at least 600 of height), so a medium window
 *     shows both;
 *   - the shops dual pane from 840, never mounting the desktop header before
 *     1024.
 *
 * Every size also has to fit the window: no sideways scroll.
 */
type Band = {
  dock: boolean;
  dualPane: boolean;
  header: boolean;
  name: string;
  rail: boolean;
  size: WindowSize;
};

const BANDS: readonly Band[] = [
  { dock: true, dualPane: false, header: false, name: "600", rail: false, size: SIZES.w600 },
  { dock: true, dualPane: false, header: false, name: "767", rail: false, size: SIZES.w767 },
  { dock: true, dualPane: false, header: false, name: "802x802", rail: true, size: SIZES.w802 },
  { dock: true, dualPane: true, header: false, name: "840", rail: true, size: SIZES.w840 },
  { dock: true, dualPane: true, header: false, name: "1023", rail: true, size: SIZES.w1023 },
  { dock: false, dualPane: true, header: true, name: "1024", rail: true, size: SIZES.w1024 },
  { dock: false, dualPane: true, header: true, name: "1024x768", rail: true, size: SIZES.w1024x768 },
];

/**
 * The website header, found by what it owns (its category navigation) as well
 * as by the wrapper the route chrome puts around it: the wrapper stays when the
 * header inside it is gone, so the wrapper alone would pass without a header.
 */
const headerNav = (page: Page) => page.getByLabel("Category navigation");

async function expectDesktopHeader(page: Page, shown: boolean): Promise<void> {
  await expect(page.getByTestId("desktop-route-chrome")).toHaveCount(
    shown ? 1 : 0,
  );
  await expect(headerNav(page)).toHaveCount(shown ? 1 : 0);
  if (shown) {
    await expect(headerNav(page)).toBeVisible();
  }
}

/** The profile hub's chrome at one band: header, rail and dock. */
async function expectProfileChrome(page: Page, band: Band): Promise<void> {
  // Wait for the layout of this band first, then check what must be absent.
  await expect(
    band.header ? headerNav(page) : page.getByTestId("guide-dock"),
  ).toBeVisible();
  await expectDesktopHeader(page, band.header);
  await expect(page.getByTestId("account-profile-rail")).toHaveCount(
    band.rail ? 1 : 0,
  );
  await expect(page.getByTestId("guide-dock")).toHaveCount(band.dock ? 1 : 0);
}

async function expectNoSidewaysScroll(page: Page): Promise<void> {
  await expect
    .poll(() => sidewaysOverflow(page), { message: "page wider than window" })
    .toBeLessThanOrEqual(0);
}

test.describe("each window width shows its own chrome", () => {
  for (const band of BANDS) {
    test(`${band.name}: profile hub, FAQs and the dual pane`, async ({ page }) => {
      await openAt(page, "/profile", band.size);
      await expectProfileChrome(page, band);
      await expectNoSidewaysScroll(page);

      // A page with a phone guide below 1024 and a desktop page from 1024.
      await page.goto("/faqs", { waitUntil: "domcontentloaded" });
      await expect(
        band.header ? headerNav(page) : page.getByTestId("faqs-guide"),
      ).toBeVisible();
      await expectDesktopHeader(page, band.header);
      await expect(page.getByTestId("faqs-guide")).toHaveCount(
        band.header ? 0 : 1,
      );
      await expectNoSidewaysScroll(page);

      // The dual pane (the dev preview route stands in for the shops screen,
      // whose dual pane is off): the list pane shows from 840 wide.
      await page.goto("/dev/dual-pane-preview", { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("dual-pane-detail")).toBeVisible();
      await expect(page.getByTestId("dual-pane-list")).toHaveCount(
        band.dualPane ? 1 : 0,
      );
      await expectDesktopHeader(page, band.header);
      await expectNoSidewaysScroll(page);
    });
  }
});

test.describe("walking the widths up and back down", () => {
  test("the profile hub changes chrome at its lines and nowhere else", async ({
    page,
  }) => {
    await openAt(page, "/profile", BANDS[0].size);
    await expectProfileChrome(page, BANDS[0]);
    const route = page.url();

    for (const band of [...BANDS.slice(1), ...[...BANDS].reverse().slice(1)]) {
      await resizeTo(page, band.size);
      await expectProfileChrome(page, band);
      await expectNoSidewaysScroll(page);
      expect(page.url(), `a resize must not navigate (${band.name})`).toBe(
        route,
      );
    }
  });

  test("a page with one tree on both sides of 1024 stays the same node", async ({
    page,
  }) => {
    // Notifications has no layout of its own to swap: the screen is the same
    // element at every width, so it can only lose its state by being rebuilt.
    await openAt(page, "/notifications", BANDS[0].size);
    const screen = page.getByTestId("notifications-guide-screen");
    await expect(screen).toBeVisible();
    await tagNode(screen, "walk");

    for (const band of [...BANDS.slice(1), ...[...BANDS].reverse().slice(1)]) {
      await resizeTo(page, band.size);
      await expectDesktopHeader(page, band.header);
      expect(
        await nodeKeepsTag(screen, "walk"),
        `the screen was rebuilt at ${band.name}`,
      ).toBe(true);
    }
  });
});
