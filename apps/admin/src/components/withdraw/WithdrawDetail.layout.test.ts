import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const dir = dirname(fileURLToPath(import.meta.url));
const detailSource = readFileSync(resolve(dir, "WithdrawDetail.tsx"), "utf8");
const gridSource = readFileSync(
  resolve(dir, "WithdrawDetailLazyGrids.tsx"),
  "utf8",
);

describe("WithdrawDetail money grid layout", () => {
  it("stays a swipe table at every width — not cards", () => {
    expect(detailSource).not.toContain("useAdminCardList");
    expect(detailSource).not.toContain("AdminListCard");
    expect(gridSource).not.toContain("useAdminCardList");
    expect(gridSource).not.toContain("AdminListCard");
    expect(gridSource).toContain("DataGrid");
    expect(gridSource).toContain("ADMIN_TABLE_SCROLL_CLASS");
  });

  it("renders Withdrawal Methods through the same DataGrid as Withdraw Transactions", () => {
    expect(detailSource).toContain("columnWithdrawMethods");
    expect(detailSource).toContain("rowsDataWithdrawMethods");
    expect(detailSource).toMatch(
      /Withdrawal Methods[\s\S]*WithdrawDetailDataGrid[\s\S]*columnWithdrawMethods/,
    );
    expect(detailSource).not.toMatch(
      /Withdrawal Methods[\s\S]*Account \{idx \+ 1\}/,
    );
  });

  it("renders Tracking links through the same DataGrid as All Conversions", () => {
    expect(detailSource).toContain("columnTrackingLinks");
    expect(detailSource).toContain("rowsDataTrackingLinks");
    expect(detailSource).toMatch(
      /Tracking links from offers[\s\S]*WithdrawDetailDataGrid[\s\S]*columnTrackingLinks/,
    );
    expect(detailSource).not.toMatch(
      /Tracking links from offers[\s\S]*TableHeader[\s\S]*Tracking link/,
    );
  });
});
