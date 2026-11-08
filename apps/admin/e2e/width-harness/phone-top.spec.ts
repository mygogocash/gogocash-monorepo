import { expect, type Page } from "@playwright/test";

import { test } from "./fixtures";
import { WIDTH_HARNESS_ROUTES } from "./routes";

/**
 * #5707 (ux-audit item 23): the top of a page on a phone. On the mock admin
 * with every redesign piece on, at 320, 360, 390 and 768 px in light and
 * dark:
 *
 * 1. the page does not scroll sideways;
 * 2. every kit range toggle wraps to a second row and never scrolls sideways
 *    (founder R164, 4 Nov 2026, #4274 and #4350, option C; WCAG 2.2 Reflow
 *    1.4.10): no option hides past the track's end, every option sits
 *    inside the track, the track sits inside its card or column, nothing
 *    fades it, and below 768px Executive's six periods take a second row
 *    (PR #5808 round 3 put back the wrap after a one-row phone strip);
 * 3. Withdraw's payout method strip (`data-edges`, the one phone strip)
 *    sits inside its column; below 768px it fades only while it scrolls, a
 *    frame draws its focus ring inside itself (round 1, M2), and Tab or
 *    Shift+Tab to a frame past either end scrolls it clear of the fades
 *    (round 3, L2);
 * 4. below 768px Withdraw's request list heading sits above the bottom dock;
 * 5. below 768px a header's title sits beside its tile and the subtitle
 *    starts at the tile's left edge (round 1, M3).
 *
 * The widths are set inside the test, so only the 390 projects run it (one
 * per theme); the theme is the project's. The baseline reporter leaves these
 * titles out: they name no page.
 */

const WIDTHS = [320, 360, 390, 768] as const;
const HEIGHT = 844;
/** The bottom dock's height plus a margin: the list must start above it. */
const DOCK = 90;
/** Each strip fade is 20px (`ui/phoneStrip.ts`). */
const FADE = 20;

/**
 * Pages with a kit range toggle (`git grep "<RangeToggle"`), and the three
 * the card names. `toggles` counts the kit toggles in the page's main
 * column, `strips` its phone strips (Withdraw's method frames). `header`
 * marks a page whose head has a tile and a subtitle.
 */
const PAGES: readonly {
  url: string;
  toggles: number;
  strips: number;
  header: boolean;
}[] = [
  { url: "/withdraw", toggles: 0, strips: 1, header: true },
  { url: "/executive", toggles: 1, strips: 0, header: true },
  { url: "/dashboard", toggles: 1, strips: 0, header: true },
  { url: "/referral-payouts", toggles: 1, strips: 0, header: true },
  { url: "/transactions", toggles: 1, strips: 0, header: true },
  { url: "/missing-orders", toggles: 1, strips: 0, header: true },
  { url: "/product-access", toggles: 2, strips: 0, header: true },
  { url: "/brands/parents", toggles: 1, strips: 0, header: true },
  { url: "/referral", toggles: 1, strips: 0, header: true },
  { url: "/referral-programme", toggles: 1, strips: 0, header: true },
  { url: "/invite-funnel", toggles: 1, strips: 0, header: true },
  { url: "/notifications", toggles: 1, strips: 0, header: true },
  { url: "/points", toggles: 2, strips: 0, header: true },
  {
    url: "/withdraw/u1?section=benefits",
    toggles: 1,
    strips: 0,
    header: false,
  },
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

/** A box and the content box of the card or column that holds it. */
type Held = {
  what: string;
  left: number;
  right: number;
  holderLeft: number;
  holderRight: number;
  holder: string;
};

type ToggleBox = Held & {
  /** Px of options hidden past the track's end (0: nothing scrolls). */
  hidden: number;
  overflowX: string;
  wrap: string;
  mask: string;
  edges: string | null;
  /** How many rows the options take. */
  rows: number;
  /** Options that stick out of the track's box. */
  outside: string[];
};

type StripBox = Held & { scrolls: boolean; edges: string | null };

/**
 * Every visible kit range toggle in the page's main column (Withdraw's
 * member hub draws its own column, so `main` holds them all) and every
 * phone strip, each with the card or column it must stay inside.
 */
async function measure(
  page: Page,
): Promise<{ toggles: ToggleBox[]; strips: StripBox[] }> {
  return page.evaluate(() => {
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const held = (el: HTMLElement, what: string) => {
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
      return {
        what,
        left: r.left,
        right: r.right,
        holderLeft:
          h.left + parseFloat(hs.borderLeftWidth) + parseFloat(hs.paddingLeft),
        holderRight:
          h.right -
          parseFloat(hs.borderRightWidth) -
          parseFloat(hs.paddingRight),
        holder: `${holder?.tagName ?? "BODY"}.${holder?.className ?? ""}`.slice(
          0,
          80,
        ),
      };
    };
    const toggles = Array.from(
      document.querySelectorAll<HTMLElement>('main [role="radiogroup"]'),
    )
      .filter(visible)
      .map((el) => {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        const radios = Array.from(
          el.querySelectorAll<HTMLElement>('[role="radio"]'),
        );
        return {
          ...held(el, el.getAttribute("aria-label") ?? "toggle"),
          hidden: el.scrollWidth - el.clientWidth,
          overflowX: s.overflowX,
          wrap: s.flexWrap,
          mask:
            s.maskImage ||
            (s as unknown as { webkitMaskImage?: string }).webkitMaskImage ||
            "none",
          edges: el.getAttribute("data-edges"),
          rows: new Set(
            radios.map((radio) =>
              Math.round(radio.getBoundingClientRect().top),
            ),
          ).size,
          outside: radios
            .filter((radio) => {
              const o = radio.getBoundingClientRect();
              return o.left < r.left - 1 || o.right > r.right + 1;
            })
            .map((radio) => (radio.textContent ?? "").trim()),
        };
      });
    const strips = Array.from(
      document.querySelectorAll<HTMLElement>("[data-edges]"),
    )
      .filter(visible)
      .map((el) => ({
        ...held(
          el,
          el.firstElementChild?.getAttribute("aria-label") ?? "strip",
        ),
        scrolls: el.scrollWidth - el.clientWidth > 1,
        edges: el.getAttribute("data-edges"),
      }));
    return { toggles, strips };
  });
}

function expectHeld(box: Held): void {
  const where = `${box.what} in ${box.holder}`;
  expect(box.left, `${where}: left edge`).toBeGreaterThanOrEqual(
    box.holderLeft - 1,
  );
  expect(box.right, `${where}: right edge`).toBeLessThanOrEqual(
    box.holderRight + 1,
  );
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

/**
 * How far the focused frame of a phone strip sits clear of the strip's
 * edges and of any fade drawn on them (negative: clipped or faded).
 */
async function clearOfFades(
  page: Page,
): Promise<{ name: string; start: number; end: number; edges: string }> {
  await page.waitForTimeout(150);
  return page.evaluate((fade) => {
    const item = document.activeElement as HTMLElement | null;
    const strip = item?.parentElement;
    if (!item || !strip?.hasAttribute("data-edges")) {
      throw new Error("focus is not on a strip frame");
    }
    const s = strip.getBoundingClientRect();
    const r = item.getBoundingClientRect();
    const edges = strip.getAttribute("data-edges") ?? "none";
    const startFade = edges === "start" || edges === "both" ? fade : 0;
    const endFade = edges === "end" || edges === "both" ? fade : 0;
    return {
      name: item.getAttribute("aria-label") ?? "",
      start: r.left - (s.left + startFade),
      end: s.right - endFade - r.right,
      edges,
    };
  }, FADE);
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

      const { toggles, strips } = await measure(page);

      // R164: every toggle wraps, at every width, and never scrolls.
      expect(toggles.length, "range toggles drawn").toBe(target.toggles);
      for (const toggle of toggles) {
        expectHeld(toggle);
        expect(toggle.wrap, `${toggle.what}: wraps`).toBe("wrap");
        expect(toggle.overflowX, `${toggle.what}: no scroll box`).toBe(
          "visible",
        );
        expect(
          toggle.hidden,
          `${toggle.what}: nothing hidden past its end`,
        ).toBeLessThanOrEqual(1);
        expect(toggle.outside, `${toggle.what}: options inside it`).toEqual([]);
        expect(toggle.mask, `${toggle.what}: no fade`).toBe("none");
        expect(toggle.edges, `${toggle.what}: not a phone strip`).toBeNull();
      }
      if (target.url === "/executive" && width < 768) {
        // Six periods (389px) do not fit a phone column: they take a
        // second row instead of a sideways scroll.
        expect(toggles[0]?.rows, "the periods wrap").toBeGreaterThan(1);
      }

      expect(strips.length, "phone strips drawn").toBe(target.strips);
      for (const strip of strips) expectHeld(strip);

      if (width >= 768) return;

      for (const strip of strips) {
        // A fade only while the strip scrolls.
        if (strip.scrolls) expect(strip.edges, strip.what).not.toBe("none");
        else expect(strip.edges, strip.what).toBe("none");
      }

      if (target.strips > 0) {
        // A frame in a strip draws its ring inside itself.
        const frames = page.locator("[data-edges] > button");
        const first = frames.first();
        await page.keyboard.press("Tab");
        await first.focus();
        const ring = await first.evaluate((node) => ({
          visible: node.matches(":focus-visible"),
          offset: getComputedStyle(node).outlineOffset,
        }));
        expect(ring).toEqual({ visible: true, offset: "-2px" });

        // Tab to each next frame, then Shift+Tab back: each shows whole,
        // clear of a drawn fade (round 3, L2).
        const count = await frames.count();
        for (let index = 1; index < count; index += 1) {
          await page.keyboard.press("Tab");
          await expect(frames.nth(index)).toBeFocused();
          const at = await clearOfFades(page);
          expect(
            at.start,
            `${at.name} (${at.edges}): start`,
          ).toBeGreaterThanOrEqual(-1);
          expect(
            at.end,
            `${at.name} (${at.edges}): end`,
          ).toBeGreaterThanOrEqual(-1);
        }
        for (let index = count - 2; index >= 0; index -= 1) {
          await page.keyboard.press("Shift+Tab");
          await expect(frames.nth(index)).toBeFocused();
          const at = await clearOfFades(page);
          expect(
            at.start,
            `${at.name} (${at.edges}): start`,
          ).toBeGreaterThanOrEqual(-1);
          expect(
            at.end,
            `${at.name} (${at.edges}): end`,
          ).toBeGreaterThanOrEqual(-1);
        }
      }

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
