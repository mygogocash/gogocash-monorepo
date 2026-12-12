/**
 * Support for the desktop-line specs (desktop-line-*.spec.ts): the window-width
 * checks of slice 1.0 in knowledge/surfaces/foldable-dual-pane.md.
 *
 * These specs need no backend. They load the web app on account fixtures with a
 * seeded design-QA session and resize the window themselves. Two settings of
 * the web server matter, and the preflight below fails fast, naming both, when
 * either is wrong:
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
 * (E2E_API_URL points at a closed port, so nothing reaches a real API.)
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

function isLoopback(url: URL): boolean {
  return (
    url.hostname === "localhost" ||
    url.hostname === "127.0.0.1" ||
    url.hostname === "[::1]"
  );
}

/** Set once the first test of this worker found the right server settings. */
let serverSettingsVerified = false;

export const test = base.extend<{
  appLocale: AppLocale;
  shippedDesignOnFixtures: void;
}>({
  appLocale: ["en", { option: true }],
  page: async ({ appLocale, page }, use) => {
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
    // Loopback only: no font, image or analytics request leaves the machine.
    await page.route(
      (url) => !isLoopback(url),
      (route) => route.abort("blockedbyclient"),
    );
    await use(page);
  },
  shippedDesignOnFixtures: [
    async ({ page }, use) => {
      if (!serverSettingsVerified) {
        await openAt(page, "/faqs", SIZES.w1023);
        await expect(
          page.getByTestId("faqs-guide"),
          "desktop-line specs need the web server on the shipped design and " +
            "account fixtures: start it with EXPO_PUBLIC_DESIGN_MIX= (empty) " +
            "and MOBILE_PLAYWRIGHT_ACCOUNT_DATA_SOURCE=fixtures " +
            "(see e2e/desktop-line-support.ts)",
        ).toBeVisible({ timeout: COLD_START_TIMEOUT_MS - 20_000 });
        serverSettingsVerified = true;
      }
      await use();
    },
    // Its own timeout: the first load of a cold dev server bundles the app.
    { auto: true, timeout: COLD_START_TIMEOUT_MS },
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
