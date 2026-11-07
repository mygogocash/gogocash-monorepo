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
 * 7. the header stays at the top of the region when its rows scroll;
 * 8. a pinned cell covers its row's full height, so nothing that scrolls
 *    under it peeks out above or below it;
 * 9. a menu opened in a pinned cell takes a click across its whole width,
 *    never the next row's pinned control (review round 1, M1);
 * 10. Shift+Tab up a region whose rows scroll keeps focus below the sticky
 *    header (M3);
 * 11. Next page opens the region at its top (M4);
 * 12. a focused row's ring shows on its pinned cells' outer edges (L1);
 * 14. with the page scrolled to its end, Next is in the window and the
 *    sticky header is still below the frame's top bar (review round 2, M1);
 * 15. a pinned cell with its menu open slides under the sticky header when
 *    the rows scroll, so the header keeps its own clicks (round 2, L2);
 * 13. a word with no break point (an email, a long username) stays inside
 *    its cell (M2). Last, since it rewrites the first row's text.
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
  /** The name of a row control that opens a menu in the pinned end cell. */
  menu?: RegExp;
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
    menu: /^More for /,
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

    // 8. A pinned cell covers its row's full height: a taller cell scrolling
    // under it never peeks out above or below it.
    const short = await page.evaluate(
      ({ name }) => {
        const t = document.querySelector(
          `[role="table"][aria-label="${name}"]`,
        );
        const out: string[] = [];
        for (const row of Array.from(
          t?.querySelectorAll<HTMLElement>('[role="row"][data-row-key]') ?? [],
        ).slice(0, 5)) {
          const cells = Array.from(
            row.querySelectorAll<HTMLElement>('[role="cell"]'),
          ).filter((cell) => cell.offsetParent !== null);
          const tallest = Math.max(
            ...cells.map((cell) => cell.getBoundingClientRect().bottom),
          );
          const top = Math.min(
            ...cells.map((cell) => cell.getBoundingClientRect().top),
          );
          for (const pinned of cells.filter((cell) => cell.dataset.pin)) {
            const r = pinned.getBoundingClientRect();
            if (r.top > top + 1 || r.bottom < tallest - 1) {
              out.push(
                `${row.dataset.rowKey} ${pinned.dataset.columnKey}: ${Math.round(tallest - r.bottom)}px short`,
              );
            }
          }
        }
        return out;
      },
      { name: route.table },
    );
    expect
      .soft(short, "every pinned cell covers its row's full height")
      .toEqual([]);

    // 9. A menu opened in a pinned cell paints above the rows under it, so
    // each item takes a click across its whole width.
    if (route.menu) {
      await scrollTo(scroller, 0);
      const opener = table.getByRole("button", { name: route.menu }).first();
      await opener.click();
      const items = page.getByRole("menuitem");
      await expect(items.first()).toBeVisible();
      for (const item of await items.all()) {
        const hits = await item.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const y = r.top + r.height / 2;
          return [r.left + 8, r.left + r.width / 2, r.right - 8].map((x) => {
            const hit = document.elementFromPoint(x, y);
            return hit !== null && el.contains(hit);
          });
        });
        expect
          .soft(
            hits,
            `"${(await item.textContent())?.trim()}" takes a click at its left, middle and right`,
          )
          .toEqual([true, true, true]);
      }
      await page.keyboard.press("Escape");
      if (await items.first().isVisible()) await opener.click();
    }

    // 10. Shift+Tab up a region whose rows scroll: each control focused in
    // the rows stays below the sticky header.
    if (down > 1) {
      await scrollTo(scroller, 0);
      await scroller.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
        const rows = el.querySelectorAll('[role="row"][data-row-key]');
        const last = rows[rows.length - 1];
        const controls = last?.querySelectorAll<HTMLElement>(
          "a[href], button:not([disabled]), select:not([disabled]), input:not([disabled])",
        );
        controls?.[controls.length - 1]?.focus();
      });
      const hidden: string[] = [];
      for (let step = 0; step < 60; step += 1) {
        await page.keyboard.press("Shift+Tab");
        const spot = await scroller.evaluate((el) => {
          const active = document.activeElement as HTMLElement | null;
          const body = el.querySelector("tbody");
          if (!active || !body?.contains(active)) return null;
          const head = el.querySelector("thead")!.getBoundingClientRect();
          const r = active.getBoundingClientRect();
          return {
            name:
              active.getAttribute("aria-label") ??
              active.textContent?.trim() ??
              "",
            under: r.top < head.bottom - 1,
          };
        });
        if (spot === null) break;
        if (spot.under) hidden.push(spot.name);
      }
      expect
        .soft(
          hidden,
          "Shift+Tab up the rows never leaves focus under the header",
        )
        .toEqual([]);
    }

    // 11. Next page opens the region at its top.
    const root = scroller.locator(
      "xpath=ancestor::*[.//*[@data-pager-control='next']][1]",
    );
    const next = root.locator('[data-pager-control="next"]').first();
    if (
      down > 1 &&
      (await next.count()) > 0 &&
      (await next.isEnabled()) &&
      (await next.isVisible())
    ) {
      await scroller.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await next.click();
      await settle(page);
      expect
        .soft(
          await scroller.evaluate((el) => el.scrollTop),
          "the next page opens at its top",
        )
        .toBe(0);
      const previous = root.locator('[data-pager-control="previous"]').first();
      await previous.click();
      await settle(page);
    }

    // 12. A focused row's ring shows on its pinned cells' outer edges.
    await scrollTo(scroller, 0);
    await page.keyboard.press("Tab");
    const ring = await page.evaluate(
      ({ name }) => {
        const t = document.querySelector(
          `[role="table"][aria-label="${name}"]`,
        );
        const row = t?.querySelector<HTMLElement>('[role="row"][data-row-key]');
        if (!row) return null;
        row.tabIndex = -1;
        row.focus({ preventScroll: true });
        const color = getComputedStyle(row).outlineColor;
        const edges = Array.from(
          row.querySelectorAll<HTMLElement>('[role="cell"][data-pin]'),
        ).map((cell) => ({
          pin: cell.dataset.pin,
          outer:
            cell.dataset.pin === "start"
              ? cell === row.firstElementChild
              : cell === row.lastElementChild,
          ringed: getComputedStyle(cell).boxShadow.includes(color),
        }));
        const visible = row.matches(":focus-visible");
        row.blur();
        row.removeAttribute("tabindex");
        return { visible, edges };
      },
      { name: route.table },
    );
    if (ring?.visible) {
      for (const edge of ring.edges.filter((e) => e.outer)) {
        expect
          .soft(
            edge.ringed,
            `the focused row's ring shows on its ${edge.pin} pin`,
          )
          .toBe(true);
      }
    }

    // 14. Scrolled to the page's end, where Next shows: the header is still
    // below the frame's top bar, so Next and the header are on screen
    // together.
    if (down > 1 && (await next.count()) > 0) {
      await scrollTo(scroller, 0);
      await page.evaluate(() => {
        window.scrollTo({
          top: document.documentElement.scrollHeight,
          behavior: "instant",
        });
      });
      await page.waitForTimeout(150);
      const end = await page.evaluate(
        ({ name }) => {
          const t = document.querySelector(
            `[role="table"][aria-label="${name}"]`,
          );
          const head = t?.querySelector("thead")?.getBoundingClientRect();
          const step = Array.from(
            document.querySelectorAll<HTMLElement>(
              '[data-pager-control="next"]',
            ),
          ).find((el) => el.offsetParent !== null);
          const bar = Number.parseFloat(
            getComputedStyle(document.documentElement).getPropertyValue(
              "--admin-header-bottom",
            ),
          );
          return {
            headTop: head ? Math.round(head.top) : null,
            bar: Number.isFinite(bar) ? bar : 0,
            nextBottom: step
              ? Math.round(step.getBoundingClientRect().bottom)
              : null,
            window: window.innerHeight,
          };
        },
        { name: route.table },
      );
      console.log(`[table-fit] ${route.url} page end ${JSON.stringify(end)}`);
      expect
        .soft(end.nextBottom, "scrolled to the page's end, Next is in view")
        .not.toBeNull();
      expect
        .soft(
          (end.nextBottom ?? Infinity) <= end.window,
          "scrolled to the page's end, Next is inside the window",
        )
        .toBe(true);
      expect
        .soft(
          (end.headTop ?? -Infinity) >= end.bar - 1,
          `scrolled to the page's end, the header (top ${end.headTop}px) is below the top bar (${end.bar}px)`,
        )
        .toBe(true);
      await page.evaluate(() => {
        window.scrollTo({ top: 0, behavior: "instant" });
      });
    }

    // 15. A menu open in a pinned cell slides under the sticky header as the
    // rows scroll up: the header keeps its own clicks. A short window makes
    // the few mock rows scroll.
    if (route.menu) {
      const size = page.viewportSize();
      await page.setViewportSize({ width, height: 330 });
      await settle(page);
      await scrollTo(scroller, 0);
      await scroller.evaluate((el) => {
        const bar = Number.parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue(
            "--admin-header-bottom",
          ),
        );
        window.scrollBy({
          top: el.getBoundingClientRect().top - (bar || 0) - 4,
          behavior: "instant",
        });
        el.scrollTop = 0;
      });
      const rowsDown = await scroller.evaluate(
        (el) => el.scrollHeight - el.clientHeight,
      );
      expect
        .soft(rowsDown, "at 330px tall the rows scroll under the header")
        .toBeGreaterThan(1);
      const opener = table.getByRole("button", { name: route.menu }).first();
      await opener.click();
      await expect(page.getByRole("menuitem").first()).toBeVisible();
      await scroller.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
        el.dispatchEvent(new Event("scroll"));
      });
      await page.waitForTimeout(150);
      const over = await page.evaluate(
        ({ name }) => {
          const t = document.querySelector(
            `[role="table"][aria-label="${name}"]`,
          );
          const head = t?.querySelector("thead");
          const cell = head?.querySelector<HTMLElement>(
            '[role="columnheader"][data-pin="end"]',
          );
          if (!head || !cell) return null;
          const r = cell.getBoundingClientRect();
          const hit = document.elementFromPoint(
            r.left + r.width / 2,
            r.top + r.height / 2,
          );
          return {
            inHead: hit !== null && head.contains(hit),
            hit: hit
              ? `${hit.tagName}:${hit.getAttribute("aria-label") ?? ""}`
              : null,
          };
        },
        { name: route.table },
      );
      expect
        .soft(
          over?.inHead,
          `with a menu open and the rows scrolled up, the header's pinned cell is on top (hit ${over?.hit})`,
        )
        .toBe(true);
      await page.keyboard.press("Escape");
      if (await page.getByRole("menuitem").first().isVisible()) {
        await opener.click();
      }
      await scroller.evaluate((el) => {
        el.scrollTop = 0;
      });
      if (size) await page.setViewportSize(size);
      await settle(page);
    }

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

    // 13. A word with no break point stays inside its cell: the first row's
    // text lines are swapped for a 50-character email (last: it rewrites
    // them).
    await scrollTo(scroller, 0);
    const spill = await page.evaluate(
      ({ name }) => {
        const t = document.querySelector(
          `[role="table"][aria-label="${name}"]`,
        );
        const row = t?.querySelector('[role="row"][data-row-key]');
        const out: string[] = [];
        for (const el of Array.from(
          row?.querySelectorAll<HTMLElement>(
            '[role="cell"] .break-words, [role="cell"] .truncate',
          ) ?? [],
        )) {
          if (el.children.length > 0) continue;
          const cell = el.closest<HTMLElement>('[role="cell"]')!;
          el.textContent = "averyveryverylongmembername.nobreak@gogocash.co";
          const c = cell.getBoundingClientRect();
          const cs = getComputedStyle(cell);
          const left = c.left + Number.parseFloat(cs.paddingLeft);
          const right = c.right - Number.parseFloat(cs.paddingRight);
          const r = el.getBoundingClientRect();
          if (r.right > right + 1 || r.left < left - 1) {
            out.push(
              `${cell.dataset.columnKey}: ${Math.round(r.right - right)}px past its cell`,
            );
          }
        }
        return out;
      },
      { name: route.table },
    );
    expect.soft(spill, "no long word runs out of its cell").toEqual([]);
  });
}
