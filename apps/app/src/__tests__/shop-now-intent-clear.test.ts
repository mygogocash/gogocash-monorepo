import { describe, expect, it, beforeEach } from "vitest";

import {
  clearPendingShopNowIntent,
  consumePendingShopNowIntent,
  peekPendingShopNowIntent,
  resetPendingShopNowIntentForTests,
  setPendingShopNowIntent,
} from "@mobile/auth/shopNowIntent";

/**
 * UX-10-AC06 — switching account / signing out clears user-scoped cached
 * intent. A pending Shop Now must never survive into the next account's
 * session and resume minting there.
 */
describe("pending shop intent clearing (UX-10-AC06)", () => {
  beforeEach(() => {
    resetPendingShopNowIntentForTests();
  });

  it("clearing drops the intent so a later consume finds nothing", () => {
    setPendingShopNowIntent("shop-a", { couponId: "coupon-339" });
    expect(peekPendingShopNowIntent("shop-a")).not.toBeNull();

    clearPendingShopNowIntent();

    expect(peekPendingShopNowIntent("shop-a")).toBeNull();
    expect(consumePendingShopNowIntent("shop-a")).toBe(false);
  });

  it("clearing is safe with no intent stored", () => {
    expect(() => clearPendingShopNowIntent()).not.toThrow();
    expect(consumePendingShopNowIntent("shop-a")).toBe(false);
  });

  it("logout tears the intent down with the session", () => {
    // Source coupling: the shared logout hook must clear the intent —
    // otherwise the next account on a shared handset inherits it.
    const { readFileSync } = require("node:fs") as typeof import("node:fs");
    const { resolve, dirname } = require("node:path") as typeof import("node:path");
    const { fileURLToPath } = require("node:url") as typeof import("node:url");
    const logoutSource = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../auth/useMobileLogout.ts",
      ),
      "utf8",
    );
    expect(logoutSource).toContain("clearPendingShopNowIntent");
  });
});
