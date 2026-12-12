/**
 * Support for the desktop-line specs (desktop-line-*.spec.ts): the window-width
 * checks of slice 1.0 in knowledge/surfaces/foldable-dual-pane.md.
 *
 * These specs need no backend. They load the web app on account fixtures with a
 * seeded design-QA session and resize the window themselves. Two settings of
 * the web server matter, and the preflight below checks each on its own and
 * fails with a message naming the one that is wrong (the design check can
 * take the whole cold-start budget, because the first load of a dev server is
 * slow):
 *
 *   - EXPO_PUBLIC_DESIGN_MIX empty: the shipped design, every piece on. The
 *     layout swaps these specs watch (a phone guide below 1024, a desktop page
 *     from 1024) exist only with the pieces on. The default of this config is
 *     "none", the old design.
 *   - EXPO_PUBLIC_ACCOUNT_DATA_SOURCE=fixtures: the account pages need data.
 *
 * One command starts the server with both and runs the specs:
 *
 *   MOBILE_PLAYWRIGHT_ACCOUNT_DATA_SOURCE=fixtures EXPO_PUBLIC_DESIGN_MIX= \
 *   E2E_API_URL=http://127.0.0.1:1 npm run test:e2e -w @gogocash/mobile -- \
 *   --project=desktop-line
 *
 * (E2E_API_URL points at a closed port, and the page may reach only the web
 * server's own origin, so nothing reaches a real API.)
 *
 * MOBILE_PLAYWRIGHT_ACCOUNT_DATA_SOURCE=fixtures is also what registers the
 * desktop-line project (see playwright.config.ts): without it no run picks these
 * specs up, so the other documented runs are unchanged. Against a server you
 * started yourself (MOBILE_PLAYWRIGHT_NO_SERVER=1) the setting only registers the
 * project, and the preflight still checks what that server is on.
 *
 * The web server is the Expo dev server, which the config starts: the dual-pane
 * check in desktop-line-bands.spec.ts uses the dev-only /dev/dual-pane-preview
 * route, which a production export redirects home.
 */
import {
  expect,
  test as base,
  type Locator,
  type Page,
} from "@playwright/test";

import { LOCALE_STORAGE_KEY, MOBILE_SESSION_KEY } from "./helpers";

export type AppLocale = "en" | "th" | "vi";
export type WindowSize = { height: number; width: number };

/**
 * The widths of slice 1.0, as named in the plan. 802x802 is an inner foldable
 * screen, 840 the dual-pane minimum, 1023 and 1024 the two sides of the desktop
 * line, 1024x768 a desktop-line window with little height.
 */
export const SIZES = {
  w600: { height: 900, width: 600 },
  w767: { height: 900, width: 767 },
  w802: { height: 802, width: 802 },
  w840: { height: 900, width: 840 },
  w1023: { height: 900, width: 1023 },
  w1024: { height: 900, width: 1024 },
  w1024x768: { height: 768, width: 1024 },
} as const satisfies Record<string, WindowSize>;

const FIXTURE_SESSION = {
  _id: "mock-user-001",
  access_token: "design-qa-session",
  email: "e2e.customer@example.com",
  provider: "design_qa",
  username: "Mock User",
};

/** The first load of a cold dev server bundles the app, so it gets long. */
const COLD_START_TIMEOUT_MS = 240_000;

/**
 * The first test of a worker checks the web server's settings and the result is
 * kept, a failure too: with the wrong server every later test of the worker
 * fails at once with the same message, instead of each waiting out its own
 * cold-start timeout.
 */
let serverCheck: Promise<void> | undefined;

async function checkServerSettings(page: Page): Promise<void> {
  // The design mix: the FAQs page shows its phone guide below 1024 only on the
  // shipped design. It says nothing about where the data comes from.
  await openAt(page, "/faqs", SIZES.w1023);
  await expect(
    page.getByTestId("faqs-guide"),
    "desktop-line specs need the web server on the shipped design: " +
      "start it with EXPO_PUBLIC_DESIGN_MIX= (empty) " +
      "(see e2e/desktop-line-support.ts)",
  ).toBeVisible({ timeout: COLD_START_TIMEOUT_MS - 20_000 });
  // The data source: the withdraw methods list shows the fixtures' saved bank
  // accounts, and nothing on a backend that is not there to answer.
  await openAt(page, "/method", SIZES.w1023);
  await expect(
    page.getByTestId("method-list-bank"),
    "desktop-line specs need the web server on account fixtures: " +
      "start it with MOBILE_PLAYWRIGHT_ACCOUNT_DATA_SOURCE=fixtures " +
      "(see e2e/desktop-line-support.ts)",
  ).toBeVisible({ timeout: 30_000 });
}

// Playwright names the second argument of a fixture `use`. It is called
// `provide` here, because a lint rule for React hooks reads `use(...)` as one.
export const test = base.extend<{
  appLocale: AppLocale;
  shippedDesignOnFixtures: void;
}>({
  appLocale: ["en", { option: true }],
  page: async ({ appLocale, baseURL, page }, provide) => {
    await page.addInitScript(
      ({ locale, localeKey, session, sessionKey }) => {
        // The app's own top-level document only (not embedded frames).
        if (window.top !== window || !window.location.protocol.startsWith("http")) {
          return;
        }
        window.localStorage.setItem(localeKey, locale);
        window.localStorage.setItem(sessionKey, JSON.stringify(session));
      },
      {
        locale: appLocale,
        localeKey: LOCALE_STORAGE_KEY,
        session: FIXTURE_SESSION,
        sessionKey: MOBILE_SESSION_KEY,
      },
    );
    // The web server's own origin only: no font, image or analytics request
    // leaves the machine, and none reaches a backend that happens to run here.
    const appOrigin = new URL(baseURL ?? "http://localhost:8081").origin;
    await page.route(
      (url) => url.origin !== appOrigin,
      (route) => route.abort("blockedbyclient"),
    );
    await provide(page);
  },
  shippedDesignOnFixtures: [
    async ({ page }, provide) => {
      serverCheck ??= checkServerSettings(page);
      await serverCheck;
      await provide();
    },
    // Its own timeout, longer than the two checks together: the first load of a
    // cold dev server bundles the app, and a fixture that is cut off mid-check
    // would leave a misleading failure for the rest of the worker.
    { auto: true, timeout: COLD_START_TIMEOUT_MS + 60_000 },
  ],
});

/** Open a route at a size. The size is set before the first paint. */
export async function openAt(
  page: Page,
  route: string,
  size: WindowSize,
): Promise<void> {
  await page.setViewportSize(size);
  await page.goto(route, { waitUntil: "domcontentloaded" });
}

/**
 * Change the window size, then let React commit what the resize triggered. The
 * caller asserts the marker of the layout it expects next, which waits for the
 * rest.
 */
export async function resizeTo(page: Page, size: WindowSize): Promise<void> {
  await page.setViewportSize(size);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

/** Tag a rendered node, so a later check can tell it from a rebuilt copy. */
export async function tagNode(node: Locator, tag: string): Promise<void> {
  await node.evaluate((element, value) => {
    (element as unknown as { __lineTag?: string }).__lineTag = value;
  }, tag);
}

/** `true` when the node the locator finds now still carries the tag. */
export async function nodeKeepsTag(
  node: Locator,
  tag: string,
): Promise<boolean> {
  return node.evaluate(
    (element, value) =>
      (element as unknown as { __lineTag?: string }).__lineTag === value,
    tag,
  );
}

/** Pixels the page is wider than the window (0 means no sideways scroll). */
export async function sidewaysOverflow(page: Page): Promise<number> {
  return page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
}
