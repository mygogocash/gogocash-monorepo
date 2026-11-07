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
 *    starts at the tile's left edge (round 1, M3);
 * 6. a tap or a click on a toggle option that shows only in a fade picks it
 *    on the first press, at 360 and 320 (round 2, M1: a reveal on focus
 *    scrolled the option from under the finger between mousedown and
 *    mouseup).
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

/** Where to press an option that shows only in a fade. */
type FadePress = {
  name: string;
  /** The option checked before the press. */
  checked: string | null;
  x: number;
  y: number;
  scrollLeft: number;
  /** The px the track can still scroll toward the option. */
  room: number;
  /** The option is what the press point hits before the press. */
  hits: boolean;
};

/**
 * Swipes the toggle named `label` to the first place where an unchecked
 * option shows inside the `side` fade with room left to scroll toward it
 * (the place a person taps to reach a hidden option), and says where to
 * press. A reveal run by the press's focus would scroll the option out from
 * under that point before mouseup, so the click would land on the track and
 * pick nothing (PR #5808 review round 2, M1). The end fade is swiped to from
 * the track's start, the start fade from its end. Null: no such place.
 */
async function swipeToFade(
  page: Page,
  label: string,
  side: "start" | "end",
): Promise<FadePress | null> {
  const found = await page.evaluate(
    ({ label, side }) => {
      const FADE = 20;
      const track = Array.from(
        document.querySelectorAll<HTMLElement>('[role="radiogroup"]'),
      ).find((el) => el.getAttribute("aria-label") === label);
      if (!track) throw new Error(`no toggle named ${label}`);
      // On screen, where a finger can reach it and a point can hit it.
      track.scrollIntoView({ block: "center", inline: "nearest" });
      const radios = Array.from(
        track.querySelectorAll<HTMLElement>('[role="radio"]'),
      );
      const checked =
        radios
          .find((radio) => radio.getAttribute("aria-checked") === "true")
          ?.textContent?.trim() ?? null;
      const max = track.scrollWidth - track.clientWidth;
      const box = track.getBoundingClientRect();
      const places: number[] = [];
      for (let left = 0; left <= max; left += 2) places.push(left);
      if (side === "start") places.reverse();
      for (const left of places) {
        track.scrollLeft = left;
        const now = track.scrollLeft;
        for (const [index, option] of radios.entries()) {
          if (option.getAttribute("aria-checked") === "true") continue;
          // An option at the track's own end has no room past it.
          if (side === "end" ? index === radios.length - 1 : index === 0) {
            continue;
          }
          const at = option.getBoundingClientRect();
          const from =
            side === "end"
              ? Math.max(at.left, box.right - FADE)
              : Math.max(at.left, box.left + 1);
          const to =
            side === "end"
              ? Math.min(at.right, box.right - 1)
              : Math.min(at.right, box.left + FADE);
          if (to - from < 6) continue;
          const x = (from + to) / 2;
          // How far a reveal would scroll, and whether that moves the
          // option out from under x.
          const room = side === "end" ? max - now : now;
          const shift =
            side === "end"
              ? Math.min(room, at.right - (box.right - FADE))
              : Math.min(room, box.left + FADE - at.left);
          const lost =
            side === "end" ? at.right - shift <= x : at.left + shift >= x;
          if (!lost) continue;
          const y = at.top + at.height / 2;
          const hit = document.elementFromPoint(x, y);
          return {
            name: (option.textContent ?? "").trim(),
            checked,
            x,
            y,
            scrollLeft: now,
            room,
            hits: !!hit && option.contains(hit),
          };
        }
      }
      return null;
    },
    { label, side },
  );
  // Let the scroll's own measure (the fade) settle before the press.
  await page.waitForTimeout(200);
  return found;
}

/**
 * Item 6: where a swipe leaves an option showing in a fade with room to
 * scroll past it, a tap and a click on that sliver each pick the option on
 * the first press: its question opens (Product access asks before some
 * changes) or it is checked. Product access at 360, swiped back from its
 * end, is the review's case. Executive's periods leave a non-last option in
 * the end fade only on a 320px screen. The tap and the click use different
 * Product access toggles, and each puts the mock's mode back, so runs that
 * share a server do not change each other's start.
 */
test.describe("a press on a toggle option in a fade", () => {
  test.use({ hasTouch: true });

  const CASES = [
    {
      url: "/product-access",
      width: 360,
      side: "start",
      labels: {
        tap: "Who can use GoGoSpend",
        click: "Who can use GoGoCompare",
      },
      saves: true,
    },
    {
      url: "/executive",
      width: 320,
      side: "end",
      labels: { tap: "Period", click: "Period" },
      saves: false,
    },
    {
      url: "/executive",
      width: 320,
      side: "start",
      labels: { tap: "Period", click: "Period" },
      saves: false,
    },
  ] as const;

  for (const target of CASES) {
    for (const how of ["tap", "click"] as const) {
      test(`${target.url} at ${target.width}: a ${how} in the ${target.side} fade picks the option first time`, async ({
        page,
      }, testInfo) => {
        test.skip(
          testInfo.project.name !== "390-light",
          "sets its own width; the theme does not change a press",
        );
        const label = target.labels[how];
        await page.setViewportSize({ width: target.width, height: HEIGHT });
        await open(page, target.url, headingOf(target.url));

        const at = await swipeToFade(page, label, target.side);
        expect(
          at,
          `${label}: an option shows in the ${target.side} fade with room to scroll`,
        ).not.toBeNull();
        if (!at) return;
        expect(at.hits, `${at.name} is under the press`).toBe(true);
        expect(at.room, "room to scroll past it").toBeGreaterThan(0);

        if (how === "tap") await page.touchscreen.tap(at.x, at.y);
        else await page.mouse.click(at.x, at.y);

        const toggle = page.getByRole("radiogroup", { name: label });
        const dialog = page.getByRole("dialog");
        const pressed = toggle.getByRole("radio", {
          name: at.name,
          exact: true,
          checked: true,
        });
        await expect(dialog.or(pressed), `${at.name} picked`).toBeVisible();

        if (!target.saves || !at.checked) return;
        // Put the mock's mode back.
        if (await dialog.isVisible()) {
          await page.keyboard.press("Escape");
          await expect(dialog).toBeHidden();
          return;
        }
        await toggle
          .getByRole("radio", { name: at.checked, exact: true })
          .click();
        const before = toggle.getByRole("radio", {
          name: at.checked,
          exact: true,
          checked: true,
        });
        await expect(dialog.or(before)).toBeVisible();
        // Only a way back to Everyone asks first.
        if (await dialog.isVisible()) {
          await dialog
            .getByRole("button", { name: "Open to everyone" })
            .click();
        }
        await expect(before).toBeVisible();
      });
    }
  }
});
