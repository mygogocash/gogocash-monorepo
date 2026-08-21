import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const dailyTables = [
  "src/components/user/UsersTable.tsx",
  "src/components/withdraw/WithdrawTable.tsx",
  "src/components/withdraw/WithdrawDetailLazyGrids.tsx",
  "src/components/offer/OffersTable.tsx",
  "src/components/conversion/ConversionTable.tsx",
  "src/components/conversion/CreatedConversionTable.tsx",
  "src/components/missing-orders/MissingOrdersManagement.tsx",
  "src/components/coupon/CouponTable.tsx",
  "src/components/ecommerce/StatisticsChart.tsx",
] as const;

describe("daily admin tables", () => {
  it("given the screens staff open on a phone > then each wide list uses the shared sideways scroller", () => {
    for (const rel of dailyTables) {
      const source = readFileSync(resolve(process.cwd(), rel), "utf8");
      expect(source, rel).toContain("ADMIN_TABLE_SCROLL_CLASS");
    }
  });
});
