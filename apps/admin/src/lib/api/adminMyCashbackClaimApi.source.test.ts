import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("admin MyCashback claim API", () => {
  it("posts only the admin claim routes", () => {
    const api = readFileSync(
      path.join(__dirname, "adminMyCashbackClaimApi.ts"),
      "utf8",
    );
    expect(api).toContain("/admin/mycashback-claim/request");
    expect(api).toContain("/admin/mycashback-claim/verify");
    expect(api).not.toContain("/user/mycashback/claim");
    const page = readFileSync(
      path.join(__dirname, "../../components/withdraw/WithdrawDetail.tsx"),
      "utf8",
    );
    expect(page).toContain("AdminMyCashbackLinkCard");
    expect(page).not.toContain("/user/mycashback/claim");
  });
});
