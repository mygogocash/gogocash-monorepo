import { expect, test, type Locator, type Page, type Route } from "@playwright/test";

/**
 * #1420 — the wallet transaction list used to run endlessly. These assertions
 * are geometric on purpose: the fix is an ORDER (tabs → filters → pagination →
 * rows → pagination) and a bound (15 rows), and only a real browser layout can
 * prove where the controls actually landed.
 */

const mobileSessionStorageKey = "gogocash.mobile.session.v1";
const corsHeaders = {
  "access-control-allow-headers": "authorization,content-type,x-region-code",
  "access-control-allow-methods": "POST,OPTIONS",
  "access-control-allow-origin": "*",
};

const TOTAL_CONVERSIONS = 38;
const PAGE_SIZE = 15;

async function fulfillWalletJson(route: Route, payload: unknown): Promise<void> {
  if (route.request().method() === "OPTIONS") {
    await route.fulfill({ headers: corsHeaders, status: 204 });
    return;
  }

  await route.fulfill({ headers: corsHeaders, json: payload });
}

/** A history with real depth — 38 conversions is 3 pages of 15. */
function seededConversions() {
  return Array.from({ length: TOTAL_CONVERSIONS }, (_, index) => {
    const n = index + 1;
    return {
      conversion_id: 900000 + n,
      conversion_status: "approved",
      currency: "THB",
      // Descending dates so the mapper's sort keeps Conv 01 first.
      datetime_conversion: new Date(
        Date.UTC(2026, 6, 1) - index * 86400000,
      ).toISOString(),
      offer_name_display: `Conv ${String(n).padStart(2, "0")}`,
      payoutNew: 10 + n,
    };
  });
}

async function seedPagedWallet(page: Page): Promise<void> {
  await page.addInitScript(
    ({ key, session }) => {
      window.localStorage.setItem(key, JSON.stringify(session));
    },
    {
      key: mobileSessionStorageKey,
      session: {
        _id: "wallet-paging-user",
        access_token: "wallet-paging-e2e-token",
        email: "wallet-paging@gogocash.co",
        provider: "e2e",
        username: "Wallet Paging QA",
      },
    },
  );

  await page.route(/\/withdraw\/check(?:\?.*)?$/, (route) =>
    fulfillWalletJson(route, {
      data: [],
      netAmount: 85.42,
      netAmountTHB: 85.42,
      totalPayoutTHB: 80,
      totalPayoutUSD: 80,
    }),
  );
  await page.route(/\/withdraw\/list-check(?:\?.*)?$/, (route) =>
    fulfillWalletJson(route, {
      allConversions: seededConversions(),
      totalsByStatusAndCurrency: [{ status: "approved", totalTHB: 1854.2 }],
      withdrawList: [],
      withdrawSumThbApproved: { count: 0, netAmount: 0 },
    }),
  );
  await page.route(/\/withdraw\/check-my-cashback(?:\?.*)?$/, (route) =>
    fulfillWalletJson(route, {
      availableTHB: 0,
      availableUSD: 0,
      totalMyCashbackTHB: 0,
      totalMyCashbackUSD: 0,
    }),
  );
}

async function requiredBox(locator: Locator, name: string) {
  await expect(locator, `${name} should render`).toBeVisible();
  const box = await locator.boundingBox();
  expect(box, `${name} should have measurable browser geometry`).not.toBeNull();
  if (!box) {
    throw new Error(`${name} did not produce a bounding box.`);
  }
  return box;
}

const conversionRows = (page: Page) => page.getByText(/^Conv \d\d$/);
const topPager = (page: Page) => page.getByTestId("wallet-tx-pagination-top");
const bottomPager = (page: Page) =>
  page.getByTestId("wallet-tx-pagination-bottom");

test.describe("wallet transaction pagination (#1420)", () => {
  test.beforeEach(async ({ page }) => {
    await seedPagedWallet(page);
    await page.goto("/wallet", { waitUntil: "domcontentloaded" });
    await expect(conversionRows(page).first()).toBeVisible({ timeout: 30_000 });
  });

  test("caps the list at 15 rows instead of running endlessly", async ({
    page,
  }) => {
    await expect(conversionRows(page)).toHaveCount(PAGE_SIZE);
    await expect(page.getByText("Conv 01")).toBeVisible();
    await expect(page.getByText("Conv 16")).toHaveCount(0);
  });

  test("puts the count and controls at both ends, in reading order", async ({
    page,
  }) => {
    // Order: tabs → filters → pagination → rows → pagination.
    const searchBox = await requiredBox(
      page.getByPlaceholder("Search", { exact: true }),
      "Search filter",
    );
    const topBox = await requiredBox(topPager(page), "top pagination");
    const firstRowBox = await requiredBox(
      conversionRows(page).first(),
      "first row",
    );
    const lastRowBox = await requiredBox(
      conversionRows(page).nth(PAGE_SIZE - 1),
      "last row on page",
    );
    const bottomBox = await requiredBox(bottomPager(page), "bottom pagination");

    expect(topBox.y).toBeGreaterThan(searchBox.y);
    expect(firstRowBox.y).toBeGreaterThanOrEqual(topBox.y + topBox.height);
    expect(bottomBox.y).toBeGreaterThanOrEqual(lastRowBox.y);

    // "how much is there", answered at both ends.
    await expect(
      page.getByText(`Page 1 of 3 · ${TOTAL_CONVERSIONS} transactions`),
    ).toHaveCount(2);
  });

  test("pages forward from the bottom control and returns to the top of the list", async ({
    page,
  }) => {
    // Scroll to the end of the list, the position a shopper reaches after
    // reading a page — the whole reason the bottom control exists.
    await bottomPager(page).scrollIntoViewIfNeeded();
    await page.getByTestId("wallet-tx-pagination-bottom-next").click();

    await expect(page.getByText("Conv 16")).toBeVisible();
    await expect(page.getByText("Conv 15")).toHaveCount(0);
    await expect(conversionRows(page)).toHaveCount(PAGE_SIZE);
    await expect(
      page.getByText(`Page 2 of 3 · ${TOTAL_CONVERSIONS} transactions`),
    ).toHaveCount(2);

    // Landing mid-list would read as "nothing happened".
    await expect(topPager(page)).toBeInViewport();
  });

  test("resets to page 1 when a filter changes, and stands down on one page", async ({
    page,
  }) => {
    await page.getByTestId("wallet-tx-pagination-top-next").click();
    await expect(page.getByText("Conv 16")).toBeVisible();

    // Filtering from page 2 must not strand the shopper on an empty page that
    // reads as "no results".
    await page.getByPlaceholder("Search", { exact: true }).fill("Conv 0");

    await expect(page.getByText("Conv 01")).toBeVisible();
    await expect(conversionRows(page)).toHaveCount(9);
    // 9 rows is a single page — both toolbars hide rather than show "1 of 1".
    await expect(topPager(page)).toHaveCount(0);
    await expect(bottomPager(page)).toHaveCount(0);
  });
});
