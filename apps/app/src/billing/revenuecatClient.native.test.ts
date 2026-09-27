import { describe, expect, it, vi } from "vitest";

import { createRevenueCatPlatformClient } from "./revenuecatClient.native";
import { RevenueCatPaymentPendingError } from "./revenuecatClient.types";

function setup({
  platformOS,
  preferredUILocale,
}: { platformOS?: string; preferredUILocale?: string | null } = {}) {
  const monthly = {
    identifier: "$rc_monthly",
    product: {
      currencyCode: "THB",
      identifier: "gogopass_monthly",
      price: 49,
      priceString: "฿49.00",
    },
  };
  const annual = {
    identifier: "$rc_annual",
    product: {
      currencyCode: "THB",
      identifier: "gogopass_annual",
      price: 490,
      priceString: "฿490.00",
    },
  };
  const sdk = {
    configure: vi.fn(),
    getOfferings: vi.fn(async () => ({ current: { annual, monthly } })),
    logIn: vi.fn(async () => ({})),
    purchasePackage: vi.fn(async () => ({})),
    restorePurchases: vi.fn(async () => ({})),
  };
  return {
    annual,
    client: createRevenueCatPlatformClient(
      async () => sdk,
      preferredUILocale === undefined ? undefined : () => preferredUILocale,
      platformOS,
    ),
    monthly,
    sdk,
  };
}

describe("native RevenueCat client", () => {
  /*
   * #1867 — branded checkout is first-party, but RevenueCat-managed surfaces
   * (store sheets, Customer Center) do NOT read the in-app language picker.
   * A member who set the app to Thai on an English-locale phone still saw
   * English RC chrome unless we pass `preferredUILocaleOverride` at configure.
   *
   * `preferredUILocaleOverride` is a CONFIGURE-TIME option (it maps to the
   * native `preferredLocale` argument) and the SDK's runtime-configuration
   * surface covers login/logout, subscriber attributes and logging only — there
   * is no runtime locale setter to fall back on. So it has to be right on the
   * first configure call, which is what these three tests hold.
   */
  it("passes the in-app locale to the SDK so RevenueCat-managed surfaces match the language picker", async () => {
    const { client, sdk } = setup({ preferredUILocale: "th" });

    await client.configure({ apiKey: "appl_public", appUserId: "account-a" });

    expect(sdk.configure).toHaveBeenCalledWith({
      apiKey: "appl_public",
      appUserID: "account-a",
      preferredUILocaleOverride: "th",
    });
  });

  it("omits the override when no in-app locale is stored so the device locale still wins", async () => {
    const { client, sdk } = setup({ preferredUILocale: null });

    await client.configure({ apiKey: "appl_public", appUserId: "account-a" });

    expect(sdk.configure).toHaveBeenCalledWith({
      apiKey: "appl_public",
      appUserID: "account-a",
    });
  });

  it("still configures when the locale lookup throws", async () => {
    const sdk = {
      configure: vi.fn(),
      getOfferings: vi.fn(async () => ({ current: null })),
      logIn: vi.fn(async () => ({})),
      purchasePackage: vi.fn(async () => ({})),
      restorePurchases: vi.fn(async () => ({})),
    };
    const client = createRevenueCatPlatformClient(
      async () => sdk,
      () => {
        throw new Error("locale store unavailable");
      },
    );

    await client.configure({ apiKey: "appl_public", appUserId: "account-a" });

    // A broken locale read must never block a purchase.
    expect(sdk.configure).toHaveBeenCalledWith({
      apiKey: "appl_public",
      appUserID: "account-a",
    });
  });

  it("configures once and switches RevenueCat users with logIn", async () => {
    const { client, sdk } = setup();

    await client.configure({ apiKey: "appl_public", appUserId: "account-a" });
    await client.configure({ apiKey: "appl_public", appUserId: "account-a" });
    await client.configure({ apiKey: "appl_public", appUserId: "account-b" });

    expect(sdk.configure).toHaveBeenCalledOnce();
    expect(sdk.configure).toHaveBeenCalledWith({
      apiKey: "appl_public",
      appUserID: "account-a",
    });
    expect(sdk.logIn).toHaveBeenCalledWith("account-b");
  });

  it.each([
    ["monthly", "monthly"],
    ["annual", "annual"],
  ] as const)(
    "purchases the current %s offering package",
    async (period, packageName) => {
      const { annual, client, monthly, sdk } = setup();
      await client.configure({ apiKey: "test_public", appUserId: "account-a" });

      await client.purchase(
        period,
        {
          allowedProductIds: ["gogopass_monthly", "gogopass_annual"],
          expectedAppUserId: "account-a",
          expectedCurrencyCode: "THB",
        },
        async () => undefined,
      );

      expect(sdk.purchasePackage).toHaveBeenCalledWith(
        packageName === "annual" ? annual : monthly,
      );
    },
  );

  it("crosses the server purchase fence only after validating the native offering", async () => {
    const { client, sdk } = setup();
    const beginPurchase = vi.fn(async () => undefined);
    await client.configure({ apiKey: "test_public", appUserId: "account-a" });

    await client.purchase(
      "monthly",
      {
        allowedProductIds: ["gogopass_monthly"],
        expectedAppUserId: "account-a",
        expectedCurrencyCode: "THB",
      },
      beginPurchase,
    );

    expect(beginPurchase).toHaveBeenCalledOnce();
    expect(sdk.getOfferings.mock.invocationCallOrder[0]).toBeLessThan(
      beginPurchase.mock.invocationCallOrder[0]!,
    );
    expect(beginPurchase.mock.invocationCallOrder[0]).toBeLessThan(
      sdk.purchasePackage.mock.invocationCallOrder[0]!,
    );
  });

  it("does not cross the server purchase fence when native offerings fail", async () => {
    const { client, sdk } = setup();
    const beginPurchase = vi.fn(async () => undefined);
    sdk.getOfferings.mockRejectedValueOnce(new Error("offerings offline"));
    await client.configure({ apiKey: "test_public", appUserId: "account-a" });

    await expect(
      client.purchase(
        "monthly",
        {
          allowedProductIds: ["gogopass_monthly"],
          expectedAppUserId: "account-a",
          expectedCurrencyCode: "THB",
        },
        beginPurchase,
      ),
    ).rejects.toThrow("offerings offline");
    expect(beginPurchase).not.toHaveBeenCalled();
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
  });

  it("restores purchases on native", async () => {
    const { client, sdk } = setup();
    await client.configure({ apiKey: "test_public", appUserId: "account-a" });

    await client.restore?.();

    expect(client.supportsRestore).toBe(true);
    expect(sdk.restorePurchases).toHaveBeenCalledOnce();
  });

  it("does not overlap a native purchase and restore", async () => {
    let finishPurchase!: () => void;
    const { client, sdk } = setup();
    sdk.purchasePackage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishPurchase = () => resolve({});
        }),
    );
    await client.configure({ apiKey: "test_public", appUserId: "account-a" });

    const purchase = client.purchase(
      "monthly",
      {
        allowedProductIds: ["gogopass_monthly"],
        expectedAppUserId: "account-a",
        expectedCurrencyCode: "THB",
      },
      async () => undefined,
    );
    await vi.waitFor(() => expect(sdk.purchasePackage).toHaveBeenCalledOnce());
    await expect(client.restore?.()).rejects.toMatchObject({
      code: "operation_in_progress",
    });
    expect(sdk.restorePurchases).not.toHaveBeenCalled();
    await expect(
      client.configure({ apiKey: "test_public", appUserId: "account-b" }),
    ).rejects.toMatchObject({ code: "operation_in_progress" });
    expect(sdk.logIn).not.toHaveBeenCalled();

    finishPurchase();
    await expect(purchase).resolves.toBeUndefined();
  });

  it("fails closed when the selected offering package is missing", async () => {
    const { client, sdk } = setup();
    sdk.getOfferings.mockResolvedValueOnce({ current: {} } as never);
    await client.configure({ apiKey: "test_public", appUserId: "account-a" });

    await expect(
      client.purchase(
        "monthly",
        {
          allowedProductIds: ["gogopass_monthly"],
          expectedAppUserId: "account-a",
          expectedCurrencyCode: "THB",
        },
        async () => undefined,
      ),
    ).rejects.toMatchObject({
      code: "package_unavailable",
    });
  });

  it.each([
    ["product id", { product: { identifier: "another_product" } }],
    ["currency", { product: { currencyCode: "USD" } }],
    ["price (free)", { product: { price: 0 } }],
    ["price (not a number)", { product: { price: Number.NaN } }],
  ] as const)(
    "fails closed before charge when the native %s mismatches",
    async (_label, patch) => {
      const { client, monthly, sdk } = setup();
      sdk.getOfferings.mockResolvedValueOnce({
        current: {
          monthly: {
            ...monthly,
            product: { ...monthly.product, ...patch.product },
          },
        },
      } as never);
      await client.configure({ apiKey: "test_public", appUserId: "account-a" });

      await expect(
        client.purchase(
          "monthly",
          {
            allowedProductIds: ["gogopass_monthly"],
            expectedAppUserId: "account-a",
            expectedCurrencyCode: "THB",
          },
          async () => undefined,
        ),
      ).rejects.toMatchObject({ code: "package_mismatch" });
      expect(sdk.purchasePackage).not.toHaveBeenCalled();
    },
  );

  it("charges the store's own price: a repriced THB product still reaches checkout (no literal)", async () => {
    const { client, monthly, sdk } = setup();
    const repriced = { ...monthly, product: { ...monthly.product, price: 59, priceString: "฿59.00" } };
    sdk.getOfferings.mockResolvedValueOnce({ current: { monthly: repriced } } as never);
    await client.configure({ apiKey: "test_public", appUserId: "account-a" });

    await client.purchase(
      "monthly",
      {
        allowedProductIds: ["gogopass_monthly"],
        expectedAppUserId: "account-a",
        expectedCurrencyCode: "THB",
      },
      async () => undefined,
    );
    expect(sdk.purchasePackage).toHaveBeenCalledWith(repriced);
  });

  it("fails closed when the configured native identity differs from the purchase guard", async () => {
    const { client, sdk } = setup();
    await client.configure({ apiKey: "test_public", appUserId: "account-b" });

    await expect(
      client.purchase(
        "monthly",
        {
          allowedProductIds: ["gogopass_monthly"],
          expectedAppUserId: "account-a",
          expectedCurrencyCode: "THB",
        },
        async () => undefined,
      ),
    ).rejects.toMatchObject({ code: "configuration_changed" });
    expect(sdk.getOfferings).not.toHaveBeenCalled();
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
  });

  it("retries cleanly when native SDK configuration throws", async () => {
    const { client, sdk } = setup();
    sdk.configure.mockImplementationOnce(() => {
      throw new Error("native configure failed");
    });

    await expect(
      client.configure({ apiKey: "test_public", appUserId: "account-a" }),
    ).rejects.toThrow("native configure failed");
    await expect(
      client.configure({ apiKey: "test_public", appUserId: "account-a" }),
    ).resolves.toBeUndefined();

    expect(sdk.configure).toHaveBeenCalledTimes(2);
  });
});

/*
 * Slice B3 (brief section 6): monthly <-> yearly inside ONE store
 * subscription. Google Play needs the product-change info or it sells a second,
 * parallel subscription; the App Store switches within the group by itself.
 */
describe("native RevenueCat client > plan change", () => {
  const annualGuard = {
    allowedProductIds: ["gogopass_monthly", "gogopass_annual"],
    expectedAppUserId: "account-a",
    expectedCurrencyCode: "THB",
  };
  const monthlyGuard = annualGuard;

  it("advertises in-app plan change on native", () => {
    expect(setup().client.supportsPlanChange).toBe(true);
  });

  it("upgrades on Google Play with WITH_TIME_PRORATION against the current subscription", async () => {
    const { annual, client, sdk } = setup({ platformOS: "android" });
    await client.configure({ apiKey: "goog_public", appUserId: "account-a" });

    await client.purchase("annual", annualGuard, async () => undefined, {
      fromProductId: "gogopass_monthly",
      replacementMode: "WITH_TIME_PRORATION",
    });

    expect(sdk.purchasePackage).toHaveBeenCalledWith(annual, null, {
      oldProductIdentifier: "gogopass_monthly",
      replacementMode: "WITH_TIME_PRORATION",
    });
  });

  it("downgrades on Google Play with DEFERRED, naming the Play subscription without its base plan", async () => {
    const { annual, client, monthly, sdk } = setup({ platformOS: "android" });
    sdk.getOfferings.mockResolvedValueOnce({
      current: {
        annual: {
          ...annual,
          product: { ...annual.product, identifier: "gogopass:annual" },
        },
        monthly: {
          ...monthly,
          product: { ...monthly.product, identifier: "gogopass:monthly" },
        },
      },
    });
    await client.configure({ apiKey: "goog_public", appUserId: "account-a" });

    await client.purchase(
      "monthly",
      { ...monthlyGuard, allowedProductIds: ["gogopass:monthly", "gogopass:annual"] },
      async () => undefined,
      { fromProductId: "gogopass:annual", replacementMode: "DEFERRED" },
    );

    expect(sdk.purchasePackage).toHaveBeenCalledWith(
      expect.objectContaining({ identifier: "$rc_monthly" }),
      null,
      { oldProductIdentifier: "gogopass", replacementMode: "DEFERRED" },
    );
  });

  it("lets the App Store switch within the subscription group without product-change info", async () => {
    const { annual, client, sdk } = setup({ platformOS: "ios" });
    await client.configure({ apiKey: "appl_public", appUserId: "account-a" });

    await client.purchase("annual", annualGuard, async () => undefined, {
      fromProductId: "gogopass_monthly",
      replacementMode: "WITH_TIME_PRORATION",
    });

    expect(sdk.purchasePackage).toHaveBeenCalledWith(annual);
  });

  it.each([
    ["the member is already on the selected plan", "gogopass_annual", "plan_unchanged"],
    ["the current product is not in this offering (legacy SKU)", "gogopass_monthly_legacy", "package_mismatch"],
  ] as const)(
    "refuses before the store sheet when %s",
    async (_label, fromProductId, code) => {
      const { client, sdk } = setup({ platformOS: "android" });
      const beginPurchase = vi.fn(async () => undefined);
      await client.configure({ apiKey: "goog_public", appUserId: "account-a" });

      await expect(
        client.purchase("annual", annualGuard, beginPurchase, {
          fromProductId,
          replacementMode: "WITH_TIME_PRORATION",
        }),
      ).rejects.toMatchObject({ code });
      expect(beginPurchase).not.toHaveBeenCalled();
      expect(sdk.purchasePackage).not.toHaveBeenCalled();
    },
  );

  it("still applies the server product and currency guard to the plan it switches to", async () => {
    const { annual, client, monthly, sdk } = setup({ platformOS: "android" });
    sdk.getOfferings.mockResolvedValueOnce({
      current: { annual: { ...annual, product: { ...annual.product, currencyCode: "USD" } }, monthly },
    });
    await client.configure({ apiKey: "goog_public", appUserId: "account-a" });

    await expect(
      client.purchase("annual", annualGuard, async () => undefined, {
        fromProductId: "gogopass_monthly",
        replacementMode: "WITH_TIME_PRORATION",
      }),
    ).rejects.toMatchObject({ code: "package_mismatch" });
    expect(sdk.purchasePackage).not.toHaveBeenCalled();
  });

  it("reports a Play payment that is still clearing as pending, not as a failure", async () => {
    const { client, sdk } = setup({ platformOS: "android" });
    sdk.purchasePackage.mockRejectedValueOnce(
      Object.assign(new Error("pending"), { code: "20" }),
    );
    await client.configure({ apiKey: "goog_public", appUserId: "account-a" });

    await expect(
      client.purchase("monthly", monthlyGuard, async () => undefined),
    ).rejects.toBeInstanceOf(RevenueCatPaymentPendingError);
  });
});
