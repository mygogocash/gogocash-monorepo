import { expect, type Page } from "@playwright/test";

import { test } from "./fixtures";
import { WIDTH_HARNESS_ROUTES } from "./routes";

/**
 * #5707 (ux-audit item 23): the top of a page on a phone. On the mock admin
 * with every redesign piece on, at 360, 390 and 768 px in light and dark:
 *
 * 1. the page does not scroll sideways;
 * 2. every phone strip (the kit range toggle's track, Withdraw's method
 *    frames: each carries `data-edges`) sits inside its card or column. The
 *    frame's `main` is `overflow-clip`, so a strip wider than its column is
 *    cut while the page never scrolls sideways (PR #5808 review round 1,
 *    M1: Product access's toggle ran 25px out of its card at 390);
 * 3. below 768px each toggle is one row, its checked option shows inside
 *    the track, a strip fades only while it scrolls, and a control in a
 *    strip draws its focus ring inside itself (round 1, M2);
 * 4. below 768px Withdraw's request list heading sits above the bottom dock;
 * 5. below 768px a header's title sits beside its tile and the subtitle
 *    starts at the tile's left edge (round 1, M3).
 *
 * The three widths are set inside the test, so only the 390 projects run it
 * (one per theme); the theme is the project's. The baseline reporter leaves
 * these titles out: they name no page.
 */

const WIDTHS = [360, 390, 768] as const;
const HEIGHT = 844;
/** The bottom dock's height plus a margin: the list must start above it. */
const DOCK = 90;

/**
 * Pages with a kit range toggle (`git grep "<RangeToggle"`), and the three
 * the card names. `header` marks a page whose head has a tile and a
 * subtitle.
 */
const PAGES: readonly { url: string; strips: number; header: boolean }[] = [
  { url: "/withdraw", strips: 1, header: true },
  { url: "/executive", strips: 1, header: true },
  { url: "/dashboard", strips: 1, header: true },
  { url: "/referral-payouts", strips: 1, header: true },
  { url: "/transactions", strips: 1, header: true },
  { url: "/missing-orders", strips: 1, header: true },
  { url: "/product-access", strips: 2, header: true },
  { url: "/brands/parents", strips: 1, header: true },
  { url: "/referral", strips: 1, header: true },
  { url: "/referral-programme", strips: 1, header: true },
  { url: "/invite-funnel", strips: 1, header: true },
  { url: "/notifications", strips: 1, header: true },
  { url: "/points", strips: 2, header: true },
  { url: "/withdraw/u1?section=benefits", strips: 1, header: false },
];

function headingOf(url: string): string {
  const route = WIDTH_HARNESS_ROUTES.find((r) => r.url === url);
  if (!route?.heading) throw new Error(`${url} is not a harness route`);
  return route.heading;
}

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

type StripBox = {
  what: string;
  left: number;
  right: number;
  /** The content box of the card or column that holds the strip. */
  holderLeft: number;
  holderRight: number;
  holder: string;
  scrolls: boolean;
  edges: string | null;
  /** Radio option tops, for a toggle; empty for the method frames. */
  tops: number[];
  /** The checked option inside the track's box (null: none checked). */
  checkedInside: boolean | null;
};

/** Every visible phone strip and the card or column it must stay inside. */
async function strips(page: Page): Promise<StripBox[]> {
  return page.evaluate(() => {
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    return Array.from(document.querySelectorAll<HTMLElement>("[data-edges]"))
      .filter(visible)
      .map((el) => {
        // The nearest box that draws an edge or clips: a bordered card, a
        // section, or the frame's main.
        let holder: HTMLElement | null = el.parentElement;
        while (holder) {
          const s = getComputedStyle(holder);
          if (
            holder.tagName === "MAIN" ||
            holder.tagName === "SECTION" ||
            parseFloat(s.borderRightWidth) > 0 ||
            s.overflowX !== "visible"
          ) {
            break;
          }
          holder = holder.parentElement;
        }
        const r = el.getBoundingClientRect();
        const h = (holder ?? document.body).getBoundingClientRect();
        const hs = getComputedStyle(holder ?? document.body);
        const radios = Array.from(
          el.querySelectorAll<HTMLElement>('[role="radio"]'),
        );
        const checked = radios.find(
          (radio) => radio.getAttribute("aria-checked") === "true",
        );
        const c = checked?.getBoundingClientRect();
        return {
          what:
            el.getAttribute("aria-label") ??
            el.firstElementChild?.getAttribute("aria-label") ??
            "strip",
          left: r.left,
          right: r.right,
          holderLeft:
            h.left +
            parseFloat(hs.borderLeftWidth) +
            parseFloat(hs.paddingLeft),
          holderRight:
            h.right -
            parseFloat(hs.borderRightWidth) -
            parseFloat(hs.paddingRight),
          holder:
            `${holder?.tagName ?? "BODY"}.${holder?.className ?? ""}`.slice(
              0,
              80,
            ),
          scrolls: el.scrollWidth - el.clientWidth > 1,
          edges: el.getAttribute("data-edges"),
          tops: radios.map((radio) =>
            Math.round(radio.getBoundingClientRect().top),
          ),
          checkedInside: c
            ? c.left >= r.left - 1 && c.right <= r.right + 1
            : null,
        };
      });
  });
}

/** The header's tile, title and subtitle, by place. */
async function headSits(page: Page): Promise<{
  tile: { left: number; right: number };
  title: number;
  sub: number;
}> {
  return page.evaluate(() => {
    const h1 =
      document.querySelector("main h1") ?? document.querySelector("h1");
    if (!h1) throw new Error("no h1");
    // The tile: the hidden first child of the nearest header row up from
    // the title (PageHeader's grid, or Withdraw's own row).
    let tile: Element | null = null;
    for (let node: Element | null = h1; node && !tile;) {
      const parent: Element | null = node.parentElement;
      const first = parent?.firstElementChild ?? null;
      if (
        first &&
        !first.contains(h1) &&
        first.getAttribute("aria-hidden") === "true"
      ) {
        tile = first;
      }
      node = parent;
    }
    if (!tile) throw new Error("no tile");
    const sub = Array.from(document.querySelectorAll("p")).find(
      (p) =>
        (h1.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING) !==
          0 && (p.textContent ?? "").trim().length > 20,
    );
    if (!sub) throw new Error("no subtitle");
    const t = tile.getBoundingClientRect();
    return {
      tile: { left: t.left, right: t.right },
      title: h1.getBoundingClientRect().left,
      sub: sub.getBoundingClientRect().left,
    };
  });
}

for (const target of PAGES) {
  for (const width of WIDTHS) {
    test(`${target.url} top of page at ${width}`, async ({
      page,
    }, testInfo) => {
      test.skip(
        !testInfo.project.name.startsWith("390-"),
        "sets its own widths; one run per theme",
      );
      await page.setViewportSize({ width, height: HEIGHT });
      await open(page, target.url, headingOf(target.url));

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, "sideways scroll").toBeLessThanOrEqual(1);

      const boxes = await strips(page);
      expect(boxes.length, "phone strips drawn").toBe(target.strips);
      for (const box of boxes) {
        const where = `${box.what} in ${box.holder}`;
        expect(box.left, `${where}: left edge`).toBeGreaterThanOrEqual(
          box.holderLeft - 1,
        );
        expect(box.right, `${where}: right edge`).toBeLessThanOrEqual(
          box.holderRight + 1,
        );
      }

      if (width >= 768) return;

      for (const box of boxes) {
        if (box.tops.length > 0) {
          expect(new Set(box.tops).size, `${box.what}: one row`).toBe(1);
        }
        if (box.checkedInside !== null) {
          expect(box.checkedInside, `${box.what}: checked option shows`).toBe(
            true,
          );
        }
        // A fade only while the strip scrolls.
        if (box.scrolls) expect(box.edges, box.what).not.toBe("none");
        else expect(box.edges, box.what).toBe("none");
      }

      // A control in a strip draws its ring inside itself.
      const item = page.locator("[data-edges] button").first();
      await page.keyboard.press("Tab");
      await item.focus();
      const ring = await item.evaluate((node) => ({
        visible: node.matches(":focus-visible"),
        offset: getComputedStyle(node).outlineOffset,
      }));
      expect(ring).toEqual({ visible: true, offset: "-2px" });

      if (target.url === "/withdraw") {
        const top = await page
          .getByRole("heading", { name: "All requests" })
          .evaluate((node) => node.getBoundingClientRect().top);
        expect(top, "the list heading starts in the first screen").toBeLessThan(
          HEIGHT - DOCK,
        );
      }

      if (target.header) {
        const { tile, title, sub } = await headSits(page);
        expect(title, "the title sits beside the tile").toBeGreaterThanOrEqual(
          tile.right,
        );
        expect(
          Math.abs(sub - tile.left),
          "the subtitle starts at the tile's left edge",
        ).toBeLessThanOrEqual(1);
      }
    });
  }
}
