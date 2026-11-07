import fs from "node:fs";
import path from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";

import { test } from "./fixtures";

/**
 * The kit DataTable at 1280 and 1440 (#5707 UX review, 7 Nov 2026, P1-1 and
 * P2-9), and at 1024 where every one of these tables scrolls sideways:
 * `npm run test:e2e:table-fit`, on the same MOCK admin as the width harness,
 * in light and dark (playwright.table-fit.config.ts).
 *
 * On each page the review named, in a real browser (happy-dom lays nothing
 * out, so only this proves the layout):
 *
 * 1. the page does not scroll sideways;
 * 2. the pinned name and action stay inside the table's frame at both ends
 *    of a sideways scroll, and the first row's action is never cut off;
 * 3. Tab to the first row's action leaves its name in view;
 * 4. a pinned cell draws its divider shadow only while columns scroll under
 *    it, on the ground of its own row, in both themes;
 * 5. low-priority columns are hidden at 1280 and shown at 1440;
 * 6. money headers sit at the right;
 * 7. the header stays at the top of the region when its rows scroll.
 *
 * Set TABLE_FIT_SHOTS to a folder to save a picture of each table.
 */

type FitRoute = {
  url: string;
  /** The page's h1 once it has drawn. */
  heading: string;
  /** The table's accessible name. */
  table: string;
  pinStart: string;
  pinEnd?: string;
  low?: readonly string[];
  money?: readonly string[];
};

const ROUTES: readonly FitRoute[] = [
  {
    url: "/withdraw",
    heading: "Withdrawal requests",
    table: "All requests",
    pinStart: "Member",
    pinEnd: "Action",
    low: ["Market"],
    money: ["Transfer"],
  },
  {
    url: "/conversion/held",
    heading: "Held conversions",
    table: "Held conversions",
    pinStart: "Conversion ID",
    pinEnd: "Action",
    money: ["Payout"],
  },
  {
    url: "/conversion",
    heading: "Conversion lists",
    table: "Conversions",
    pinStart: "Shop",
    pinEnd: "Action",
    money: ["Order", "Commission"],
  },
  {
    url: "/conversion?tab=created",
    heading: "Created conversions",
    table: "Created conversions",
    pinStart: "Shop",
    money: ["Amount"],
  },
  {
    url: "/brands/brand/665f0c0ffee00000000b1001/TH",
    heading: "Shopee",
    table: "Programs",
    pinStart: "Program",
    pinEnd: "Actions",
    low: ["Approval"],
  },
  {
    url: "/quest",
    heading: "Quest list",
    table: "Quests",
    pinStart: "Quest",
    pinEnd: "Actions",
  },
  {
    url: "/admin-users",
    heading: "Admin users",
    table: "Admin users",
    pinStart: "Admin",
    pinEnd: "More",
  },
];

/** A box's left and right edges, rounded to the pixel. */
type Edges = { left: number; right: number; top: number };

async function edges(locator: Locator): Promise<Edges> {
  const box = await locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top };
  });
  return {
    left: Math.round(box.left),
    right: Math.round(box.right),
    top: Math.round(box.top),
  };
}

function inside(inner: Edges, outer: Edges): boolean {
  return inner.left >= outer.left - 1 && inner.right <= outer.right + 1;
}

async function settle(page: Page): Promise<void> {
  await page
    .waitForLoadState("networkidle", { timeout: 15_000 })
    .catch(() => {});
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(300);
}

function headerCell(table: Locator, name: string): Locator {
  return table
    .getByRole("columnheader")
    .filter({ hasText: new RegExp(`^${name}$`) })
    .first();
}

async function scrollTo(scroller: Locator, left: number): Promise<void> {
  await scroller.evaluate((el, x) => {
    el.scrollLeft = x;
    el.dispatchEvent(new Event("scroll"));
  }, left);
  // One frame for the kit to measure and redraw the shadows.
  await scroller.page().waitForTimeout(150);
}

const shadowOf = (cell: Locator) =>
  cell.evaluate((el) => getComputedStyle(el).boxShadow);

for (const route of ROUTES) {
  test(route.url, async ({ page, theme }, testInfo) => {
    await page.addInitScript((value) => {
      try {
        window.localStorage.setItem("theme", value);
      } catch {
        // Storage blocked: the project's colorScheme still applies.
      }
    }, theme);
    await page.goto(route.url);
    await settle(page);
    await expect(page.locator("main h1").first()).toHaveText(route.heading);
    const width = page.viewportSize()?.width ?? 0;
    const wide = width >= 1440;

    const table = page.getByRole("table", { name: route.table, exact: true });
    await expect(table).toBeVisible();
    const scroller = table.locator("xpath=..");

    // 1. No sideways page scroll.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect
      .soft(overflow, "the page does not scroll sideways")
      .toBeLessThanOrEqual(1);

    const frame = await edges(scroller);
    const max = await scroller.evaluate(
      (el) => el.scrollWidth - el.clientWidth,
    );
    const scrolls = max > 1;
    const fit = `${width}px ${theme}: frame ${frame.right - frame.left}px, ${scrolls ? `scrolls ${max}px` : "fits"}`;
    testInfo.annotations.push({ type: "fit", description: fit });
    console.log(`[table-fit] ${route.url} ${fit}`);

    // 2. The pinned name and action inside the frame at both ends.
    const pins = [route.pinStart, route.pinEnd].filter((name): name is string =>
      Boolean(name),
    );
    const firstRow = table.getByRole("row").nth(1);
    const startCell = firstRow.locator('[data-pin="start"]');
    const endCell = firstRow.locator('[data-pin="end"]');
    for (const at of scrolls ? [0, max] : [0]) {
      await scrollTo(scroller, at);
      for (const name of pins) {
        expect
          .soft(
            inside(await edges(headerCell(table, name)), frame),
            `${name} stays inside the frame scrolled to ${at}px`,
          )
          .toBe(true);
      }
      expect
        .soft(
          inside(await edges(startCell), frame),
          `the first row's name stays inside the frame scrolled to ${at}px`,
        )
        .toBe(true);
      if (route.pinEnd) {
        for (const control of await endCell
          .locator("a[href], button, select")
          .all()) {
          if (!(await control.isVisible())) continue;
          expect
            .soft(
              inside(await edges(control), frame),
              `the first row's action is not cut off scrolled to ${at}px`,
            )
            .toBe(true);
        }
      }
    }

    // 3. Tab to the action keeps the name in view.
    await scrollTo(scroller, 0);
    if (route.pinEnd) {
      const action = endCell.locator("a[href], button, select").first();
      await action.focus();
      await page.waitForTimeout(150);
      expect
        .soft(
          inside(await edges(startCell), frame),
          "with focus on the first row's action, its name is still in view",
        )
        .toBe(true);
      await action.blur();
    }

    // 4. Divider shadows only while columns scroll under, on the row's ground.
    await scrollTo(scroller, 0);
    const startHead = headerCell(table, route.pinStart);
    expect
      .soft(await shadowOf(startHead), "no start shadow at the left end")
      .toBe("none");
    if (route.pinEnd) {
      const endHead = headerCell(table, route.pinEnd);
      expect
        .soft(
          (await shadowOf(endHead)) !== "none",
          scrolls
            ? "the action column draws its shadow while columns are cut off"
            : "no end shadow on a table that fits",
        )
        .toBe(scrolls);
    }
    if (scrolls) {
      await scrollTo(scroller, max);
      expect
        .soft(
          (await shadowOf(startHead)) !== "none",
          "the name column draws its shadow once columns scroll under it",
        )
        .toBe(true);
      await scrollTo(scroller, 0);
    }
    const grounds = await page.evaluate(
      ({ name }) => {
        const t = document.querySelector(
          `[role="table"][aria-label="${name}"]`,
        );
        // The frame's ground: the scroller's, or the board card's around it
        // (Withdraw's pager sits inside the card, under the scroller).
        let frameEl = t?.parentElement ?? null;
        while (
          frameEl &&
          getComputedStyle(frameEl).backgroundColor === "rgba(0, 0, 0, 0)"
        ) {
          frameEl = frameEl.parentElement;
        }
        const head = t?.querySelector('[role="columnheader"][data-pin]');
        const headRow = head?.parentElement;
        const rows = Array.from(
          t?.querySelectorAll('[role="row"][data-row-key]') ?? [],
        );
        const plain = rows.find((r) => !r.hasAttribute("aria-current"));
        const cell = plain?.querySelector("[data-pin]");
        const bg = (el: Element | null | undefined) =>
          el ? getComputedStyle(el).backgroundColor : "";
        return {
          frame: bg(frameEl),
          head: bg(head),
          headRow: bg(headRow),
          cell: bg(cell),
        };
      },
      { name: route.table },
    );
    expect
      .soft(grounds.head, "a pinned header sits on the header's ground")
      .toBe(grounds.headRow);
    expect
      .soft(grounds.cell, "a pinned cell sits on the frame's ground")
      .toBe(grounds.frame);

    // 5. Low-priority columns: hidden at 1280, shown at 1440.
    for (const name of route.low ?? []) {
      const visible = await headerCell(table, name).isVisible();
      expect
        .soft(
          visible,
          `${name} is ${wide ? "shown at 1440" : "hidden below 1440"}`,
        )
        .toBe(wide);
    }

    // 6. Money headers sit at the right.
    for (const name of route.money ?? []) {
      expect
        .soft(
          await headerCell(table, name).evaluate(
            (el) => getComputedStyle(el).textAlign,
          ),
          `${name} is a money column`,
        )
        .toBe("right");
    }

    // 7. The header stays at the top of the region while its rows scroll.
    const down = await scroller.evaluate(
      (el) => el.scrollHeight - el.clientHeight,
    );
    if (down > 1) {
      await scroller.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await page.waitForTimeout(150);
      const head = await edges(table.locator("thead"));
      const box = await edges(scroller);
      expect
        .soft(
          Math.abs(head.top - box.top),
          "the header sticks to the region's top",
        )
        .toBeLessThanOrEqual(2);
      await scroller.evaluate((el) => {
        el.scrollTop = 0;
      });
    }
    console.log(
      `[table-fit] ${route.url} ${width}px ${theme}: ${down > 1 ? `rows scroll ${down}px under the sticky header` : "no vertical scroll"}`,
    );
    testInfo.annotations.push({
      type: "sticky",
      description:
        down > 1
          ? `rows scroll ${down}px under the header`
          : "no vertical scroll",
    });

    const shots = process.env.TABLE_FIT_SHOTS;
    if (shots) {
      fs.mkdirSync(shots, { recursive: true });
      const name = `${route.url.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "")}-${width}-${theme}`;
      await table.scrollIntoViewIfNeeded();
      // Let the browser paint the pinned cells it just scrolled into view.
      await page.evaluate(
        () =>
          new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          ),
      );
      await page.waitForTimeout(400);
      await page.screenshot({
        path: path.join(shots, `${name}.png`),
        fullPage: false,
      });
      if (scrolls) {
        await scrollTo(scroller, Math.round(max / 2));
        await page.screenshot({
          path: path.join(shots, `${name}-scrolled.png`),
          fullPage: false,
        });
        await scrollTo(scroller, 0);
      }
    }
  });
}
