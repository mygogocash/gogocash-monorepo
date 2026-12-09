import { expect, type Locator, type Page } from "@playwright/test";

import {
  compareMockGaps,
  mockCallOf,
  mockCallsInText,
  statusProblem,
} from "./drawn";
import { test } from "./fixtures";
import {
  controlsOutsideViewport,
  measureCardTargets,
  measurePageWidth,
  type WidthProblem,
} from "./measure";
import {
  FINDING_ATTACHMENT,
  type HarnessFinding,
  type HarnessTheme,
} from "./model";
import {
  WIDTH_HARNESS_ROUTES,
  type HarnessRoute,
  type PanelOpener,
} from "./routes";

/**
 * The admin redesign width harness (#5705 S8). Every built redesign route, on
 * the MOCK admin with NEXT_PUBLIC_ADMIN_DESIGN_MIX=all, at 360, 390, 768, 1024,
 * 1280 and 1920 px in light and dark (one Playwright project per width and theme, see
 * playwright.width.config.ts). Each test first checks that the page drew what
 * it claims, and stops when it did not: the HTTP status, no redirect, the
 * route's heading, the theme and the frame. Then:
 *
 * 0. every mock read the page made was answered, except the route's declared
 *    `mockGaps` (and each of those still fails), and the page threw no
 *    uncaught error;
 * 1. the page does not scroll sideways: scrollWidth - innerWidth <= 1;
 * 2. every visible control sits inside the viewport (a control in a box that
 *    scrolls sideways counts when that box is inside it);
 * 3. on a page with a side panel: the panel opens, focus moves in, its
 *    controls sit inside the viewport, it closes, and focus returns to the
 *    button that opened it. Below 768px it is a full-screen sheet: it takes
 *    the window's width, the list behind is inert, and Back closes it.
 *
 * The checks are soft, so one run lists every problem on every page; the
 * baseline reporter turns them into the table the phone work (#5707) reads.
 */

const PANEL = '[data-testid="detail-panel-layer"] [role="dialog"]';
/** The frame's page area: the content column and its side-panel layer. */
const PAGE_AREA = '[data-testid="detail-panel-layer"]';

function words(problems: readonly WidthProblem[]): string[] {
  return problems.map((p) => `${p.what} at x ${p.left} to ${p.right}`);
}

/** Wait for the page's first reads to land, without hanging on a poll. */
async function settle(page: Page): Promise<void> {
  await page
    .waitForLoadState("networkidle", { timeout: 15_000 })
    .catch(() => {});
  await page
    .waitForFunction(
      () => !document.querySelector('[aria-busy="true"]'),
      null,
      {
        timeout: 10_000,
      },
    )
    .catch(() => {});
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await animationsDone(page);
  // One more frame for layout after the last answer.
  await page.waitForTimeout(300);
}

/**
 * Wait for running slides and fades to end, so a box is measured where it
 * stops (the side panel slides in from the right). The config also asks for
 * reduced motion, which turns most of them off.
 */
async function animationsDone(page: Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ).then(() => undefined),
  );
}

/** The kit DataTable draws cards below this width and the table from it. */
const TABLE_FROM = 768;

/**
 * A stacked list (#5707 S12): below 768 px a list of cards with that name and
 * no table, from 768 px the table and no cards. Soft, like every check here.
 */
async function checkStacked(page: Page, name: string): Promise<void> {
  const phone = (page.viewportSize()?.width ?? 0) < TABLE_FROM;
  const area = page.locator(PAGE_AREA).locator("xpath=..");
  const cards = area.getByRole("list", { name, exact: true });
  const table = area.getByRole("table", { name, exact: true });
  await expect
    .soft(
      phone ? cards : table,
      `the ${name} list is ${phone ? "cards" : "a table"}`,
    )
    .toBeVisible();
  await expect
    .soft(
      phone ? table : cards,
      `the ${name} list is not also ${phone ? "a table" : "cards"}`,
    )
    .toHaveCount(0);
  // Below 768 px the cards' controls are phone touch targets (#5707), on this
  // list's cards only, so a page with two lists reports each problem once.
  if (phone && (await cards.count()) === 1) {
    expect
      .soft(
        words(await cards.evaluate(measureCardTargets)),
        `every control on the ${name} cards is 44px and no pill in an action group is stretched`,
      )
      .toEqual([]);
    expect
      .soft(
        await openedMenuProblems(page, cards),
        `every item of a menu opened from the ${name} cards sits inside the viewport`,
      )
      .toEqual([]);
  }
}

/** The most menus opened per list: the cards share one layout. */
const MENUS_PER_LIST = 3;

/**
 * Opens each menu a card's action group holds (Admin users' "More for …"),
 * measures its items against the viewport, and closes it with Escape. A
 * closed card cannot show where its menu opens: on PR #5789 the menu opened
 * at x -123 to 77 on every phone width while every closed card passed
 * (review round 1, M1).
 */
async function openedMenuProblems(
  page: Page,
  cards: Locator,
): Promise<string[]> {
  const openers = cards.locator(
    '[role="group"][aria-label^="Actions for"] [aria-haspopup="menu"]',
  );
  const count = Math.min(await openers.count(), MENUS_PER_LIST);
  const problems: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const opener = openers.nth(index);
    const label =
      (await opener.getAttribute("aria-label")) ?? `menu ${index + 1}`;
    try {
      await opener.click({ timeout: 15_000 });
    } catch (error) {
      problems.push(
        `${label} could not be clicked: ${String(error).split("\n")[0]}`,
      );
      continue;
    }
    const menu = page.getByRole("menu").first();
    try {
      await menu.waitFor({ state: "visible", timeout: 5_000 });
    } catch {
      problems.push(`${label} opened no menu`);
      continue;
    }
    await animationsDone(page);
    for (const problem of words(
      await page.evaluate(controlsOutsideViewport, '[role="menu"]'),
    )) {
      problems.push(`${label}: ${problem}`);
    }
    await page.keyboard.press("Escape");
    try {
      await menu.waitFor({ state: "hidden", timeout: 5_000 });
    } catch {
      problems.push(`${label}: Escape left the menu open`);
    }
  }
  return problems;
}

async function checkPanel(
  page: Page,
  opener: PanelOpener,
): Promise<NonNullable<HarnessFinding["panel"]>> {
  const result: NonNullable<HarnessFinding["panel"]> = {
    opened: false,
    focusMovedIn: false,
    controlsOutside: [],
    closed: false,
    focusReturned: false,
  };
  const area = page.locator(PAGE_AREA).locator("xpath=..");
  // A table below 768 px is a list of cards (#5707 S12), so `inTable` looks
  // in whichever of the two the page draws.
  const scope = opener.inTable
    ? area.getByRole("table").or(area.getByRole("list"))
    : area;
  const button = scope.getByRole("button", { name: opener.name }).first();
  try {
    await button.click({ timeout: 15_000 });
  } catch (error) {
    result.problem = `the button that opens the panel could not be clicked: ${String(error).split("\n")[0]}`;
    expect.soft(result.problem, "the side panel opens").toBe("");
    return result;
  }
  const panel = page.locator(PANEL);
  await expect.soft(panel, "the side panel opens").toBeVisible();
  result.opened = await panel.isVisible();
  if (!result.opened) return result;
  // Let the panel's own reads land, so it is measured with its data and a
  // read the mock cannot answer is seen on every run, not only on slow ones.
  await settle(page);

  await expect.soft
    .poll(() => holdsFocus(panel), {
      message: "focus moves into the open panel",
      timeout: 5_000,
    })
    .toBe(true);
  result.focusMovedIn = await holdsFocus(panel);

  result.controlsOutside = words(
    await page.evaluate(controlsOutsideViewport, PANEL),
  );
  expect
    .soft(
      result.controlsOutside,
      "every control in the open panel sits inside the viewport",
    )
    .toEqual([]);

  // Below 768px the panel is a full-screen sheet with Back, and the list
  // behind it is inert (#5707 S10); from 768px it closes by its close icon.
  const sheet = (page.viewportSize()?.width ?? 0) < 768;
  if (sheet) {
    const box = await panel.boundingBox();
    expect
      .soft(
        box ? { left: Math.round(box.x), width: Math.round(box.width) } : null,
        "the sheet takes the window's whole width",
      )
      .toEqual({ left: 0, width: page.viewportSize()?.width });
    expect
      .soft(
        await button.evaluate((el) => el.closest("[inert]") !== null),
        "the list behind the sheet is inert",
      )
      .toBe(true);
  }

  try {
    await panel
      .getByRole(
        "button",
        sheet
          ? { name: "Back to the list", exact: true }
          : { name: /^Close\b/ },
      )
      .first()
      .click({ timeout: 15_000 });
  } catch (error) {
    result.problem = `the panel's ${sheet ? "Back" : "Close"} button could not be clicked: ${String(error).split("\n")[0]}`;
    expect.soft(result.problem, "the side panel closes").toBe("");
    return result;
  }
  await expect.soft(panel, "the side panel closes").toBeHidden();
  result.closed = !(await panel.isVisible());

  await expect.soft
    .poll(() => isFocused(button), {
      message: "focus returns to the button that opened the panel",
      timeout: 5_000,
    })
    .toBe(true);
  result.focusReturned = await isFocused(button);
  return result;
}

/** Whether focus sits on or inside the element; false when it is gone. */
function holdsFocus(target: Locator): Promise<boolean> {
  return target
    .evaluate((el) => el.contains(document.activeElement), null, {
      timeout: 2_000,
    })
    .catch(() => false);
}

/** Whether the element itself has focus; false when it is gone. */
function isFocused(target: Locator): Promise<boolean> {
  return target
    .evaluate((el) => el === document.activeElement, null, { timeout: 2_000 })
    .catch(() => false);
}

async function checkRoute(
  page: Page,
  route: HarnessRoute,
  theme: HarnessTheme,
  origin: string,
): Promise<HarnessFinding> {
  // The saved choice wins over the computer's setting (app/layout.tsx), so
  // store the theme under test before the page's first script runs.
  await page.addInitScript((value) => {
    try {
      window.localStorage.setItem("theme", value);
    } catch {
      // Storage blocked: the project's colorScheme still applies.
    }
  }, theme);
  // Every mock read that fails while the page is open, panel included.
  const failedMockCalls = new Set<string>();
  page.on("response", (response) => {
    if (response.status() < 400) return;
    const call = mockCallOf(
      response.url(),
      response.request().method(),
      origin,
    );
    if (call) failedMockCalls.add(call);
  });
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => {
    pageErrors.push(error.message.split("\n")[0].slice(0, 200));
  });
  if (route.route === "/request-access") {
    await page.route("**/api/auth/access-request", (reqRoute) =>
      reqRoute.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          email: "applicant@gogocash.co",
          whitelisted: false,
          request: null,
        }),
      }),
    );
  }
  const response = await page.goto(route.url);
  await settle(page);
  if (route.route === "/request-access") {
    await expect(page.locator("#request-access-purpose")).toBeVisible();
  }

  // A run that is not drawing what it claims proves nothing: a typo's 404,
  // a redirect to the sign-in or Access denied page, or an error boundary
  // would otherwise be measured, and pass, under this page's name.
  // Each message is the report's "did not finish" reason, so it names the
  // problem.
  const status = statusProblem(response?.status() ?? null, route.expectStatus);
  expect(status, status ?? "").toBeNull();
  const landed = new URL(page.url()).pathname;
  expect(landed, `the page sent the browser to ${landed}`).toBe(
    new URL(route.url, origin).pathname,
  );
  if (route.heading !== null) {
    await expect(
      page.locator(route.outsideFrame ? "h1" : "main h1").first(),
      `the page did not draw its heading "${route.heading}"`,
    ).toHaveText(route.heading);
  }
  expect(
    await page.evaluate(() =>
      document.documentElement.classList.contains("dark"),
    ),
    `the page draws in ${theme}`,
  ).toBe(theme === "dark");
  if (!route.outsideFrame) {
    await expect(
      page.locator(PAGE_AREA),
      "the redesign frame is on (NEXT_PUBLIC_ADMIN_DESIGN_MIX=all)",
    ).toHaveCount(1);
  }

  const width = await page.evaluate(measurePageWidth);
  const finding: HarnessFinding = {
    url: route.url,
    width: page.viewportSize()?.width ?? 0,
    theme,
    overflow: width.overflow,
    culprits: words(width.culprits),
    controlsOutside: words(await page.evaluate(controlsOutsideViewport, null)),
    panel: null,
    mockErrors: [],
    mockGaps: [...(route.mockGaps ?? [])],
    pageErrors,
  };
  expect
    .soft(
      finding.overflow,
      `the page scrolls sideways by ${finding.overflow}px: ${finding.culprits.join("; ")}`,
    )
    .toBeLessThanOrEqual(1);
  expect
    .soft(
      finding.controlsOutside,
      "every visible control sits inside the viewport",
    )
    .toEqual([]);

  // #5707: a wide page fills the main panel's content area, a reading page
  // stops at 1040px. Checked where the panel is wider than a reading page.
  const container = await page.evaluate(() => {
    const box = document.querySelector<HTMLElement>("main [data-page-width]");
    const parent = box?.parentElement;
    if (!box || !parent) return null;
    return {
      kind: box.dataset.pageWidth ?? "",
      width: Math.round(box.getBoundingClientRect().width),
      room: Math.round(
        parent.getBoundingClientRect().width -
          parseFloat(getComputedStyle(parent).paddingLeft) -
          parseFloat(getComputedStyle(parent).paddingRight),
      ),
    };
  });
  if (container && finding.width >= 1280) {
    if (container.kind === "wide") {
      expect
        .soft(
          container.width,
          `a wide page fills the panel (${container.room}px of room)`,
        )
        .toBeGreaterThanOrEqual(container.room - 1);
    } else {
      expect
        .soft(container.width, "a reading page stops at 1040px")
        .toBeLessThanOrEqual(1040);
    }
  }

  if (route.stacked) await checkStacked(page, route.stacked);

  if (route.panel) finding.panel = await checkPanel(page, route.panel);

  // A read made on the server never reaches the browser as a request, but
  // its error does reach the page.
  for (const call of mockCallsInText(await page.locator("body").innerText())) {
    failedMockCalls.add(call);
  }
  finding.mockErrors = [...failedMockCalls].sort();
  const gaps = compareMockGaps(finding.mockGaps, failedMockCalls);
  expect
    .soft(
      gaps.undeclared,
      "every mock read the page made was answered (declare a real gap in routes.ts mockGaps)",
    )
    .toEqual([]);
  expect
    .soft(
      gaps.answered,
      "each declared mock gap still fails (drop the ones the mock now answers)",
    )
    .toEqual([]);
  expect.soft(pageErrors, "the page threw no uncaught error").toEqual([]);
  if (route.softNavigation)
    await checkSoftNavigation(page, route.softNavigation);
  return finding;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The tab title after each soft navigation starts with the page's h1, as
 * `<h1> · <record> | GoGoCash Admin` (frame/documentTitle.ts). Run last, so
 * the width checks above measured the page as it first drew.
 */
async function checkSoftNavigation(
  page: Page,
  nav: NonNullable<HarnessRoute["softNavigation"]>,
): Promise<void> {
  await page.goto(nav.start);
  await settle(page);
  for (const name of nav.links) {
    await page.getByRole("main").getByRole("link", { name }).first().click();
    await settle(page);
    const heading = (await page.locator("main h1").first().innerText()).trim();
    await expect
      .soft(
        page,
        `after following ${String(name)}, the tab title starts with the heading "${heading}"`,
      )
      .toHaveTitle(
        new RegExp(`^${escapeRegExp(heading)}( · .+)? \\| GoGoCash Admin$`),
      );
  }
}

function defineRouteTest(route: HarnessRoute): void {
  test(route.url, async ({ page, theme, baseURL }, testInfo) => {
    if (!baseURL) throw new Error("The width harness needs a baseURL.");
    const finding = await checkRoute(
      page,
      route,
      theme,
      new URL(baseURL).origin,
    );
    await testInfo.attach(FINDING_ATTACHMENT, {
      body: JSON.stringify(finding),
      contentType: "application/json",
    });
  });
}

for (const route of WIDTH_HARNESS_ROUTES.filter((r) => !r.signedOut)) {
  defineRouteTest(route);
}

test.describe("signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  for (const route of WIDTH_HARNESS_ROUTES.filter((r) => r.signedOut)) {
    defineRouteTest(route);
  }
});
