import { expect, test as base, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

export const MOBILE_SESSION_KEY = "gogocash.mobile.session.v1";

/** The key the language picker writes (apps/app/src/i18n/localeStorage.ts). */
export const LOCALE_STORAGE_KEY = "gogocash.locale";

/**
 * How long a spec waits for page content. It has to stay under Playwright's
 * 30 s default test timeout: a longer wait never reports, because the test dies
 * first as an anonymous "Test timeout of 30000ms exceeded" and the log never
 * names the text that was missing (#5990).
 */
export const PAGE_READY_TIMEOUT_MS = 20_000;

export type CustomerSeed = { userId: string; customerToken: string };

function resolveSeedPath(): string {
  if (process.env.E2E_SEED_OUT) {
    return path.resolve(process.env.E2E_SEED_OUT);
  }
  const candidates = [
    path.resolve(process.cwd(), ".e2e/seed.json"),
    path.resolve(process.cwd(), "../../.e2e/seed.json"),
    path.resolve(__dirname, "../../../.e2e/seed.json"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

export function loadCustomerSeed(): CustomerSeed | null {
  const seedPath = resolveSeedPath();
  try {
    const raw = fs.readFileSync(seedPath, "utf8");
    const data = JSON.parse(raw) as CustomerSeed;
    if (!data.userId || !data.customerToken) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

export async function seedJwtSession(page: Page, seed: CustomerSeed): Promise<void> {
  await page.addInitScript(
    ({ key, session }) => {
      window.localStorage.setItem(
        key,
        JSON.stringify({
          _id: session.userId,
          access_token: session.customerToken,
          email: "e2e.customer@gogocash.co",
          username: "E2E Customer",
          provider: "e2e_seed",
        }),
      );
    },
    { key: MOBILE_SESSION_KEY, session: seed },
  );
}

/**
 * Pin the page to English before any of its scripts run.
 *
 * A logged-out visitor's language comes from `<html lang="th">`
 * (public/index.html), which `resolveGuestLocale` ranks above the browser's
 * language (GGC-370). Without this every guest page renders in Thai and the
 * English copy these specs look for never appears. A stored picker choice
 * outranks the document language, so write the one the picker writes. Setting
 * the browser `locale` does not help.
 */
export async function seedEnglishLocale(page: Page): Promise<void> {
  await page.addInitScript((key) => {
    // The app's own top-level document only: embedded third-party frames and
    // about:blank have no storage for this origin.
    if (window.top !== window || !window.location.protocol.startsWith("http")) {
      return;
    }
    window.localStorage.setItem(key, "en");
  }, LOCALE_STORAGE_KEY);
}

/** Playwright's `test`, with every page already pinned to English. */
export const test = base.extend({
  page: async ({ page }, use) => {
    await seedEnglishLocale(page);
    await use(page);
  },
});

export async function expectPublicRoute(
  page: Page,
  routePath: string,
  text: RegExp,
): Promise<void> {
  const response = await page.goto(routePath, { waitUntil: "domcontentloaded" });
  expect(response?.ok()).toBeTruthy();
  await expect(
    page.getByText(text).locator("visible=true").first(),
    `${routePath} should show ${text} (specs pin English with seedEnglishLocale)`,
  ).toBeVisible({ timeout: PAGE_READY_TIMEOUT_MS });
}
