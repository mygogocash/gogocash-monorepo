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
});
