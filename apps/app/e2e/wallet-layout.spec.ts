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
  "access-control-allow-methods": "POST,OPTIONS",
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

  test("keeps the Withdraw CTA inside its card without colliding with MyCashback", async ({
    page,
  }, testInfo) => {
    await page.goto("/wallet", { waitUntil: "domcontentloaded" });

    const gogocashCard = page.getByTestId("wallet-metric-gogocash");
    const myCashbackCard = page.getByTestId("wallet-metric-mycashback");
    const withdrawCta = gogocashCard.getByRole("link", {
      exact: true,
      name: "Withdraw",
    });

    const [gogocashBox, myCashbackBox, withdrawBox] = await Promise.all([
      requiredBox(gogocashCard, "GoGoCash withdrawable card"),
      requiredBox(myCashbackCard, "MyCashback withdrawable card"),
      requiredBox(withdrawCta, "Withdraw CTA"),
    ]);

    expect(withdrawBox.y + withdrawBox.height).toBeLessThanOrEqual(
      gogocashBox.y + gogocashBox.height + 1,
    );

    const viewportWidth = page.viewportSize()?.width ?? 0;
    if (viewportWidth < 1024) {
      expect(myCashbackBox.y).toBeGreaterThanOrEqual(
        gogocashBox.y + gogocashBox.height + 9,
      );
      expect(myCashbackBox.x).toBeCloseTo(gogocashBox.x, 0);
      expect(myCashbackBox.width).toBeCloseTo(gogocashBox.width, 0);
      return;
    }

    expect(myCashbackBox.x).toBeGreaterThanOrEqual(
      gogocashBox.x + gogocashBox.width + 9,
    );
    expect(myCashbackBox.y).toBeCloseTo(gogocashBox.y, 0);
    expect(myCashbackBox.height).toBeCloseTo(gogocashBox.height, 0);
    expect(testInfo.project.name).toContain("desktop");
  });
});
