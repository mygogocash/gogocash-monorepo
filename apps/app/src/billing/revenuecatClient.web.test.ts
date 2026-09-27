import { describe, expect, it, vi } from "vitest";

import { createRevenueCatPlatformClient } from "./revenuecatClient.web";

function setup() {
  const monthly = {
    identifier: "$rc_monthly",
    webBillingProduct: {
      currentPrice: {
        amountMicros: 49_000_000,
        currency: "THB",
        formattedPrice: "฿49.00",
      },
      identifier: "gogopass_monthly",
    },
  };
  const annual = {
    identifier: "$rc_annual",
    webBillingProduct: {
      currentPrice: {
        amountMicros: 490_000_000,
        currency: "THB",
        formattedPrice: "฿490.00",
      },
      identifier: "gogopass_annual",
    },
  };
  const purchases = {
    changeUser: vi.fn(async () => undefined),
    getOfferings: vi.fn(async () => ({ current: { annual, monthly } })),
    purchase: vi.fn(async () => ({})),
  };
  const configure = vi.fn(() => purchases);
  return {
    annual,
    client: createRevenueCatPlatformClient(async () => ({ configure })),
    configure,
    monthly,
    purchases,
  };
}

describe("web RevenueCat client", () => {
  it("configures once and changes the identified customer", async () => {
    const { client, configure, purchases } = setup();

    await client.configure({ apiKey: "rcb_public", appUserId: "account-a" });
    await client.configure({ apiKey: "rcb_public", appUserId: "account-a" });
    await client.configure({ apiKey: "rcb_public", appUserId: "account-b" });

    expect(configure).toHaveBeenCalledOnce();
    expect(configure).toHaveBeenCalledWith({
      apiKey: "rcb_public",
      appUserId: "account-a",
    });
    expect(purchases.changeUser).toHaveBeenCalledWith("account-b");
  });

  it.each([
    ["monthly", "monthly"],
    ["annual", "annual"],
  ] as const)(
    "purchases the current %s web package",
    async (period, packageName) => {
      const { annual, client, monthly, purchases } = setup();
      await client.configure({ apiKey: "rcb_public", appUserId: "account-a" });

      await client.purchase(
        period,
        {
          allowedProductIds: ["gogopass_monthly", "gogopass_annual"],
          expectedAppUserId: "account-a",
          expectedCurrencyCode: "THB",
        },
        async () => undefined,
      );

      expect(purchases.purchase).toHaveBeenCalledWith({
        rcPackage: packageName === "annual" ? annual : monthly,
      });
    },
  );

  it("crosses the server purchase fence only after validating the web offering", async () => {
    const { client, purchases } = setup();
    const beginPurchase = vi.fn(async () => undefined);
    await client.configure({ apiKey: "rcb_public", appUserId: "account-a" });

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
    expect(purchases.getOfferings.mock.invocationCallOrder[0]).toBeLessThan(
      beginPurchase.mock.invocationCallOrder[0]!,
    );
    expect(beginPurchase.mock.invocationCallOrder[0]).toBeLessThan(
      purchases.purchase.mock.invocationCallOrder[0]!,
    );
  });

  it("does not cross the server purchase fence when web offerings fail", async () => {
    const { client, purchases } = setup();
    const beginPurchase = vi.fn(async () => undefined);
    purchases.getOfferings.mockRejectedValueOnce(
      new Error("offerings offline"),
    );
    await client.configure({ apiKey: "rcb_public", appUserId: "account-a" });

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
    expect(purchases.purchase).not.toHaveBeenCalled();
  });

  it("does not expose restore on web", () => {
    const { client } = setup();

    expect(client.supportsRestore).toBe(false);
    expect(client.restore).toBeUndefined();
  });

  it("does not overlap two web purchases", async () => {
    let finishPurchase!: () => void;
    const { client, purchases } = setup();
    purchases.purchase.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishPurchase = () => resolve({});
        }),
    );
    await client.configure({ apiKey: "rcb_public", appUserId: "account-a" });
    const guard = {
      allowedProductIds: ["gogopass_monthly"],
      expectedAppUserId: "account-a",
      expectedCurrencyCode: "THB",
    };

    const first = client.purchase("monthly", guard, async () => undefined);
    await vi.waitFor(() => expect(purchases.purchase).toHaveBeenCalledOnce());
    await expect(
      client.purchase("monthly", guard, async () => undefined),
    ).rejects.toMatchObject({
      code: "operation_in_progress",
    });
    await expect(
      client.configure({ apiKey: "rcb_public", appUserId: "account-b" }),
    ).rejects.toMatchObject({ code: "operation_in_progress" });
    expect(purchases.changeUser).not.toHaveBeenCalled();

    finishPurchase();
    await expect(first).resolves.toBeUndefined();
  });

  it.each([
    ["product id", { identifier: "another_product" }, {}],
    ["currency", {}, { currency: "USD" }],
    ["price (free)", {}, { amountMicros: 0 }],
  ] as const)(
    "fails closed before charge when the web %s mismatches",
    async (_label, productPatch, pricePatch) => {
      const { client, monthly, purchases } = setup();
      purchases.getOfferings.mockResolvedValueOnce({
        current: {
          monthly: {
            ...monthly,
            webBillingProduct: {
              ...monthly.webBillingProduct,
              ...productPatch,
              currentPrice: {
                ...monthly.webBillingProduct.currentPrice,
                ...pricePatch,
              },
            },
          },
        },
      } as never);
      await client.configure({ apiKey: "rcb_public", appUserId: "account-a" });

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
      expect(purchases.purchase).not.toHaveBeenCalled();
    },
  );

  it("charges the store's own price: a repriced THB product still reaches checkout (no literal)", async () => {
    const { client, monthly, purchases } = setup();
    const repriced = {
      ...monthly,
      webBillingProduct: {
        ...monthly.webBillingProduct,
        currentPrice: {
          ...monthly.webBillingProduct.currentPrice,
          amountMicros: 59_000_000,
          formattedPrice: "฿59.00",
        },
      },
    };
    purchases.getOfferings.mockResolvedValueOnce({ current: { monthly: repriced } } as never);
    await client.configure({ apiKey: "rcb_public", appUserId: "account-a" });

    await client.purchase(
      "monthly",
      {
        allowedProductIds: ["gogopass_monthly"],
        expectedAppUserId: "account-a",
        expectedCurrencyCode: "THB",
      },
      async () => undefined,
    );
    expect(purchases.purchase).toHaveBeenCalledTimes(1);
  });

  it("fails closed when the configured web identity differs from the purchase guard", async () => {
    const { client, purchases } = setup();
    await client.configure({ apiKey: "rcb_public", appUserId: "account-b" });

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
    expect(purchases.getOfferings).not.toHaveBeenCalled();
    expect(purchases.purchase).not.toHaveBeenCalled();
  });

  it("retries cleanly when web SDK configuration throws", async () => {
    const { client, configure } = setup();
    configure.mockImplementationOnce(() => {
      throw new Error("web configure failed");
    });

    await expect(
      client.configure({ apiKey: "rcb_public", appUserId: "account-a" }),
    ).rejects.toThrow("web configure failed");
    await expect(
      client.configure({ apiKey: "rcb_public", appUserId: "account-a" }),
    ).resolves.toBeUndefined();

    expect(configure).toHaveBeenCalledTimes(2);
  });
});

describe("web RevenueCat client > plan change", () => {
  it("leaves period changes to the Web Billing manage page", async () => {
    const { client, purchases } = setup();
    await client.configure({ apiKey: "rcb_public", appUserId: "account-a" });
    const beginPurchase = vi.fn(async () => undefined);

    expect(client.supportsPlanChange).toBe(false);
    await expect(
      client.purchase(
        "annual",
        {
          allowedProductIds: ["gogopass_monthly", "gogopass_annual"],
          expectedAppUserId: "account-a",
          expectedCurrencyCode: "THB",
        },
        beginPurchase,
        { fromProductId: "gogopass_monthly", replacementMode: "WITH_TIME_PRORATION" },
      ),
    ).rejects.toMatchObject({ code: "plan_change_unsupported" });
    expect(beginPurchase).not.toHaveBeenCalled();
    expect(purchases.purchase).not.toHaveBeenCalled();
  });
});
