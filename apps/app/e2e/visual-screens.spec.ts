import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page, type Route } from "@playwright/test";

/**
 * Screenshot checks for four logged-out customer web pages (#3358): home, one
 * brand's page, sign-in and FAQs.
 *
 * It runs in the visual-desktop and visual-mobile Playwright projects only: in
 * the advisory preview lane (.depot/workflows/e2e-preview.yml) against the
 * deployed preview bundle, and locally through apps/app/scripts/visual-screens.sh
 * against a web export. The local harness (scripts/e2e-run-tests.sh) never runs
 * it. The page is the real deployed code; everything that changes between runs
 * is held still so a difference in the picture means the page itself changed:
 *
 * - Data: this spec answers every request to the build's own API (read from
 *   the served env-manifest.json) with the fixed fixtures below, or with a 503
 *   for anything not listed. No request reaches the shared preview API, so no
 *   preview record is read or written. Images get one grey placeholder; every
 *   other third-party request (analytics, ads) is refused.
 * - Page policy: preview enforces the Content-Security-Policy in
 *   nginx.conf.template, and visual-screens.sh serves the same policy locally,
 *   so the baselines load exactly what preview loads (see FIXTURE_IMAGE_PATH).
 * - Fonts: the Google Fonts stylesheet is answered with the same faces taken
 *   from the @expo-google-fonts packages pinned in package-lock.json, and the
 *   system font stack is answered with Anuphan (see SYSTEM_STACK_NAMES).
 * - Motion: reduced motion is requested and CSS animations are stopped.
 * - Visitor state: Thai, Bangkok time, light theme, and a visitor who already
 *   declined analytics cookies, so the consent banner does not cover the page.
 *
 * Baselines live in visual-screens.spec.ts-snapshots/ and are Linux renders,
 * the platform the preview lane runs on (made on linux/arm64; the lane renders
 * on x86_64, see knowledge/testing/index.md). To refresh them after an intended
 * design change, follow knowledge/testing/index.md ("Customer web screenshot
 * checks"); never pass --update-snapshots or --ignore-snapshots in the preview
 * lane itself.
 */

const PLACEHOLDER_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGO4ee8xAAUuApurrJS7AAAAAElFTkSuQmCC",
  "base64",
);

/**
 * Paths the web image's nginx forwards to another service (nginx.conf.template):
 * the Firebase auth helper, PostHog, and the API's share pages. They share the
 * page's origin, so they are refused by path. scripts/ci-workflows.test.mjs
 * fails when nginx gains a forwarded path this list does not cover.
 */
const SAME_ORIGIN_PROXIES = ["/__/auth/", "/ingest/", "/q/", "/s/", "/i/", "/share/"];

const GOOGLE_FONTS_CSS_ORIGIN = "https://fonts.googleapis.com";
const PINNED_FONT_ORIGIN = "https://fonts.gstatic.com";
const PINNED_FONT_PREFIX = "/gogocash-visual-pinned/";

type PinnedFace = { family: string; weight: number; pkg: string; file: string };

const PINNED_FACES: readonly PinnedFace[] = [
  { family: "Anuphan", weight: 400, pkg: "anuphan", file: "400Regular/Anuphan_400Regular.ttf" },
  { family: "Anuphan", weight: 500, pkg: "anuphan", file: "500Medium/Anuphan_500Medium.ttf" },
  { family: "Anuphan", weight: 600, pkg: "anuphan", file: "600SemiBold/Anuphan_600SemiBold.ttf" },
  { family: "Anuphan", weight: 700, pkg: "anuphan", file: "700Bold/Anuphan_700Bold.ttf" },
  { family: "DM Sans", weight: 300, pkg: "dm-sans", file: "300Light/DMSans_300Light.ttf" },
  { family: "DM Sans", weight: 400, pkg: "dm-sans", file: "400Regular/DMSans_400Regular.ttf" },
  { family: "DM Sans", weight: 500, pkg: "dm-sans", file: "500Medium/DMSans_500Medium.ttf" },
  { family: "DM Sans", weight: 600, pkg: "dm-sans", file: "600SemiBold/DMSans_600SemiBold.ttf" },
  { family: "DM Sans", weight: 700, pkg: "dm-sans", file: "700Bold/DMSans_700Bold.ttf" },
  { family: "DM Sans", weight: 800, pkg: "dm-sans", file: "800ExtraBold/DMSans_800ExtraBold.ttf" },
  { family: "DM Sans", weight: 900, pkg: "dm-sans", file: "900Black/DMSans_900Black.ttf" },
];

function pinnedFontPath(face: PinnedFace): string {
  const pkgJson = require.resolve(`@expo-google-fonts/${face.pkg}/package.json`);
  return path.join(path.dirname(pkgJson), face.file);
}

/**
 * Thai text in the new design uses React Native's "System" font, which
 * react-native-web writes as this named stack before the generic sans-serif.
 * Left alone, each Linux host picks its own installed font for it, so the
 * picture would change with the runner image. Each name is answered with
 * Anuphan here instead; Chromium and WebKit both prefer a page font over an
 * installed one of the same name.
 */
const SYSTEM_STACK_NAMES = ["-apple-system", "BlinkMacSystemFont", "Segoe UI", "Roboto", "Helvetica", "Arial"];

const fontFace = (family: string, face: PinnedFace): string =>
  `@font-face{font-family:'${family}';font-style:normal;font-weight:${face.weight};` +
  `font-display:block;src:url(${PINNED_FONT_ORIGIN}${PINNED_FONT_PREFIX}${face.pkg}/${face.file}) format('truetype');}`;

const PINNED_FONT_CSS = [
  ...PINNED_FACES.map((face) => fontFace(face.family, face)),
  ...SYSTEM_STACK_NAMES.flatMap((name) =>
    PINNED_FACES.filter((face) => face.family === "Anuphan").map((face) => fontFace(name, face)),
  ),
].join("\n");

/** The brand whose page is checked. Fictional, so it can never match a live shop. */
const BRAND_ID = "visual-check-brand-1";

/**
 * Where the fixture brands' logos live: on the build's own API, which answerApi
 * answers with the grey placeholder. The page policy allows that API in img-src
 * (preview's API on preview, the local one in visual-screens.sh). The browser
 * refuses an image from a host img-src does not list before any request is
 * made, so page.route never sees it and the tile draws the brand's initials
 * instead; that is how a made-up logo host failed home and the brand page on
 * every preview run (#3358 review round 2, H1).
 */
const FIXTURE_IMAGE_PATH = "/visual-check/logo.png";

const FIXTURE_BRANDS = [
  { id: BRAND_ID, name: "Lumen Market", category: "Fashion", rate: 8 },
  { id: "visual-check-brand-2", name: "Harbor Travel", category: "Travel", rate: 5 },
  { id: "visual-check-brand-3", name: "Pixel Gadgets", category: "Electronics", rate: 3.5 },
  { id: "visual-check-brand-4", name: "Bloom Beauty", category: "Beauty", rate: 12 },
  { id: "visual-check-brand-5", name: "Kitchen Corner", category: "Home & Living", rate: 6 },
  { id: "visual-check-brand-6", name: "Stride Sports", category: "Sports", rate: 4 },
] as const;

type FixtureBrand = (typeof FIXTURE_BRANDS)[number];

const offerRecord = (brand: FixtureBrand, index: number, logo: string) => ({
  _id: brand.id,
  offer_id: 990001 + index,
  offer_name: brand.name,
  offer_name_display: brand.name,
  categories: brand.category,
  commission_store: brand.rate,
  logo,
  countries: "TH",
  is_global: true,
  status: "approved",
  disabled: false,
});

const topBrand = (brand: FixtureBrand, index: number, logo: string) => ({
  _id: brand.id,
  offer_id: 990001 + index,
  brand: brand.name,
  logo,
  cashback: `${brand.rate}%`,
  countries: "TH",
  is_global: true,
});

type ApiFixtures = ReadonlyArray<readonly [RegExp, unknown]>;

/** GET paths on the build's API, answered with fixed data. Everything else gets a 503. */
function apiFixtures(apiOrigin: string): ApiFixtures {
  const logo = `${apiOrigin}${FIXTURE_IMAGE_PATH}`;
  return [
    // No home banner: a placeholder banner would fill the whole first screen.
    [/^\/offer\/banner-home$/, null],
    [/^\/offer\/top-brands$/, { data: FIXTURE_BRANDS.map((brand, index) => topBrand(brand, index, logo)) }],
    [/^\/offer\/landing-rails$/, { data: [] }],
    [
      /^\/offer$/,
      {
        page: 1,
        limit: 20,
        total: FIXTURE_BRANDS.length,
        totalPages: 1,
        data: FIXTURE_BRANDS.map((brand, index) => offerRecord(brand, index, logo)),
      },
    ],
    [
      new RegExp(`^/offer/${BRAND_ID}$`),
      {
        ...offerRecord(FIXTURE_BRANDS[0], 0, logo),
        merchant_id: 880001,
        currency: "THB",
        max_cap: null,
        all_product_types: true,
        custom_terms: "Cashback is tracked on completed orders paid in full.",
        tracking_period: { tracking_days: 7, confirm_days: 60, flow_type: "three_step" },
      },
    ],
    // Narrow sign-in to the phone form, so the picture does not depend on which
    // provider keys the build carries.
    [
      /^\/auth\/provider-availability$/,
      { web: { apple: false, google: false, facebook: false, line: false, telegram: false } },
    ],
  ];
}

async function resolveApiOrigin(baseURL: string): Promise<string> {
  const fromEnv = process.env.VISUAL_CHECK_API_URL;
  if (fromEnv) return new URL(fromEnv).origin;
  const response = await fetch(new URL("/env-manifest.json", baseURL));
  if (!response.ok) {
    throw new Error(
      `${baseURL}/env-manifest.json answered ${response.status}; set VISUAL_CHECK_API_URL to the build's API URL.`,
    );
  }
  const manifest = (await response.json()) as { apiUrl?: unknown };
  if (typeof manifest.apiUrl !== "string" || manifest.apiUrl.length === 0) {
    throw new Error(`${baseURL}/env-manifest.json names no apiUrl; set VISUAL_CHECK_API_URL.`);
  }
  return new URL(manifest.apiUrl).origin;
}

async function answerApi(route: Route, pageOrigin: string, fixtures: ApiFixtures): Promise<void> {
  const request = route.request();
  const cors = {
    "access-control-allow-origin": pageOrigin,
    "access-control-allow-credentials": "true",
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "GET,OPTIONS",
  };
  if (request.resourceType() === "image") {
    await route.fulfill({ status: 200, contentType: "image/png", body: PLACEHOLDER_PNG });
    return;
  }
  if (request.method() === "OPTIONS") {
    await route.fulfill({ status: 204, headers: cors });
    return;
  }
  const { pathname } = new URL(request.url());
  const fixture =
    request.method() === "GET"
      ? fixtures.find(([pattern]) => pattern.test(pathname))
      : undefined;
  if (fixture) {
    await route.fulfill({ status: 200, headers: cors, json: fixture[1] });
    return;
  }
  await route.fulfill({
    status: 503,
    headers: cors,
    json: { message: "Not served by the screenshot check" },
  });
}

async function holdPageStill(page: Page, baseURL: string): Promise<void> {
  const pageOrigin = new URL(baseURL).origin;
  const apiOrigin = await resolveApiOrigin(baseURL);
  const fixtures = apiFixtures(apiOrigin);

  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === apiOrigin) {
      await answerApi(route, pageOrigin, fixtures);
      return;
    }
    if (url.origin === pageOrigin && !SAME_ORIGIN_PROXIES.some((prefix) => url.pathname.startsWith(prefix))) {
      await route.continue();
      return;
    }
    if (url.origin === GOOGLE_FONTS_CSS_ORIGIN) {
      await route.fulfill({ status: 200, contentType: "text/css", body: PINNED_FONT_CSS });
      return;
    }
    if (url.origin === PINNED_FONT_ORIGIN && url.pathname.startsWith(PINNED_FONT_PREFIX)) {
      const face = PINNED_FACES.find(
        (candidate) => url.pathname === `${PINNED_FONT_PREFIX}${candidate.pkg}/${candidate.file}`,
      );
      if (face) {
        await route.fulfill({
          status: 200,
          contentType: "font/ttf",
          headers: { "access-control-allow-origin": "*" },
          body: fs.readFileSync(pinnedFontPath(face)),
        });
        return;
      }
    }
    if (request.resourceType() === "image") {
      await route.fulfill({ status: 200, contentType: "image/png", body: PLACEHOLDER_PNG });
      return;
    }
    await route.abort("blockedbyclient");
  });

  // A returning visitor who declined analytics cookies (the shape
  // src/pdpa/cookieConsentStorage.ts reads), so the banner stays closed.
  await page.addInitScript(() => {
    window.localStorage.setItem("pdpa_consent_banner_dismissed_v1", "1");
    window.localStorage.setItem(
      "pdpa_granular_consent_v1",
      JSON.stringify({
        essential: true,
        product_analytics: false,
        session_replay: false,
        marketing_analytics: false,
        storage_version: 2,
        policy_version: 1,
        decided_at: "2026-11-01T00:00:00.000Z",
      }),
    );
  });
}

/**
 * How long openStill lets the fonts and the images in view finish loading. The
 * spec answers every image request itself, so a healthy page settles in
 * milliseconds. One that has not settled by then is stuck, and the test fails
 * listing the images still loading. scripts/ci-workflows.test.mjs keeps this and
 * the other waits inside the test timeout, so a stuck page is reported as itself
 * and not as a timeout.
 */
const ASSET_WAIT_MS = 15_000;

async function openStill(page: Page, baseURL: string, routePath: string, ready: RegExp): Promise<void> {
  await holdPageStill(page, baseURL);
  const response = await page.goto(routePath, { waitUntil: "domcontentloaded" });
  expect(response?.ok()).toBeTruthy();
  await page.getByText(ready).locator("visible=true").first().waitFor({ state: "visible", timeout: 45_000 });
  // Fonts and images arrive after the text. The capture is the viewport only, so
  // every image whose box meets the viewport settles (decoded, or failed) before
  // it, and a logo that lands late cannot be the difference. A broken image ends
  // its wait and shows in the picture. An image below the fold is left out: a
  // loading="lazy" one beyond the browser's lazy-load distance is never fetched
  // (expo-image makes web images lazy unless told otherwise), so waiting for it
  // would only run into the test timeout. The limit covers the font wait too:
  // WebKit holds document.fonts.ready until the page has finished loading, so one
  // request that never ends (an eager image anywhere) would hold it for good.
  // When ASSET_WAIT_MS passes the test fails and lists the images still loading.
  await page.evaluate(async (limitMs) => {
    const inView = (image: HTMLImageElement) => {
      const box = image.getBoundingClientRect();
      return box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight;
    };
    const whenSettled = (image: HTMLImageElement) =>
      image.complete
        ? image.decode()
        : new Promise<void>((settle) => {
            image.addEventListener("load", () => settle(), { once: true });
            image.addEventListener("error", () => settle(), { once: true });
          });
    const settled = (async () => {
      await document.fonts.ready;
      await Promise.allSettled(Array.from(document.images).filter(inView).map(whenSettled));
    })();
    const limit = new Promise<never>((_, reject) => {
      const timer = setTimeout(() => {
        const loading = Array.from(document.images)
          .filter((image) => !image.complete)
          .map((image) => `${(image.currentSrc || image.src).slice(0, 200)} (${inView(image) ? "in view" : "out of view"})`);
        reject(
          new Error(
            `fonts and images not settled after ${limitMs} ms (document ${document.readyState}, fonts ${document.fonts.status}); images still loading: ${loading.join(", ") || "none"}`,
          ),
        );
      }, limitMs);
      settled.then(() => clearTimeout(timer));
    });
    await Promise.race([settled, limit]);
  }, ASSET_WAIT_MS);
}

/**
 * Every toHaveScreenshot call passes exactly these options, and
 * scripts/ci-workflows.test.mjs pins them. Playwright's default per-pixel
 * threshold (0.2) lets one brand green pass for another (#00CC99 for #00AA80).
 * At 0.03 a pixel fails when its grey moves by 8 of 255 or more; at 0.05 a
 * muted-text step from #7F7F7F to #8C8C8C (13 of 255) passed every picture. A
 * smaller shift, or one on fewer pixels than the budget, still passes. The
 * pixel budget (0.1% of the screen) only absorbs anti-aliasing at glyph edges.
 */
const SCREENSHOT = {
  animations: "disabled",
  caret: "hide",
  scale: "css",
  threshold: 0.03,
  maxDiffPixelRatio: 0.001,
  timeout: 20_000,
} as const;

test.describe("customer web screenshots", () => {
  // WebKit on a busy runner can spend most of the default 30 s loading the page
  // before the screenshot waits for two identical frames.
  test.describe.configure({ timeout: 90_000 });
  test.use({
    colorScheme: "light",
    locale: "th-TH",
    reducedMotion: "reduce",
    serviceWorkers: "block",
    timezoneId: "Asia/Bangkok",
  });

  test("VIS-01 home", async ({ page, baseURL }) => {
    await openStill(page, baseURL!, "/", /Lumen Market/);
    await expect(page).toHaveScreenshot("home.png", SCREENSHOT);
  });

  test("VIS-02 brand page", async ({ page, baseURL }) => {
    await openStill(page, baseURL!, `/shop/${BRAND_ID}`, /Lumen Market/);
    await expect(page).toHaveScreenshot("brand.png", SCREENSHOT);
  });

  test("VIS-03 sign-in", async ({ page, baseURL }) => {
    // The Thai dialling code is on the phone form at every width.
    await openStill(page, baseURL!, "/login", /\+66/);
    await expect(page).toHaveScreenshot("sign-in.png", SCREENSHOT);
  });

  test("VIS-04 FAQs", async ({ page, baseURL }) => {
    await openStill(page, baseURL!, "/faqs", /GoGoCash คืออะไร/);
    await expect(page).toHaveScreenshot("faqs.png", SCREENSHOT);
  });
});
