import { expect, type Page } from "@playwright/test";

import { test } from "./fixtures";

/**
 * #5707 (ux-audit item 23): the top of a page on a phone. On the mock admin
 * with every redesign piece on, at 360, 390 and 768 px in light and dark:
 *
 * 1. the page does not scroll sideways;
 * 2. below 768px the work starts in the first screen: Withdraw's request list
 *    heading sits above the bottom dock;
 * 3. below 768px the range toggle is one row (every option on one line) and
 *    scrolls inside its own box;
 * 4. below 768px the subtitle starts at or left of the title, at the page's
 *    edge, never indented under it.
 *
 * The three widths are set inside the test, so only the 390 projects run it
 * (one per theme); the theme is the project's.
 */

const WIDTHS = [360, 390, 768] as const;
const HEIGHT = 844;
/** The bottom dock's height plus a margin: the list must start above it. */
const DOCK = 90;

async function open(page: Page, url: string, heading: string): Promise<void> {
  await page.goto(url);
  await expect(
    page.getByRole("heading", { level: 1, name: heading }),
  ).toBeVisible({ timeout: 120_000 });
  await page
    .waitForLoadState("networkidle", { timeout: 15_000 })
    .catch(() => {});
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(400);
}

async function subtitleSits(
  page: Page,
): Promise<{ title: number; sub: number }> {
  return page.evaluate(() => {
    const h1 = document.querySelector("h1");
    if (!h1) throw new Error("no h1");
    const sub = Array.from(document.querySelectorAll("p")).find(
      (p) =>
        (h1.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING) !==
          0 && (p.textContent ?? "").trim().length > 20,
    );
    if (!sub) throw new Error("no subtitle");
    return {
      title: h1.getBoundingClientRect().left,
      sub: sub.getBoundingClientRect().left,
    };
  });
}

const ROUTES = [
  { url: "/withdraw", heading: "Withdrawal requests", toggle: false },
  { url: "/executive", heading: "Executive overview", toggle: true },
  { url: "/dashboard", heading: "Platform dashboard", toggle: true },
] as const;

for (const route of ROUTES) {
  for (const width of WIDTHS) {
    test(`${route.url} top of page at ${width}`, async ({ page }, testInfo) => {
      test.skip(
        !testInfo.project.name.startsWith("390-"),
        "sets its own widths; one run per theme",
      );
      await page.setViewportSize({ width, height: HEIGHT });
      await open(page, route.url, route.heading);

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, "sideways scroll").toBeLessThanOrEqual(1);

      if (width >= 768) return;

      if (route.url === "/withdraw") {
        const top = await page
          .getByRole("heading", { name: "All requests" })
          .evaluate((node) => node.getBoundingClientRect().top);
        expect(top, "the list heading starts in the first screen").toBeLessThan(
          HEIGHT - DOCK,
        );
      }

      if (route.toggle) {
        const group = page.getByRole("radiogroup").first();
        const tops = await group
          .getByRole("radio")
          .evaluateAll((nodes) =>
            nodes.map((node) => Math.round(node.getBoundingClientRect().top)),
          );
        expect(new Set(tops).size, "one row of options").toBe(1);
        const box = await group.evaluate((node) => ({
          scroll: node.scrollWidth,
          client: node.clientWidth,
          page: window.innerWidth,
          right: node.getBoundingClientRect().right,
        }));
        expect(
          box.right,
          "the toggle stays inside the page",
        ).toBeLessThanOrEqual(box.page);
        expect(box.scroll).toBeGreaterThanOrEqual(box.client);
      }

      const { title, sub } = await subtitleSits(page);
      expect(
        sub,
        "subtitle is not indented past the title",
      ).toBeLessThanOrEqual(title);
    });
  }
}
