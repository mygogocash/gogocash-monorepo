import fs from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page, type Route } from "@playwright/test";

const sessionKey = "gogocash.mobile.session.v1";
/*
 * The v2 bar is Home / GoGoLink / Quest / Message (owner 2026-09-28; Promos
 * moved into the Message module, which v2 /coupons opens on Promos). This web
 * server builds without EXPO_PUBLIC_ENABLE_CHAT_HUB, as production does, so the
 * Message tab carries its no-Messages name, Activity, and opens a bare /wallet.
 */
const MESSAGE_TAB = "Activity";
const V2_BAR_TABS = ["Home", "GoGoLink", "Quest", MESSAGE_TAB] as const;
const intentKey = "gogocash.pendingShopNow";
const merchantId = "first-shop-browser-offer";
const merchantPath = `/shop/${merchantId}`;
const trackedUrl = "https://tracked.example.test/first-shop?click_id=synthetic";
const untrackedUrl = "https://merchant.example.test/unattributed";
const evidenceDir = path.resolve(
  __dirname,
  "../../../.superpowers/sdd/2026-09-26-gogocash-2.0-frontend",
);
const offer = {
  _id: merchantId,
  offer_id: 91001,
  merchant_id: 92001,
  offer_name: "Journey Shop",
  offer_name_display: "Journey Shop",
  categories: "Shopping",
  commission_store: 5,
  commissions: [{ Commission: "5%" }],
  source: "involve",
  status: "active",
  countries: "TH",
  currency: "THB",
  tracking_link: untrackedUrl,
  custom_terms: "Complete your purchase after activating cashback.",
};
const session = {
  _id: "first-shop-browser-user",
  access_token: "first-shop-browser-synthetic-session",
  email: "first-shop@example.test",
  provider: "e2e",
  username: "Journey Member",
};
const corsHeaders = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers":
    "authorization,content-type,x-pdpa-consent-id,x-posthog-distinct-id,x-posthog-session-id",
  "access-control-allow-methods": "GET,POST,PUT,PATCH,OPTIONS",
};

type Probe = {
  dealsResponse?: Promise<void>;
  accountResponse?: Promise<void>;
  catalogGets: number;
  dealsGets: number;
  mintBodies: unknown[];
  mintAuthorized: boolean[];
  pendingIntentAtMint: (string | null)[];
  externalNavigations: string[];
  mintStatus: number;
};

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ headers: corsHeaders, json: body, status });
}

async function installHarness(page: Page, baseURL: string | undefined) {
  if (!baseURL)
    throw new Error("First-shop proof requires an explicit baseURL.");
  const origin = new URL(baseURL).origin;
  if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(origin).hostname)) {
    throw new Error("First-shop proof refuses a non-loopback app origin.");
  }
  const probe: Probe = {
    catalogGets: 0,
    dealsGets: 0,
    mintBodies: [],
    mintAuthorized: [],
    pendingIntentAtMint: [],
    externalNavigations: [],
    mintStatus: 200,
  };
  await page.addInitScript(() => {
    localStorage.setItem("gogocash.locale", "en");
    localStorage.setItem("gogocash.region", "TH");
    localStorage.setItem("gogocash.regionBannerDismissed", "1");
    localStorage.setItem("pdpa_consent_banner_dismissed_v1", "1");
    localStorage.setItem(
      "pdpa_granular_consent_v1",
      JSON.stringify({
        storage_version: 2,
        policy_version: 1,
        essential: true,
        product_analytics: false,
        session_replay: false,
        marketing_analytics: false,
      }),
    );
  });

  // Only the loopback document/assets may reach a server. Every API call is
  // intercepted at its HTTP boundary, including warmups. Unknown external
  // traffic fails closed; no real login, affiliate mint, or money call is made.
  await page.context().route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const endpoint = url.pathname;
    if (request.method() === "OPTIONS") {
      await route.fulfill({ headers: corsHeaders, status: 204 });
      return;
    }
    if (
      endpoint === "/affiliate/tracking-link" &&
      request.method() === "POST"
    ) {
      probe.mintBodies.push(request.postDataJSON());
      probe.pendingIntentAtMint.push(
        await page.evaluate((key) => sessionStorage.getItem(key), intentKey),
      );
      probe.mintAuthorized.push(
        request.headers().authorization === `Bearer ${session.access_token}`,
      );
      await json(
        route,
        probe.mintStatus === 200
          ? { deeplink: trackedUrl }
          : {
              message: "Synthetic affiliate unavailable",
              code: "UPSTREAM_UNAVAILABLE",
            },
        probe.mintStatus,
      );
      return;
    }
    if (endpoint === "/offer") {
      probe.catalogGets += 1;
      await json(route, {
        data: [offer],
        page: 1,
        limit: 40,
        total: 1,
        totalPages: 1,
      });
      return;
    }
    if (
      ["/withdraw/check", "/withdraw/list-check", "/user/profile"].includes(
        endpoint,
      ) &&
      probe.accountResponse
    ) {
      await probe.accountResponse;
      await json(
        route,
        endpoint === "/withdraw/check"
          ? { netAmountTHB: 125.5, totalPayoutTHB: 125.5 }
          : endpoint === "/withdraw/list-check"
            ? {
                allConversions: [],
                withdrawList: [],
                totalsByStatusAndCurrency: [
                  { status: "pending", totalTHB: 24 },
                ],
              }
            : {
                _id: session._id,
                username: session.username,
                email: session.email,
              },
      );
      return;
    }
    if (endpoint === `/offer/${merchantId}`) {
      await json(route, offer);
      return;
    }
    if (endpoint === "/offer/top-brands") {
      await json(route, {
        data: [{ ...offer, brand: offer.offer_name, cashback: "5%" }],
      });
      return;
    }
    if (endpoint === "/offer/get-category/list") {
      await json(route, [{ _id: "shopping", name: "Shopping" }]);
      return;
    }
    if (
      endpoint.startsWith("/offer/get-coupon-id/") ||
      endpoint === "/offer/public-coupons"
    ) {
      if (endpoint === "/offer/public-coupons") {
        probe.dealsGets += 1;
        await probe.dealsResponse;
      }
      await json(route, []);
      return;
    }
    if (
      endpoint === "/offer/landing-rails" ||
      endpoint.startsWith("/explore/")
    ) {
      await json(route, {
        data: [],
        page: 1,
        limit: 40,
        total: 0,
        totalPages: 0,
      });
      return;
    }
    if (endpoint.startsWith("/offer/banner-")) {
      await json(route, null);
      return;
    }
    if (endpoint === "/legal-documents/terms/acceptance-status") {
      await json(route, {
        accepted: null,
        current: null,
        grandfathered: false,
        required: false,
      });
      return;
    }
    if (url.origin === origin) {
      await route.continue();
      return;
    }
    if (request.isNavigationRequest()) {
      probe.externalNavigations.push(request.url());
      await route.abort("blockedbyclient");
      return;
    }
    if (["fetch", "xhr"].includes(request.resourceType())) {
      await json(route, {});
      return;
    }
    await route.abort("blockedbyclient");
  });
  return probe;
}

async function saveScreenshot(page: Page, filename: string) {
  await fs.mkdir(evidenceDir, { recursive: true });
  await page.screenshot({
    path: path.join(evidenceDir, filename),
    fullPage: true,
  });
}

async function openHome(page: Page) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("customer-service-launcher")).toBeVisible({
    timeout: 45_000,
  });
  await expect(
    page.getByRole("button", { name: "Shop", exact: true }),
  ).toBeVisible();
}

async function guestFirstShop(page: Page, probe: Probe) {
  await openHome(page);
  await page.getByRole("button", { name: "Shop", exact: true }).click();
  await expect(page).toHaveURL(/\/shops$/);
  await page.getByRole("link", { name: /^Journey Shop .* cashback$/ }).click();
  await expect(page).toHaveURL(new RegExp(`${merchantPath}$`));
  const shopNow = page.getByRole("button", {
    name: "Shop now at Journey Shop",
    exact: true,
  });
  await expect(shopNow).toBeEnabled({ timeout: 45_000 });
  await shopNow.click();
  await expect(page).toHaveURL(/\/login\?/);
  await expect(
    page.getByText("Get started earning cashback", { exact: true }),
  ).toBeVisible({ timeout: 20_000 });
  expect(new URL(page.url()).searchParams.get("callbackUrl")).toBe(
    merchantPath,
  );
  expect(
    await page.evaluate((key) => sessionStorage.getItem(key), intentKey),
  ).toBe(merchantId);
  expect(probe.mintBodies).toEqual([]);
  expect(probe.externalNavigations).toEqual([]);
}

async function restoreSyntheticSession(page: Page) {
  // Identity-provider boundary only: this is not a real OAuth/login receipt.
  // A document reload models returning from login and leaves the real pending
  // intent, resource loaders, session hydration, mint and navigation in charge.
  await page.addInitScript(
    ({ key, value, returnPath }) => {
      if (location.pathname === returnPath) {
        localStorage.setItem(key, JSON.stringify(value));
      }
    },
    { key: sessionKey, value: session, returnPath: merchantPath },
  );
  await page.goto(merchantPath, { waitUntil: "domcontentloaded" });
}

test.describe("Home first-shop browser journey (synthetic API and session)", () => {
  test.skip(
    process.env.EXPO_PUBLIC_CUSTOMER_SHELL_PREVIEW !== "v2",
    "Opt in with EXPO_PUBLIC_CUSTOMER_SHELL_PREVIEW=v2 and target a v2 preview server.",
  );
  test.describe.configure({ timeout: 90_000 });
  test.use({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });

  // Day mode is the default: with nothing stored the launch is light even on a
  // dark OS. A dark launch needs the member's explicit choice, which web reads
  // synchronously (dark, or system on a dark OS).
  const launchCases = [
    {
      theme: "light",
      stored: null,
      osScheme: "dark",
      ground: "rgb(255, 255, 255)",
    },
    {
      theme: "dark",
      stored: "dark",
      osScheme: "light",
      ground: "rgb(15, 17, 16)",
    },
    {
      theme: "system-dark",
      stored: "system",
      osScheme: "dark",
      ground: "rgb(15, 17, 16)",
    },
  ] as const;
  for (const { theme, stored, osScheme, ground } of launchCases) {
    test(`branded ${theme} launch waits for fonts without showing page skeletons`, async ({
      page,
      baseURL,
      browserName,
    }) => {
      await installHarness(page, baseURL);
      await page.emulateMedia({ colorScheme: osScheme });
      if (stored) {
        await page.addInitScript(
          (value) => localStorage.setItem("gogocash.theme.preference", value),
          stored,
        );
      }
      let releaseFonts!: () => void;
      const fontsPending = new Promise<void>((resolve) => {
        releaseFonts = resolve;
      });
      let requestedFonts = 0;
      const origin = new URL(baseURL!).origin;
      await page.route(
        (url) =>
          url.origin === origin && /\.(ttf|woff2?)(\?|&|$)/.test(url.href),
        async (route) => {
          requestedFonts++;
          await fontsPending;
          await route.continue();
        },
      );
      try {
        await page.goto("/", { waitUntil: "domcontentloaded" });
        const launch = page.getByRole("progressbar", {
          name: "GoGoCash",
          exact: true,
        });
        await expect(launch).toBeVisible({ timeout: 45_000 });
        await expect.poll(() => requestedFonts).toBeGreaterThan(0);
        await expect(page.getByText("By GoGo", { exact: true })).toBeVisible();
        await expect(page.getByTestId("customer-service-launcher")).toHaveCount(
          0,
        );
        await expect(page.getByTestId("customer-bottom-nav-bar")).toHaveCount(
          0,
        );
        await expect(launch).toHaveCSS("background-color", ground);
        const footer = await page
          .getByText("By GoGo", { exact: true })
          .boundingBox();
        expect(footer!.y).toBeGreaterThan(page.viewportSize()!.height * 0.8);
        expect(footer!.y + footer!.height).toBeLessThan(
          page.viewportSize()!.height - 30,
        );
          // Playwright normally waits for document.fonts.ready before capturing;
          // these requests are deliberately held. Capture only in the explicit
          // visual QA run that disables that screenshot-only wait.
          if (process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY === "1") {
            await saveScreenshot(page, `launch-${theme}-${browserName}.png`);
          }
        releaseFonts();
        await expect(page.getByTestId("customer-service-launcher")).toBeVisible(
          { timeout: 30_000 },
        );
        await expect(launch).toHaveCount(0);
      } finally {
        releaseFonts();
      }
    });
  }

  test("persists guest intent, then mints and opens exactly one tracked destination", async ({
    page,
    baseURL,
    browserName,
  }) => {
    const probe = await installHarness(page, baseURL);
    await guestFirstShop(page, probe);
    await saveScreenshot(page, `first-shop-login-390-${browserName}.png`);
    await restoreSyntheticSession(page);
    await expect
      .poll(() => probe.externalNavigations, { timeout: 30_000 })
      .toEqual([trackedUrl]);
    expect(probe.mintBodies).toEqual([
      {
        deeplink: "",
        merchant_id: offer.merchant_id,
        offer_id: offer.offer_id,
        source: "involve",
      },
    ]);
    expect(probe.mintAuthorized).toEqual([true]);
    // Chromium replaces the page with its network-error document after our
    // deliberate external-navigation abort, so inspect consumption at mint.
    expect(probe.pendingIntentAtMint).toEqual([null]);
    expect(probe.externalNavigations).not.toContain(untrackedUrl);
  });

  test("mint failure keeps the shopper on GoGoCash without opening an untracked URL", async ({
    page,
    baseURL,
    browserName,
  }) => {
    const probe = await installHarness(page, baseURL);
    // 503 is the existing frozen-provider fence and intentionally returns Home.
    // A transient 502 exercises the retry/stay wall on the merchant screen.
    probe.mintStatus = 502;
    await guestFirstShop(page, probe);
    await restoreSyntheticSession(page);
    await expect(
      page.getByText("Cashback tracking unavailable", { exact: true }),
    ).toBeVisible({ timeout: 20_000 });
    expect(probe.mintBodies).toHaveLength(1);
    expect(probe.mintAuthorized).toEqual([true]);
    expect(probe.externalNavigations).toEqual([]);
    await expect(page).toHaveURL(new RegExp(`${merchantPath}$`));
    await saveScreenshot(page, `first-shop-failure-390-${browserName}.png`);
    await page
      .getByRole("button", { name: "Stay on GoGoCash", exact: true })
      .click();
    await expect(
      page.getByRole("button", {
        name: "Shop now at Journey Shop",
        exact: true,
      }),
    ).toBeVisible();
    expect(probe.externalNavigations).toEqual([]);
  });

  test("Home tabs, More and back remain reachable at 390px and 320px", async ({
    page,
    baseURL,
    browserName,
  }) => {
    const runtimeErrors: string[] = [];
    page.on("pageerror", (error) => runtimeErrors.push(error.message));
    const probe = await installHarness(page, baseURL);
    await openHome(page);
    await expect.poll(() => probe.dealsGets).toBe(1);
    for (const label of V2_BAR_TABS) {
      await expect(
        page.getByRole("button", { name: label, exact: true }).last(),
      ).toBeVisible();
    }
    await expect(
      page.getByTestId("customer-bottom-nav-bar").getByRole("button", { name: "Promos", exact: true }),
    ).toHaveCount(0);
    // Owner 2026-09-27: profile lives top-right on Home (Gojek), not in the bar.
    await expect(
      page.getByTestId("customer-bottom-nav-bar").getByRole("button", { name: "Me", exact: true }),
    ).toHaveCount(0);
    const profileButton = page.getByTestId("home-v2-profile-button");
    await expect(profileButton).toBeVisible();
    const profileBounds = await profileButton.boundingBox();
    expect(profileBounds!.width).toBeGreaterThanOrEqual(44);
    expect(profileBounds!.height).toBeGreaterThanOrEqual(44);
    // Homepage CTA rule: exactly one filled primary, the locked shop-pick CTA.
    // Founder removal 2026-09-27: v2 phone Home has no shop-pick CTA.
    await expect(page.getByTestId("home-primary-shop-cta")).toHaveCount(0);
    const search = await page
      .getByRole("button", {
        name: "Search brands, stores, products, and cashback offers",
        exact: true,
      })
      .boundingBox();
    const summary = await page
      .getByTestId("home-cashback-summary")
      .boundingBox();
    expect(search).not.toBeNull();
    expect(summary).not.toBeNull();
    expect(search!.y + search!.height).toBeLessThanOrEqual(summary!.y);
    const searchHitTargetIsVisible = await page
      .getByRole("button", {
        name: "Search brands, stores, products, and cashback offers",
        exact: true,
      })
      .evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const hit = document.elementFromPoint(
          bounds.x + bounds.width / 2,
          bounds.y + bounds.height / 2,
        );
        return hit !== null && element.contains(hit);
      });
    expect(searchHitTargetIsVisible).toBe(true);
    await saveScreenshot(page, `home-v2-390-${browserName}.png`);
    const bar = page.getByTestId("customer-bottom-nav-bar");
    await expect(bar).toHaveCount(1);
    const restingBar = await bar.boundingBox();
    expect(restingBar!.x).toBe(0);
    expect(restingBar!.width).toBe(page.viewportSize()!.width);
    // Exercise the real scroll handler: v2 keeps every label and hit target in
    // place even when legacy's shared scroll state would collapse the pill.
    const homeScroll = page
      .getByTestId("customer-service-launcher")
      .locator("xpath=ancestor::*");
    const scrolled = await homeScroll.evaluateAll((ancestors) => {
      const scroller = ancestors.reverse().find((element) => {
        const overflow = getComputedStyle(element).overflowY;
        return (
          ["auto", "scroll"].includes(overflow) &&
          element.scrollHeight > element.clientHeight + 100
        );
      });
      if (!scroller) return false;
      scroller.scrollTop = scroller.scrollHeight;
      return scroller.scrollTop > 100;
    });
    expect(scrolled).toBe(true);
    await expect(
      page.getByText("Every shop starts here.", { exact: true }),
    ).not.toBeInViewport();
    const scrolledBar = await bar.boundingBox();
    expect(scrolledBar).toEqual(restingBar);
    for (const label of V2_BAR_TABS) {
      await expect(bar.getByText(label, { exact: true })).toBeVisible();
      const bounds = await bar
        .getByRole("button", { name: label, exact: true })
        .boundingBox();
      expect(bounds!.height).toBeGreaterThanOrEqual(44);
      expect(bounds!.width).toBeGreaterThanOrEqual(44);
    }
    await saveScreenshot(page, `home-v2-scrolled-${browserName}.png`);
    await bar.getByRole("button", { name: "Home", exact: true }).click();
    await expect(
      page.getByText("Every shop starts here.", { exact: true }),
    ).toBeInViewport();
    await page.getByRole("button", { name: "More", exact: true }).click();
    await expect(page).toHaveURL(/\/services$/);
    await saveScreenshot(page, `services-390-${browserName}.png`);
    await expect(page.getByText("All services", { exact: true })).toBeVisible();
    await page
      .getByRole("button", { name: "Back: All services", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "More", exact: true }),
    ).toBeVisible();
    await page.getByTestId("home-v2-profile-button").click();
    await expect(page).toHaveURL(/\/login\?/);
    expect(new URL(page.url()).searchParams.get("callbackUrl")).toBe(
      "/profile",
    );
    await page.getByRole("button", { name: "Home", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "More", exact: true }),
    ).toBeVisible();
    const catalogGetsBeforeReselect = probe.catalogGets;
    await page.getByRole("button", { name: "Home", exact: true }).click();
    await expect
      .poll(() => probe.catalogGets)
      .toBeGreaterThan(catalogGetsBeforeReselect);
    // Promos is Home's service now: /coupons opens the Message module on
    // Promos. A guest gets the list alone, titled Promos, with no tabs, and
    // the bar's Message tab stays selected.
    const homePromos = () =>
      page
        .getByTestId("customer-service-launcher")
        .getByRole("button", { name: "Promos", exact: true });
    await homePromos().click();
    await expect(page).toHaveURL(/\/coupons$/);
    await expect(
      page
        .locator('[data-testid="customer-bottom-nav-bar"]:visible')
        .getByRole("button", { name: MESSAGE_TAB, exact: true }),
    ).toHaveAttribute("aria-selected", "true", { timeout: 20_000 });
    await expect(
      page.getByRole("heading", { name: "Promos", exact: true }).last(),
    ).toBeVisible();
    await expect(page.getByTestId("activity-hub-tabs")).toHaveCount(0);
    await page.getByRole("button", { name: "Home", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "More", exact: true }),
    ).toBeVisible();
    for (let cycle = 0; cycle < 3; cycle += 1) {
      await homePromos().click();
      await expect(page).toHaveURL(/\/coupons$/);
      await expect(
        page.getByText("No coupons right now", { exact: true }),
      ).toBeVisible();
      await page.getByRole("button", { name: "Home", exact: true }).click();
      await expect(
        page.getByRole("button", { name: "More", exact: true }),
      ).toBeVisible();
    }
    // Every visit reuses the feed Home already loaded.
    expect(probe.dealsGets).toBe(1);
    await page.setViewportSize({ width: 320, height: 740 });
    await expect(
      page.getByRole("button", { name: "Shop", exact: true }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    for (const label of V2_BAR_TABS) {
      const bounds = await page
        .getByRole("button", { name: label, exact: true })
        .last()
        .boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(320);
      expect(bounds!.width).toBeGreaterThanOrEqual(44);
      expect(bounds!.height).toBeGreaterThanOrEqual(44);
    }
    expect(runtimeErrors).toEqual([]);
    await saveScreenshot(page, `home-v2-320-${browserName}.png`);
  });

  test("menu switches paint within 500ms and slow Deals keep a skeleton with usable navigation", async ({
    page,
    baseURL,
    browserName,
  }) => {
    const probe = await installHarness(page, baseURL);
    let releaseDeals!: () => void;
    probe.dealsResponse = new Promise<void>((resolve) => {
      releaseDeals = resolve;
    });
    const timings: { label: string; ms: number }[] = [];
    try {
      await openHome(page);
      // Promos is reached from Home's service (it left the bar); /coupons
      // keeps the bar's Message tab selected. Wallet is the Message tab
      // itself, which sends a guest to sign in.
      const bar = page.getByTestId("customer-bottom-nav-bar");
      const steps = [
        { label: "Promos", selected: MESSAGE_TAB, from: "home" },
        { label: "Home", selected: "Home", from: "bar" },
        { label: MESSAGE_TAB, selected: MESSAGE_TAB, from: "bar" },
        { label: "Home", selected: "Home", from: "bar" },
        { label: "Promos", selected: MESSAGE_TAB, from: "home" },
      ] as const;
      for (const { label, selected: selectedLabel, from } of steps) {
        const control =
          from === "home"
            ? page
                .getByTestId("customer-service-launcher")
                .getByRole("button", { name: label, exact: true })
            : bar.getByRole("button", { name: label, exact: true });
        const ms = await control
          .evaluate(
            (button, { target, selectedName }) =>
              new Promise<number>((resolve, reject) => {
                const start = performance.now();
                (button as HTMLElement).click();
                const painted = () => {
                  const selected = [
                    ...document.querySelectorAll(
                      '[data-testid="customer-bottom-nav-bar"] [aria-selected="true"]',
                    ),
                  ].find(
                    (node) =>
                      node.getAttribute("aria-label") === selectedName &&
                      node.getBoundingClientRect().height > 0,
                  );
                  const skeleton = document.querySelector(
                    '[data-testid="customer-menu-skeleton"]',
                  );
                  const home =
                    target === "Home" &&
                    document.querySelector(
                      '[data-testid="customer-service-launcher"]',
                    );
                  const deals =
                    target === "Promos" &&
                    document.querySelector(
                      '[data-testid="deals-v2-loading"]',
                    );
                  const login =
                    target !== "Home" &&
                    target !== "Promos" &&
                    location.pathname === "/login" &&
                    document.querySelector("input");
                  if (selected && (skeleton || home || deals || login)) {
                    requestAnimationFrame(() =>
                      resolve(performance.now() - start),
                    );
                  } else if (performance.now() - start > 2000)
                    reject(new Error(`No destination paint for ${target}`));
                  else requestAnimationFrame(painted);
                };
                requestAnimationFrame(painted);
              }),
            { target: label, selectedName: selectedLabel },
          );
        timings.push({ label, ms });
        expect(ms, `${label} first destination paint`).toBeLessThanOrEqual(500);
        if (label === "Promos") {
          await expect(page.getByTestId("deals-v2-loading")).toBeVisible();
          await expect(
            page.getByText("No coupons right now", { exact: true }),
          ).not.toBeVisible();
        }
        if (label === MESSAGE_TAB) {
          expect(new URL(page.url()).searchParams.get("callbackUrl")).toBe(
            "/wallet",
          );
          await expect(
            page.getByText("Get started earning cashback", { exact: true }),
          ).toBeVisible();
        }
        await expect(
          page.locator('[data-testid="customer-bottom-nav-bar"]:visible'),
        ).toHaveCount(1);
      }
      await saveScreenshot(page, `deals-skeleton-${browserName}.png`);
      releaseDeals();
      await expect(
        page.getByText("No coupons right now", { exact: true }),
      ).toBeVisible();
      await expect(page.getByTestId("deals-v2-loading")).not.toBeVisible();
      expect(probe.dealsGets).toBe(1);
      await fs.writeFile(
        path.join(evidenceDir, `menu-first-paint-${browserName}.json`),
        JSON.stringify(timings, null, 2),
      );
    } finally {
      releaseDeals();
    }
  });

  test("member menus stay usable while wallet data is pending and skeletons clear when it arrives", async ({
    page,
    baseURL,
    browserName,
  }) => {
    const probe = await installHarness(page, baseURL);
    let releaseAccount!: () => void;
    probe.accountResponse = new Promise<void>((resolve) => {
      releaseAccount = resolve;
    });
    await page.addInitScript(
      ({ key, value }) => localStorage.setItem(key, JSON.stringify(value)),
      { key: sessionKey, value: session },
    );
    try {
      await openHome(page);
      await expect(page.getByTestId("home-cashback-skeleton")).toBeVisible();
      const menu = page.locator(
        '[data-testid="customer-bottom-nav-bar"]:visible',
      );
      await menu.getByRole("button", { name: "Activity", exact: true }).click();
      await expect(page).toHaveURL(/\/wallet$/);
      await expect(
        page.getByRole("progressbar", { name: "Loading your activity" }),
      ).toBeVisible();
      await expect(menu).toHaveCount(1);
      await saveScreenshot(page, `wallet-skeleton-${browserName}.png`);
      await menu.getByRole("button", { name: "Home", exact: true }).click();
      await page.getByTestId("home-v2-profile-button").click();
      await expect(page).toHaveURL(/\/profile$/);
      // On /profile the v2 bar selects no tab (profile left the bar).
      await expect(menu.locator('[aria-selected="true"]')).toHaveCount(0);
      await expect(
        page.getByTestId("customer-menu-skeleton"),
      ).not.toBeVisible();
      await expect(
        page.getByText("Journey Member", { exact: true }).first(),
      ).toBeVisible();
      await expect(menu).toHaveCount(1);
      await menu.getByRole("button", { name: "Home", exact: true }).click();
      await expect(page.getByTestId("home-cashback-skeleton")).toBeVisible();
      releaseAccount();
      await expect(
        page
          .getByTestId("home-cashback-summary")
          .getByText("125.50 THB", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByTestId("home-cashback-skeleton"),
      ).not.toBeVisible();
      await menu.getByRole("button", { name: "Activity", exact: true }).click();
      await expect(
        page.getByTestId("customer-menu-skeleton"),
      ).not.toBeVisible();
      await expect(
        page.getByRole("progressbar", { name: "Loading your activity" }),
      ).not.toBeVisible();
      await expect(
        page
          .getByText("125.50", { exact: true })
          .filter({ visible: true })
          .first(),
      ).toBeVisible();
    } finally {
      releaseAccount();
    }
  });

  test("desktop keeps its existing Home composition with the mobile preview enabled", async ({
    page,
    baseURL,
    browserName,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await installHarness(page, baseURL);
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(
      page.getByText("Journey Shop", { exact: true }).first(),
    ).toBeVisible({ timeout: 45_000 });
    await expect(page.getByTestId("customer-service-launcher")).toHaveCount(0);
    await expect(
      page.getByText("Every shop starts here.", { exact: true }),
    ).toHaveCount(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await saveScreenshot(page, `home-desktop-regression-${browserName}.png`);
  });
});
