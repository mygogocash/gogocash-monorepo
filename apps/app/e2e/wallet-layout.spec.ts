import {
  expect,
  test,
  type Locator,
  type Page,
  type Route,
} from "@playwright/test";

const mobileSessionStorageKey = "gogocash.mobile.session.v1";
const corsHeaders = {
  "access-control-allow-headers": "authorization,content-type,x-region-code",
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "access-control-allow-origin": "*",
};

async function fulfillWalletJson(
  route: Route,
  payload: unknown,
): Promise<void> {
  if (route.request().method() === "OPTIONS") {
    await route.fulfill({ headers: corsHeaders, status: 204 });
    return;
  }

  await route.fulfill({ headers: corsHeaders, json: payload });
}

async function seedWalletLayoutState(page: Page): Promise<void> {
  await page.addInitScript(
    ({ key, session }) => {
      window.localStorage.setItem(key, JSON.stringify(session));
    },
    {
      key: mobileSessionStorageKey,
      session: {
        _id: "wallet-layout-user",
        access_token: "wallet-layout-e2e-token",
        email: "wallet-layout@gogocash.co",
        provider: "e2e",
        username: "Wallet Layout QA",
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
      allConversions: [],
      totalsByStatusAndCurrency: [{ status: "approved", totalTHB: 185.42 }],
      withdrawList: [],
      withdrawSumThbApproved: { count: 1, netAmount: 80 },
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
  await page.route(/\/user\/profile(?:\?.*)?$/, (route) =>
    fulfillWalletJson(route, {
      _id: "wallet-layout-user",
      provider: "e2e",
      username: "Wallet Layout QA",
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

test.describe("wallet withdraw responsive layout", () => {
  test.beforeEach(async ({ page }) => {
    await seedWalletLayoutState(page);
  });

  test("shows withdrawable money with one reachable Withdraw action (#1419)", async ({
    page,
  }, testInfo) => {
    await page.goto("/wallet", { waitUntil: "domcontentloaded" });

    const hero = page.getByTestId("account-wallet-hero");
    const gogocashCard = page.getByTestId("wallet-metric-gogocash");

    await expect(
      page.getByRole("link", { exact: true, name: "Withdraw" }),
    ).toHaveCount(1);

    if (testInfo.project.name === "backend-desktop") {
      // Desktop intentionally has no wallet hero, so its one in-content action
      // remains in the withdrawable row — and so the row is the ONLY place the
      // withdrawable figure appears there. Mobile drops the row entirely
      // (founder call 2026-08-13), which is why this assertion moved in here.
      await expect(gogocashCard).toContainText("85.42");
      await expect(hero).toHaveCount(0);
      const rowWithdraw = gogocashCard.getByRole("link", {
        exact: true,
        name: "Withdraw",
      });
      const [cardBox, withdrawBox] = await Promise.all([
        requiredBox(gogocashCard, "GoGoCash withdrawable card"),
        requiredBox(rowWithdraw, "Desktop row Withdraw action"),
      ]);
      expect(withdrawBox.y).toBeGreaterThanOrEqual(cardBox.y - 1);
      expect(withdrawBox.y + withdrawBox.height).toBeLessThanOrEqual(
        cardBox.y + cardBox.height + 1,
      );
      await expect(gogocashCard).not.toContainText("185.42");
      expect(cardBox.width).toBeGreaterThanOrEqual(170);
      return;
    }

    const heroWithdraw = hero.getByRole("link", {
      exact: true,
      name: "Withdraw",
    });

    await expect(hero).toContainText("Total Cashback Available");
    await expect(hero).toContainText("85.42");
    await expect(hero).not.toContainText("185.42");

    // #1419 removed the duplicate Withdraw BUTTON from the summary row but kept the
    // row. The founder removed the row too on 2026-08-13: with the hero directly
    // above showing the same metric, it was the figure's second appearance on one
    // screen. Desktop is unchanged — see the branch above.
    await expect(gogocashCard).toHaveCount(0);
    // The point of the change, stated structurally rather than by counting text.
    // Counting "85.42" cannot express it: Playwright's text match is a substring, so
    // it also matches the 185.42 lifetime total, and a member whose earnings all
    // remain withdrawable legitimately shows the same figure in two rows. The row's
    // absence from the summary card is the real assertion.
    await expect(
      page.getByTestId("wallet-dashboard").getByTestId("wallet-metric-gogocash"),
    ).toHaveCount(0);

    const [heroBox, withdrawBox] = await Promise.all([
      requiredBox(hero, "Wallet hero"),
      requiredBox(heroWithdraw, "Hero Withdraw action"),
    ]);

    // The single action belongs to the hero and is immediately reachable from
    // the top of the page — removing the row duplicate must not bury the only
    // way to act below the initial viewport.
    expect(withdrawBox.y).toBeGreaterThanOrEqual(heroBox.y - 1);
    expect(withdrawBox.y + withdrawBox.height).toBeLessThanOrEqual(
      heroBox.y + heroBox.height + 1,
    );
    expect(withdrawBox.x).toBeGreaterThanOrEqual(heroBox.x - 1);
    expect(withdrawBox.x + withdrawBox.width).toBeLessThanOrEqual(
      heroBox.x + heroBox.width + 1,
    );
    expect(withdrawBox.y + withdrawBox.height).toBeLessThanOrEqual(
      page.viewportSize()!.height,
    );
  });
});
