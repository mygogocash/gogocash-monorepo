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
  }) => {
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

    // The bug this test exists for: the CTA used to spill past the bottom edge
    // of the card it belongs to.
    expect(withdrawBox.y + withdrawBox.height).toBeLessThanOrEqual(
      gogocashBox.y + gogocashBox.height + 1,
    );
    expect(withdrawBox.x).toBeGreaterThanOrEqual(gogocashBox.x - 1);
    expect(withdrawBox.x + withdrawBox.width).toBeLessThanOrEqual(
      gogocashBox.x + gogocashBox.width + 1,
    );

    // ...and the second half: the two withdrawable cards must not overlap,
    // whichever way the row happens to be arranged.
    //
    // This assertion used to branch on a 1024px viewport and require the cards
    // SIDE BY SIDE above it. That encoded a card count, not a rule: #1347
    // re-sectioned the summary from four metrics to six, so the row now carries
    // five secondary cards, and the #1226 anti-cramping guard
    // (`walletMetricRowIsCramped`) correctly stacks them rather than squeezing
    // each under WALLET_METRIC_MIN_CARD_WIDTH and breaking labels mid-word.
    // Desktop stacking is the guard working, so the spec asserts the invariant
    // — no overlap, readable width — instead of one particular arrangement.
    const disjointHorizontally =
      myCashbackBox.x >= gogocashBox.x + gogocashBox.width - 1 ||
      gogocashBox.x >= myCashbackBox.x + myCashbackBox.width - 1;
    const disjointVertically =
      myCashbackBox.y >= gogocashBox.y + gogocashBox.height - 1 ||
      gogocashBox.y >= myCashbackBox.y + myCashbackBox.height - 1;
    expect(
      disjointHorizontally || disjointVertically,
      "withdrawable cards must not overlap",
    ).toBe(true);

    // Neither card may fall under the width floor that #1226 established, at
    // any viewport — that floor is the whole point of the stacking fallback.
    const MIN_CARD_WIDTH = 170;
    expect(gogocashBox.width).toBeGreaterThanOrEqual(MIN_CARD_WIDTH);
    expect(myCashbackBox.width).toBeGreaterThanOrEqual(MIN_CARD_WIDTH);

    // Stacked cards share a left edge and a width; a row shares a top edge.
    if (disjointVertically) {
      expect(myCashbackBox.x).toBeCloseTo(gogocashBox.x, 0);
      expect(myCashbackBox.width).toBeCloseTo(gogocashBox.width, 0);
    } else {
      expect(myCashbackBox.y).toBeCloseTo(gogocashBox.y, 0);
    }
  });
});
