import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  filterHiddenProfileMenuItems,
  resolveCompareEnabled,
} from "@mobile/config/featureFlags";
import { profileHubMenuItems } from "@mobile/design/webDesignParity";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string): string {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("GoGoCompare unlaunched pins", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("fail-open unless the literal 0 is set", () => {
    expect(resolveCompareEnabled(undefined)).toBe(true);
    expect(resolveCompareEnabled("0")).toBe(false);
    expect(resolveCompareEnabled("1")).toBe(true);
  });

  it('eas.json > store/preview profiles pin COMPARE to "0"', () => {
    const easJson = JSON.parse(readMobileFile("eas.json")) as {
      build: Record<string, { env?: Record<string, string> }>;
    };
    for (const profile of ["preview", "closedtest", "beta", "production"]) {
      expect(easJson.build[profile].env?.EXPO_PUBLIC_ENABLE_COMPARE).toBe("0");
    }
  });

  it.each(["Dockerfile.web.railway", "Dockerfile.web.depot"])(
    "%s > hosted web builds keep Compare dark",
    (dockerfile) => {
      expect(readMobileFile(dockerfile)).toMatch(
        /^ARG EXPO_PUBLIC_ENABLE_COMPARE=0$/m,
      );
      expect(readMobileFile(dockerfile)).toContain(
        "EXPO_PUBLIC_ENABLE_COMPARE=$EXPO_PUBLIC_ENABLE_COMPARE",
      );
    },
  );

  it("profile menu includes a GoGoCompare row gated by the flag and chrome", () => {
    const item = profileHubMenuItems.find(
      (entry) => entry.label === "GoGoCompare",
    );
    expect(item?.href).toBe("/compare");
    delete process.env.EXPO_PUBLIC_ENABLE_COMPARE;
    expect(
      filterHiddenProfileMenuItems(profileHubMenuItems, {
        gogopass: "live",
        gototrack: "live",
        credit_score: "live",
        missing_order: "live",
        spend: "live",
        compare: "hidden",
      }).some((entry) => entry.href === "/compare"),
    ).toBe(false);
  });
});
