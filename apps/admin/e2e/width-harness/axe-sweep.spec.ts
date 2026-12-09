import axe from "axe-core";
import { expect, type Page } from "@playwright/test";

import {
  AXE_ATTACHMENT,
  AXE_WCAG_21_A_AA_TAGS,
  axeHitsFromRaw,
  formatAxeSummary,
  splitAxeHits,
  type AxeHit,
  type AxeRawViolation,
  type AxeSweepRow,
} from "./axe";
import { AXE_ALLOWLIST } from "./axe-allowlist";
import { statusProblem } from "./drawn";
import { test } from "./fixtures";
import type { HarnessTheme } from "./model";
import { WIDTH_HARNESS_ROUTES, type HarnessRoute } from "./routes";

/**
 * Playwright axe sweep (#5708 S19). Every built redesign route, on the width
 * harness's mock admin, at 390 and 1280 in light and dark. WCAG 2.1 A and AA.
 * A serious or critical violation fails the route unless the allowlist names
 * that node. The summary line is the rule, the node count and the first
 * selector. Element HTML stays in the page.
 *
 * `AXE_COLLECT=1` records the rows and does not fail, so a first run can
 * fill the allowlist. `AXE_PLANT_UNNAMED=1` plants a nameless icon button on
 * each visited page; `npm run test:axe` sets neither. The planted-button
 * test below always plants one, and it must stay unexplained.
 */

const PAGE_AREA = '[data-testid="detail-panel-layer"]';
const PLANTED_ID = "axe-planted-unnamed";

type BrowserAxe = {
  run: (
    context: Document,
    options: {
      runOnly: { type: "tag"; values: readonly string[] };
      resultTypes: ["violations"];
    },
  ) => Promise<{ violations: AxeRawViolation[] }>;
};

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
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter(
          (animation) => animation.effect?.getTiming().iterations !== Infinity,
        )
        .map((animation) => animation.finished.catch(() => undefined)),
    ).then(() => undefined),
  );
  await page.waitForTimeout(300);
}

async function openRoute(
  page: Page,
  route: HarnessRoute,
  theme: HarnessTheme,
  origin: string,
): Promise<void> {
  await page.addInitScript((value) => {
    try {
      window.localStorage.setItem("theme", value);
    } catch {
      // Storage blocked: the project's colorScheme still applies.
    }
  }, theme);
  // axe.source is the injectable bundle. An init script runs before the
  // page and is not subject to the page's CSP. @axe-core/playwright is not
  // a dependency of this app.
  await page.addInitScript({ content: axe.source });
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
}

/** A nameless icon button, added in the page only. It is not in source. */
async function plantUnnamedButton(page: Page): Promise<void> {
  await page.evaluate((id) => {
    const host = document.querySelector("main") ?? document.body;
    const button = document.createElement("button");
    button.type = "button";
    button.id = id;
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("aria-hidden", "true");
    button.append(icon);
    host.append(button);
  }, PLANTED_ID);
}

async function runAxe(page: Page): Promise<AxeHit[]> {
  const violations = await page.evaluate(
    async (tags) => {
      const browserAxe = (window as unknown as { axe?: BrowserAxe }).axe;
      if (!browserAxe) throw new Error("axe-core did not load in the page");
      const result = await browserAxe.run(document, {
        runOnly: { type: "tag", values: tags },
        resultTypes: ["violations"],
      });
      return result.violations.map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        nodes: violation.nodes.map((node) => ({ target: node.target })),
      }));
    },
    [...AXE_WCAG_21_A_AA_TAGS],
  );
  return axeHitsFromRaw(violations);
}

function defineRouteTest(route: HarnessRoute): void {
  test(route.url, async ({ page, theme, baseURL }, testInfo) => {
    if (!baseURL) throw new Error("The axe sweep needs a baseURL.");
    const width = page.viewportSize()?.width ?? 0;
    await openRoute(page, route, theme, new URL(baseURL).origin);
    if (process.env.AXE_PLANT_UNNAMED === "1") await plantUnnamedButton(page);
    const where = { url: route.url, width, theme };
    const hits = await runAxe(page);
    const { unexplained, allowedNodes } = splitAxeHits(
      hits,
      AXE_ALLOWLIST,
      where,
    );
    const row: AxeSweepRow = { ...where, hits, unexplained, allowedNodes };
    console.log(formatAxeSummary(where, unexplained, allowedNodes));
    await testInfo.attach(AXE_ATTACHMENT, {
      body: JSON.stringify(row),
      contentType: "application/json",
    });
    if (process.env.AXE_COLLECT === "1") return;
    expect(
      unexplained,
      formatAxeSummary(where, unexplained, allowedNodes),
    ).toEqual([]);
  });
}

for (const route of WIDTH_HARNESS_ROUTES.filter((item) => !item.signedOut)) {
  defineRouteTest(route);
}

test.describe("signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  for (const route of WIDTH_HARNESS_ROUTES.filter((item) => item.signedOut)) {
    defineRouteTest(route);
  }
});

test("planted unnamed icon button fails button-name", async ({
  page,
  theme,
  baseURL,
}) => {
  if (!baseURL) throw new Error("The axe sweep needs a baseURL.");
  const fee = WIDTH_HARNESS_ROUTES.find((route) => route.url === "/fee");
  if (!fee) throw new Error("The axe sweep plants its button on /fee.");
  await openRoute(page, fee, theme, new URL(baseURL).origin);
  await plantUnnamedButton(page);
  const where = { url: fee.url, width: page.viewportSize()?.width ?? 0, theme };
  const hits = await runAxe(page);
  const planted = hits.find(
    (hit) =>
      hit.rule === "button-name" &&
      (hit.impact === "serious" || hit.impact === "critical") &&
      hit.selectors.some((selector) => selector.includes(PLANTED_ID)),
  );
  expect(planted, "button-name on the planted icon button").toBeTruthy();
  const { unexplained } = splitAxeHits(
    planted ? [planted] : [],
    AXE_ALLOWLIST,
    where,
  );
  expect(
    unexplained.some((hit) =>
      hit.selectors.some((selector) => selector.includes(PLANTED_ID)),
    ),
    "the allowlist must not cover the planted button",
  ).toBe(true);
});
