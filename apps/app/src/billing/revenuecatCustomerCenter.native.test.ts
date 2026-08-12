import { describe, expect, it, vi } from "vitest";

import { createRevenueCatCustomerCenterClient } from "./revenuecatCustomerCenter.native";

describe("native RevenueCat Customer Center client", () => {
  it("reports the Customer Center as supported", () => {
    const client = createRevenueCatCustomerCenterClient(async () => ({
      presentCustomerCenter: vi.fn(async () => undefined),
    }));
    expect(client.supportsCustomerCenter).toBe(true);
  });

  it("given presentCustomerCenter > then loads the UI module lazily and delegates", async () => {
    const presentCustomerCenter = vi.fn(async () => undefined);
    const loadUi = vi.fn(async () => ({ presentCustomerCenter }));
    const client = createRevenueCatCustomerCenterClient(loadUi);

    expect(loadUi).not.toHaveBeenCalled();
    await client.presentCustomerCenter();

    expect(loadUi).toHaveBeenCalledTimes(1);
    expect(presentCustomerCenter).toHaveBeenCalledTimes(1);
  });

  it("given the UI module fails to present > then rejects with present_failed and keeps the cause", async () => {
    const failure = new Error("native bridge unavailable");
    const client = createRevenueCatCustomerCenterClient(async () => ({
      presentCustomerCenter: vi.fn(async () => {
        throw failure;
      }),
    }));

    await expect(client.presentCustomerCenter()).rejects.toMatchObject({
      cause: failure,
      code: "present_failed",
      name: "RevenueCatCustomerCenterError",
    });
  });

  it("given the UI module fails to load > then rejects with present_failed", async () => {
    const client = createRevenueCatCustomerCenterClient(async () => {
      throw new Error("module resolution failed");
    });

    await expect(client.presentCustomerCenter()).rejects.toMatchObject({
      code: "present_failed",
    });
  });
});
