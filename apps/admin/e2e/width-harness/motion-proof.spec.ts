import fs from "node:fs/promises";
import path from "node:path";

import {
  expect,
  type BrowserContext,
  type Page,
  type TestInfo,
} from "@playwright/test";

import { WIDTH_AUTH_FILE } from "./global-setup";
import { test } from "./fixtures";
import {
  comparePngBuffers,
  formatMotionReading,
  formatPngDiff,
  framesOverLimit,
  loafUnsupportedNote,
  type LoafFrame,
} from "./motion";

/**
 * Local motion proof (#5709 M6). Three redesign pages, at 390 and 1280.
 *
 * List enter: Withdraw requests, page size 10, then Next, so the new rows
 * spring after the page is warm. Loading: Category search, with the mock
 * list held 400 ms so the sheen is on screen. Toast: Search rules Save.
 * The page toast does not use ggc-slide-in; the measured motion is the
 * editor closing and the toast arriving. Sign-in options is not used: the
 * mock session's apiRole is super_admin, and that page's Save requires
 * apiRole === "superadmin".
 *
 * Long animation frames are armed after settle, with buffered: false, and
 * only entries that start at or after that mark count. The reduced-motion
 * context is a second browser context so already-mounted CSS and
 * useReducedMotion do not have to remount mid-run. Workers are 1 because
 * the toast proof writes the in-memory mock rule. A failure does not skip
 * the other pages: each page has its own 50 ms reading.
 */

const PAGE_AREA = '[data-testid="detail-panel-layer"]';
const CATEGORY_LIST = "**/api/mock/offer/admin/category/list**";
const SEARCH_DELAY_MS = 400;
const CHIP = "motion-proof";
/** Past the longest token (360 ms) and a spring's rest, short of the test timeout. */
const MOTION_SETTLE_MS = 2_000;

type Preference = "no-preference" | "reduce";

type LoafReading = {
  supported: boolean;
  frames: LoafFrame[];
};

type Proof = {
  id: string;
  url: string;
  heading: string;
  prepare: (page: Page) => Promise<void>;
  trigger: (page: Page) => Promise<void>;
  end: (page: Page) => Promise<void>;
};

async function silenceDevOverlay(page: Page): Promise<void> {
  // Next's dev indicator is a nextjs-portal above the phone sheet (z 45).
  // It is not in a production build. Hide it so a footer Save can be pressed
  // and so the badge cannot drift between the two screenshots.
  await page.evaluate(() => {
    document.querySelectorAll("nextjs-portal").forEach((node) => {
      if (!(node instanceof HTMLElement)) return;
      node.style.setProperty("display", "none", "important");
      node.style.setProperty("pointer-events", "none", "important");
    });
  });
}

async function settle(page: Page): Promise<void> {
  await page
    .waitForLoadState("networkidle", { timeout: 15_000 })
    .catch(() => {});
  await page
    .waitForFunction(
      () => !document.querySelector('[aria-busy="true"]'),
      null,
      { timeout: 10_000 },
    )
    .catch(() => {});
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await finishFiniteAnimations(page);
  await page.waitForTimeout(300);
}

async function finishFiniteAnimations(page: Page): Promise<void> {
  // A paused or pending finite animation never resolves `finished` (the phone
  // sheet's enter has done this). Wait out the motion budget, then jump
  // whatever is still running to its end keyframe so the click and the
  // screenshot see the settled state. Infinite sheens are left for prepareShot.
  const stuck = await page.evaluate(async (budgetMs) => {
    const open = () =>
      document.getAnimations().filter((animation) => {
        const iterations = animation.effect?.getTiming().iterations;
        return iterations !== Infinity && animation.playState !== "finished";
      });
    const started = performance.now();
    while (open().length > 0 && performance.now() - started < budgetMs) {
      await Promise.race([
        Promise.all(
          open().map((animation) => animation.finished.catch(() => undefined)),
        ),
        new Promise((resolve) => setTimeout(resolve, 50)),
      ]);
    }
    return open().map((animation) => {
      const effect = animation.effect;
      const target =
        effect && "target" in effect && effect.target instanceof Element
          ? effect.target
          : null;
      const note = `${animation.playState} ${target?.tagName ?? "?"} ${
        target?.className?.toString().slice(0, 80) ?? ""
      }`;
      try {
        animation.finish();
      } catch {
        try {
          animation.cancel();
        } catch {
          // Already gone.
        }
      }
      return note;
    });
  }, MOTION_SETTLE_MS);
  if (stuck.length > 0) {
    console.log(
      `[motion] force-finished ${stuck.length}: ${stuck.slice(0, 6).join(" | ")}`,
    );
  }
}

async function openAdmin(
  page: Page,
  url: string,
  heading: string,
): Promise<void> {
  await page.addInitScript(() => {
    try {
      window.localStorage.setItem("theme", "light");
    } catch {
      // Storage blocked: the context's colorScheme still applies.
    }
  });
  await page.goto(url);
  await settle(page);
  const landed = new URL(page.url()).pathname;
  expect(landed, `the page sent the browser to ${landed}`).toBe(
    new URL(url, page.url()).pathname,
  );
  await expect(
    page.locator("main h1").first(),
    `the page did not draw its heading "${heading}"`,
  ).toHaveText(heading);
  await expect(
    page.locator(PAGE_AREA),
    "the redesign frame is on (NEXT_PUBLIC_ADMIN_DESIGN_MIX=all)",
  ).toHaveCount(1);
  await silenceDevOverlay(page);
}

async function armLoaf(page: Page): Promise<void> {
  await page.evaluate(() => {
    type Bag = {
      supported: boolean;
      mark: number;
      frames: { duration: number; startTime: number }[];
      observer: PerformanceObserver | null;
    };
    const host = window as Window & { __ggcMotionProof?: Bag };
    const supported =
      typeof PerformanceObserver !== "undefined" &&
      PerformanceObserver.supportedEntryTypes.includes("long-animation-frame");
    const mark = performance.now();
    const frames: Bag["frames"] = [];
    let observer: PerformanceObserver | null = null;
    if (supported) {
      observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.startTime >= mark) {
            frames.push({
              duration: entry.duration,
              startTime: entry.startTime,
            });
          }
        }
      });
      observer.observe({
        type: "long-animation-frame",
        buffered: false,
      });
    }
    host.__ggcMotionProof = { supported, mark, frames, observer };
  });
}

async function readLoaf(page: Page): Promise<LoafReading> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  return page.evaluate(() => {
    type Bag = {
      supported: boolean;
      mark: number;
      frames: { duration: number; startTime: number }[];
      observer: PerformanceObserver | null;
    };
    const host = window as Window & { __ggcMotionProof?: Bag };
    const bag = host.__ggcMotionProof;
    if (!bag) return { supported: false, frames: [] };
    for (const entry of bag.observer?.takeRecords() ?? []) {
      if (entry.startTime >= bag.mark) {
        bag.frames.push({
          duration: entry.duration,
          startTime: entry.startTime,
        });
      }
    }
    bag.observer?.disconnect();
    host.__ggcMotionProof = undefined;
    return { supported: bag.supported, frames: bag.frames.slice() };
  });
}

function reportLoaf(
  id: string,
  width: number,
  preference: Preference,
  reading: LoafReading,
): void {
  const line = formatMotionReading({
    width,
    id,
    preference,
    supported: reading.supported,
    frames: reading.frames,
  });
  console.log(line);
  expect(reading.supported, loafUnsupportedNote(id, width)).toBe(true);
  const over = framesOverLimit(reading.frames);
  expect(
    over,
    `${line} over50=${over.map((frame) => frame.duration.toFixed(1)).join(",")}`,
  ).toEqual([]);
}

async function prepareShot(page: Page): Promise<void> {
  await silenceDevOverlay(page);
  await page.evaluate(() => {
    for (const animation of document.getAnimations()) {
      const iterations = animation.effect?.getTiming().iterations;
      // Drop infinite sheens and finished fills. A finished enter that
      // fills with translateY(0) promotes a layer; the reduced-motion fade
      // does not, and the curve antialiasing then disagrees.
      if (iterations === Infinity || animation.playState === "finished") {
        animation.cancel();
      }
    }
    const isIdentity = (transform: string) => {
      const match = /^(matrix|matrix3d)\(([^)]+)\)$/.exec(transform);
      if (!match) return false;
      const values = match[2].split(",").map((part) => Number(part.trim()));
      const expected =
        match[1] === "matrix"
          ? [1, 0, 0, 1, 0, 0]
          : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
      return (
        values.length === expected.length &&
        values.every((value, index) => value === expected[index])
      );
    };
    document.querySelectorAll("*").forEach((node) => {
      if (!(node instanceof HTMLElement)) return;
      const transform = getComputedStyle(node).transform;
      if (isIdentity(transform)) {
        node.style.setProperty("transform", "none", "important");
      }
    });
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
    window.scrollTo(0, 0);
    document.getSelection()?.removeAllRanges();
    document.querySelectorAll("time, [datetime]").forEach((node) => {
      if (node instanceof HTMLElement) node.style.visibility = "hidden";
    });
    const clock =
      /\b\d+\s*(?:second|minute|hour|day|week|month|year)s?\s+ago\b|\b\d{1,2}\/\d{1,2}\/\d{4}\b|\boldest waiting since\b/i;
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    let current = walker.nextNode();
    while (current) {
      const parent = current.parentElement;
      const text = current.textContent ?? "";
      if (
        parent &&
        parent !== document.body &&
        (parent.textContent ?? "").length <= 120 &&
        clock.test(text)
      ) {
        parent.style.visibility = "hidden";
      }
      current = walker.nextNode();
    }
  });
}

async function shoot(page: Page): Promise<Buffer> {
  return page.screenshot({
    animations: "disabled",
    caret: "hide",
    scale: "css",
    fullPage: false,
  });
}

async function runPass(
  page: Page,
  proof: Proof,
  width: number,
  preference: Preference,
): Promise<Buffer> {
  await openAdmin(page, proof.url, proof.heading);
  await proof.prepare(page);
  await finishFiniteAnimations(page);
  await armLoaf(page);
  await proof.trigger(page);
  await proof.end(page);
  await finishFiniteAnimations(page);
  const reading = await readLoaf(page);
  reportLoaf(proof.id, width, preference, reading);
  await prepareShot(page);
  return shoot(page);
}

async function reducedPage(
  page: Page,
  testInfo: TestInfo,
): Promise<{ context: BrowserContext; page: Page }> {
  const browser = page.context().browser();
  if (!browser) throw new Error("The motion proof needs a browser.");
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("The motion proof needs a viewport.");
  const baseURL = testInfo.project.use.baseURL;
  if (!baseURL) throw new Error("The motion proof needs a baseURL.");
  const context = await browser.newContext({
    baseURL,
    storageState: WIDTH_AUTH_FILE,
    viewport,
    deviceScaleFactor: 1,
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  return { context, page: await context.newPage() };
}

async function prove(
  page: Page,
  testInfo: TestInfo,
  proof: Proof,
): Promise<void> {
  const width = page.viewportSize()?.width ?? 0;
  const normal = await runPass(page, proof, width, "no-preference");
  const reduced = await reducedPage(page, testInfo);
  try {
    const other = await runPass(reduced.page, proof, width, "reduce");
    const diff = comparePngBuffers(normal, other);
    const line = formatPngDiff(proof.id, width, diff);
    console.log(line);
    if (!diff.equal) {
      await fs.mkdir(testInfo.outputDir, { recursive: true });
      const normalPath = path.join(
        testInfo.outputDir,
        `${proof.id}-${width}-normal.png`,
      );
      const reducedPath = path.join(
        testInfo.outputDir,
        `${proof.id}-${width}-reduced.png`,
      );
      await fs.writeFile(normalPath, normal);
      await fs.writeFile(reducedPath, other);
      await testInfo.attach(`${proof.id}-${width}-normal.png`, {
        path: normalPath,
        contentType: "image/png",
      });
      await testInfo.attach(`${proof.id}-${width}-reduced.png`, {
        path: reducedPath,
        contentType: "image/png",
      });
    }
    expect(diff.equal, line).toBe(true);
  } finally {
    await reduced.context.close();
  }
}

async function holdCategorySearch(page: Page): Promise<void> {
  await page.route(CATEGORY_LIST, async (route) => {
    if (route.request().url().includes("search=")) {
      await new Promise((resolve) => setTimeout(resolve, SEARCH_DELAY_MS));
    }
    await route.continue();
  });
}

const withdraw: Proof = {
  id: "withdraw",
  url: "/withdraw?size=10",
  heading: "Withdraw requests",
  prepare: async (page) => {
    await expect(
      page.getByText(/Showing 1 to 10 of \d+ results/),
    ).toBeVisible();
    await page.locator("[data-pager-control=next]").scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollTo(0, 0));
  },
  trigger: async (page) => {
    await page.locator("[data-pager-control=next]").click();
  },
  end: async (page) => {
    await expect(
      page.getByText(/Showing 11 to 20 of \d+ results/),
    ).toBeVisible();
  },
};

const category: Proof = {
  id: "category",
  url: "/category",
  heading: "Category",
  prepare: async (page) => {
    await holdCategorySearch(page);
    const list = page.getByRole("list", { name: "Categories in browse order" });
    await expect(list.getByText("Shopping", { exact: true })).toBeVisible();
    await expect(list.getByText("Travel", { exact: true })).toBeVisible();
  },
  trigger: async (page) => {
    await page
      .getByRole("searchbox", { name: "Search categories" })
      .fill("shop");
    await expect(page.getByText("Loading categories")).toBeVisible();
  },
  end: async (page) => {
    await expect(page.getByText("Loading categories")).toHaveCount(0);
    const list = page.getByRole("list", { name: "Categories in browse order" });
    await expect(list.getByText("Shopping", { exact: true })).toBeVisible();
    await expect(list.getByText("Travel", { exact: true })).toHaveCount(0);
  },
};

const toast: Proof = {
  id: "search-rules",
  url: "/search-config",
  heading: "Search",
  prepare: async (page) => {
    await page.getByRole("button", { name: "Edit GadgetHub CPS" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const save = dialog.getByRole("button", { name: "Save", exact: true });
    if (await save.isDisabled()) {
      const words = dialog.getByRole("textbox", { name: "Search words" });
      await words.fill(CHIP);
      await words.press("Enter");
      await expect(
        dialog.getByRole("button", { name: `Remove ${CHIP}` }),
      ).toBeVisible();
    }
    await expect(save).toBeEnabled();
    const words = dialog.getByRole("textbox", { name: "Search words" });
    if (await words.isVisible()) await words.blur();
    await finishFiniteAnimations(page);
  },
  trigger: async (page) => {
    const save = page
      .getByRole("dialog")
      .getByRole("button", { name: "Save", exact: true });
    await silenceDevOverlay(page);
    await save.click({ timeout: 15_000 });
  },
  end: async (page) => {
    const toastBox = page.locator("[role=status]").filter({ hasText: "Saved" });
    await expect(toastBox).toBeVisible();
    await expect(toastBox).toContainText("GadgetHub CPS · boost");
    await toastBox.hover();
    await expect(page.locator("[data-detail-panel]")).toHaveCount(0);
    await expect(page.getByText(CHIP, { exact: true })).toBeVisible();
  },
};

test("withdraw list enter stays under 50 ms and matches reduced motion", async ({
  page,
}, testInfo) => {
  await prove(page, testInfo, withdraw);
});

test("category loading stays under 50 ms and matches reduced motion", async ({
  page,
}, testInfo) => {
  await prove(page, testInfo, category);
});

test("search-rule toast stays under 50 ms and matches reduced motion", async ({
  page,
}, testInfo) => {
  await prove(page, testInfo, toast);
});
