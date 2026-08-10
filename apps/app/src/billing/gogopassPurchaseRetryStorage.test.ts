import { describe, expect, it, vi } from "vitest";

import {
  createGoGoPassPurchaseRetryStore,
  type GoGoPassPurchaseRetryStorageDriver,
} from "./gogopassPurchaseRetryStorage";

const ATTEMPT_ID = "11111111-1111-4111-8111-111111111111";

function memoryDriver(): GoGoPassPurchaseRetryStorageDriver & {
  values: Map<string, string>;
} {
  const values = new Map<string, string>();
  return {
    values,
    getItem: vi.fn(async (key) => values.get(key) ?? null),
    removeItem: vi.fn(async (key) => {
      values.delete(key);
    }),
    setItem: vi.fn(async (key, value) => {
      values.set(key, value);
    }),
  };
}

describe("GoGoPass cancelled-purchase retry storage", () => {
  it("survives controller recreation while remaining account scoped", async () => {
    const driver = memoryDriver();
    const accountA = createGoGoPassPurchaseRetryStore("account-a", {
      driver,
      now: () => Date.parse("2026-08-10T00:00:00.000Z"),
    });
    const accountB = createGoGoPassPurchaseRetryStore("account-b", {
      driver,
      now: () => Date.parse("2026-08-10T00:00:00.000Z"),
    });

    await accountA!.save(ATTEMPT_ID);

    await expect(accountA!.read()).resolves.toBe(ATTEMPT_ID);
    await expect(accountB!.read()).resolves.toBeNull();
  });

  it("discards a retry marker after the server reconciliation window", async () => {
    const driver = memoryDriver();
    const writer = createGoGoPassPurchaseRetryStore("account-a", {
      driver,
      now: () => Date.parse("2026-08-10T00:00:00.000Z"),
    });
    await writer!.save(ATTEMPT_ID);
    const expiredReader = createGoGoPassPurchaseRetryStore("account-a", {
      driver,
      now: () => Date.parse("2026-08-13T00:00:00.001Z"),
    });

    await expect(expiredReader!.read()).resolves.toBeNull();
    expect(driver.removeItem).toHaveBeenCalledOnce();
  });

  it("rejects malformed attempt identities before persistence", async () => {
    const store = createGoGoPassPurchaseRetryStore("account-a", {
      driver: memoryDriver(),
      now: () => Date.parse("2026-08-10T00:00:00.000Z"),
    });

    await expect(store!.save("not-a-uuid")).rejects.toThrow("valid UUID");
  });
});
