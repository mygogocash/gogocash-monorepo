import axe from "axe-core";
import { expect, type Page } from "@playwright/test";

import {
  AXE_WCAG_21_A_AA_TAGS,
  axeHitsFromRaw,
  formatAxeSummary,
  splitAxeHits,
  type AxeHit,
  type AxeRawViolation,
} from "./axe";
import { AXE_ALLOWLIST } from "./axe-allowlist";
import { test } from "./fixtures";
import type { HarnessTheme } from "./model";

/**
 * The command palette's member and record lookup in a real browser (#5796,
 * slice 2b), on the width harness's mock admin, at 390 and 1280 in light and
 * dark. Named so the axe config's `testMatch` runs it with the route sweep
 * (`npm run test:axe`), in the same four projects.
 *
 * What the vitest sweep cannot judge, this does: axe's `color-contrast` on
 * every state of the palette (loading, rows, nothing found, a server failure,
 * a refusal, a rate limit), and the pixels of the 390 sheet.
 *
 * Failures are planted at the one request the palette adds,
 * `POST /api/mock/admin/lookup`, so every state is drawn by the real code.
 * Nothing in the allowlist covers the palette: a hit here is a finding.
 */

const PAGE = "/fee";
const LOOKUP = "**/api/mock/admin/lookup";
const SOMCHAI_ID = "665f0c0ffee00000000000a1";
/** Cold `next dev` compiles the lookup route on its first request. */
const FIRST_ANSWER = { timeout: 30_000 };

type BrowserAxe = {
  run: (
    context: Element,
    options: {
      runOnly: { type: "tag"; values: readonly string[] };
      resultTypes: ["violations"];
    },
  ) => Promise<{ violations: AxeRawViolation[] }>;
};

async function settle(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(300);
}

async function openPage(page: Page, theme: HarnessTheme): Promise<void> {
  await page.addInitScript((value) => {
    try {
      window.localStorage.setItem("theme", value);
    } catch {
      // Storage blocked: the project's colorScheme still applies.
    }
  }, theme);
  await page.addInitScript({ content: axe.source });
  await page.goto(PAGE);
  await expect(page.locator("main h1").first()).toHaveText("Fee structure");
  await expect(page.locator('[data-testid="detail-panel-layer"]')).toHaveCount(
    1,
  );
  await settle(page);
}

async function openPalette(page: Page) {
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Find a page or record" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("combobox")).toBeFocused();
  return dialog;
}

/** axe on the open palette only: the page behind it is the route sweep's. */
async function axeOnPalette(page: Page): Promise<AxeHit[]> {
  const violations = await page.evaluate(
    async (tags) => {
      const browserAxe = (window as unknown as { axe?: BrowserAxe }).axe;
      if (!browserAxe) throw new Error("axe-core did not load in the page");
      const dialog = document.querySelector('[role="dialog"]');
      if (!dialog) throw new Error("no palette is open to judge");
      const result = await browserAxe.run(dialog, {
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

async function expectPaletteClean(
  page: Page,
  theme: HarnessTheme,
  state: string,
): Promise<void> {
  await settle(page);
  const where = {
    url: `${PAGE} (palette: ${state})`,
    width: page.viewportSize()?.width ?? 0,
    theme,
  };
  const hits = await axeOnPalette(page);
  const { unexplained, allowedNodes } = splitAxeHits(
    hits,
    AXE_ALLOWLIST,
    where,
  );
  expect(
    unexplained,
    formatAxeSummary(where, unexplained, allowedNodes),
  ).toEqual([]);
}

/** Answers the lookup with a failure, as the API would. */
async function failLookup(
  page: Page,
  status: number,
  message: string,
  headers: Record<string, string> = {},
): Promise<void> {
  await page.route(LOOKUP, (route) =>
    route.fulfill({
      status,
      contentType: "application/json",
      headers,
      body: JSON.stringify({ statusCode: status, message }),
    }),
  );
}

const STATES: readonly {
  name: string;
  typed: string;
  arrange?: (page: Page) => Promise<void>;
  seen: (dialog: ReturnType<Page["locator"]>) => Promise<void>;
}[] = [
  {
    name: "loading",
    typed: "somchai",
    // A request that is never answered holds the palette in its loading state.
    arrange: async (page) => {
      await page.route(LOOKUP, () => {});
    },
    seen: async (dialog) => {
      await expect(
        dialog.getByText("Searching members and records"),
      ).toBeVisible();
    },
  },
  {
    name: "a member row",
    typed: "somchai",
    seen: async (dialog) => {
      await expect(
        dialog.getByRole("option", { name: "somchai.k" }),
      ).toBeVisible(FIRST_ANSWER);
    },
  },
  {
    name: "record rows",
    typed: "LZD-555",
    seen: async (dialog) => {
      // `exact`: a name matches as a substring otherwise, and "Find linked
      // records for “LZD-555”" holds it too.
      await expect(
        dialog.getByRole("option", { name: "LZD-555", exact: true }),
      ).toHaveCount(2, FIRST_ANSWER);
    },
  },
  {
    name: "nothing found",
    typed: "zzzz",
    seen: async (dialog) => {
      await expect(
        dialog.getByText("No member or record matches."),
      ).toBeVisible(FIRST_ANSWER);
    },
  },
  {
    name: "a server failure",
    typed: "somchai",
    arrange: (page) => failLookup(page, 500, "Lookup backend unavailable"),
    seen: async (dialog) => {
      await expect(dialog.getByRole("alert")).toContainText(
        "Lookup backend unavailable",
        FIRST_ANSWER,
      );
      await expect(
        dialog.getByRole("button", { name: "Try again" }),
      ).toBeVisible();
    },
  },
  {
    name: "a refusal",
    typed: "somchai",
    arrange: (page) =>
      failLookup(page, 403, "Your role cannot look members up"),
    seen: async (dialog) => {
      await expect(dialog.getByRole("alert")).toContainText(
        "Your role cannot look members up",
        FIRST_ANSWER,
      );
      await expect(
        dialog.getByRole("button", { name: "Try again" }),
      ).toHaveCount(0);
    },
  },
  {
    name: "a rate limit",
    typed: "somchai",
    arrange: (page) =>
      failLookup(page, 429, "Too many lookups", { "retry-after": "30" }),
    seen: async (dialog) => {
      await expect(
        dialog.getByText("Too many requests right now."),
      ).toBeVisible(FIRST_ANSWER);
    },
  },
];

for (const state of STATES) {
  test(`the palette in ${state.name} passes axe with contrast`, async ({
    page,
    theme,
  }) => {
    await openPage(page, theme);
    await state.arrange?.(page);
    const dialog = await openPalette(page);
    await dialog.getByRole("combobox").fill(state.typed);
    await state.seen(dialog);
    await expectPaletteClean(page, theme, state.name);
  });
}

test("a planted unnamed button in the palette fails axe, so the check reads the palette", async ({
  page,
  theme,
}) => {
  await openPage(page, theme);
  await openPalette(page);
  await page.evaluate(() => {
    const host = document.querySelector('[role="dialog"]');
    if (!host) throw new Error("no palette to plant a button in");
    const button = document.createElement("button");
    button.type = "button";
    button.id = "palette-planted-unnamed";
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("aria-hidden", "true");
    button.append(icon);
    host.append(button);
  });
  const hits = await axeOnPalette(page);
  const planted = hits.find(
    (hit) =>
      hit.rule === "button-name" &&
      hit.selectors.some((selector) =>
        selector.includes("palette-planted-unnamed"),
      ),
  );
  expect(planted, "button-name on the planted button").toBeTruthy();
  const where = {
    url: `${PAGE} (palette: planted)`,
    width: page.viewportSize()?.width ?? 0,
    theme,
  };
  const { unexplained } = splitAxeHits(
    planted ? [planted] : [],
    AXE_ALLOWLIST,
    where,
  );
  expect(unexplained.length, "the planted button stays unexplained").toBe(1);
});

test("the palette is a full-window sheet at 390 and a centred box from 640", async ({
  page,
  theme,
}) => {
  await openPage(page, theme);
  const dialog = await openPalette(page);
  await dialog.getByRole("combobox").fill("somchai");
  await expect(dialog.getByRole("option", { name: "somchai.k" })).toBeVisible(
    FIRST_ANSWER,
  );
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("the project sets a viewport");
  const box = await dialog.boundingBox();
  if (!box) throw new Error("the palette has a box");

  // No sideways scroll with the palette open, at any width.
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow, "the page scrolls sideways").toBeLessThanOrEqual(0);

  if (viewport.width < 640) {
    // The whole window: edge to edge and down to the bottom edge. Its top
    // sits under the mock banner's inset, which is 0 on a real API.
    expect(box.x).toBe(0);
    expect(Math.round(box.width)).toBe(viewport.width);
    expect(Math.round(box.y + box.height)).toBe(viewport.height);
    expect(box.y).toBeLessThan(96);
  } else {
    // A centred box, 640 wide and at most 560 tall, below the top edge.
    expect(Math.round(box.width)).toBe(640);
    expect(box.height).toBeLessThanOrEqual(560);
    expect(
      Math.abs(box.x + box.width / 2 - viewport.width / 2),
    ).toBeLessThanOrEqual(1);
    expect(box.y).toBeGreaterThan(40);
  }
});

test("keyboard only: Ctrl+K, type, Enter opens the member hub by id, and Escape gives focus back", async ({
  page,
  theme,
}) => {
  await openPage(page, theme);
  let dialog = await openPalette(page);
  await dialog.getByRole("combobox").fill("somchai");
  await expect(dialog.getByRole("option", { name: "somchai.k" })).toBeVisible(
    FIRST_ANSWER,
  );
  // Nothing a person typed reaches the address, and the row's own address
  // holds its id alone.
  expect(page.url()).not.toContain("somchai");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/withdraw/${SOMCHAI_ID}$`));
  expect(page.url().toLowerCase()).not.toContain("somchai.k");
  expect(page.url()).not.toContain("%40");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Escape closes it and focus is not left on the body.
  await page.goto(PAGE);
  await expect(page.locator("main h1").first()).toHaveText("Fee structure");
  dialog = await openPalette(page);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const onBody = await page.evaluate(
    () => document.activeElement === document.body,
  );
  expect(onBody, "focus fell to the body").toBe(false);
});
