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

describe("Missing Orders store catalog (#1011)", () => {
  it("uses directory offer browse instead of home brandCatalog page-1", () => {
    expect(missingOrdersSource).toContain("useDirectoryOfferBrowse");
    expect(missingOrdersSource).not.toContain('resourceId: "brandCatalog"');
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
