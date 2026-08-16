import { describe, expect, it, vi } from "vitest";

import { createRevenueCatPlatformClient } from "./revenuecatClient.native";

function setup({
  preferredUILocale,
}: { preferredUILocale?: string | null } = {}) {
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
    ),
    monthly,
    sdk,
  };
}

describe("native RevenueCat client", () => {
  /*
   * #1867 — the hosted paywall is rendered by RevenueCat, not by us, so it does
   * NOT read the in-app language picker. A member who set the app to Thai on an
   * English-locale phone saw an English paywall: the one screen in the app that
   * asks for money was the one screen that ignored their language choice.
   *
   * `preferredUILocaleOverride` is a CONFIGURE-TIME option (it maps to the
   * native `preferredLocale` argument) and the SDK's runtime-configuration
   * surface covers login/logout, subscriber attributes and logging only — there
   * is no runtime locale setter to fall back on. So it has to be right on the
   * first configure call, which is what these three tests hold.
   */
  it("passes the in-app locale to the SDK so the hosted paywall matches the language picker", async () => {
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
          expectedPrice: period === "annual" ? 490 : 49,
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
        expectedPrice: 49,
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
          expectedPrice: 49,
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
        expectedPrice: 49,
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
          expectedPrice: 49,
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
    ["price", { product: { price: 48.99 } }],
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
            expectedPrice: 49,
          },
          async () => undefined,
        ),
      ).rejects.toMatchObject({ code: "package_mismatch" });
      expect(sdk.purchasePackage).not.toHaveBeenCalled();
    },
  );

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
          expectedPrice: 49,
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
