import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isUserProfileResponse } from "@mobile/api/profileTypes";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const missingOrdersSource = fs.readFileSync(
  path.join(mobileRoot, "src/screens/CustomerMissingOrdersScreen.tsx"),
  "utf8",
);

describe("Missing Orders store catalog (#1011, #1093)", () => {
  it("uses the claim-brand list, not home brandCatalog page-1 or directory browse", () => {
    // #1011 killed the 20-row home catalog. #1093 kills directory browse too:
    // browse lists Active brands only, and its public branch has no sort, so its
    // 80-row page 1 is an arbitrary slice — that is how Shopee/Lazada vanished.
    expect(missingOrdersSource).toContain("useClaimBrandOptions");
    expect(missingOrdersSource).not.toContain('resourceId: "brandCatalog"');
    expect(missingOrdersSource).not.toContain("useDirectoryOfferBrowse");
  });

  it("filters brands locally so typing never costs a request per keystroke", () => {
    expect(missingOrdersSource).toContain("filteredShopOptions");
    expect(missingOrdersSource).toContain("toLowerCase().includes(needle)");
    expect(missingOrdersSource).toContain("<TextInput");
  });

  it("keeps a non-live brand selectable but labels it", () => {
    expect(missingOrdersSource).toContain('tc("No longer live")');
    // No liveness filter anywhere in the option pipeline.
    expect(missingOrdersSource).not.toMatch(/filter\([^)]*\.live\b/);
  });
});

describe("Missing Orders profile user id (#1012)", () => {
  it("isUserProfileResponse > given GET /user/profile shape > then exposes _id", () => {
    expect(
      isUserProfileResponse({
        _id: "507f1f77bcf86cd799439011",
        provider: "phone",
      }),
    ).toBe(true);
  });

  it("screen resolves User ID from profile._id via isUserProfileResponse", () => {
    expect(missingOrdersSource).toContain("isUserProfileResponse");
    expect(missingOrdersSource).toContain("._id");
    // Do not gate display/submit on bare `.id` from the profile resource.
    expect(missingOrdersSource).not.toMatch(
      /"id" in profileResource\.data/,
    );
  });
});
