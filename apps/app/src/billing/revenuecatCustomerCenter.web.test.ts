import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { createRevenueCatCustomerCenterClient } from "./revenuecatCustomerCenter.web";
import { RevenueCatCustomerCenterError } from "./revenuecatCustomerCenter.types";

describe("web RevenueCat Customer Center client", () => {
  it("reports the Customer Center as unsupported", () => {
    const client = createRevenueCatCustomerCenterClient();
    expect(client.supportsCustomerCenter).toBe(false);
  });

  it("given presentCustomerCenter on web > then rejects with unsupported_platform", async () => {
    const client = createRevenueCatCustomerCenterClient();
    await expect(client.presentCustomerCenter()).rejects.toMatchObject({
      code: "unsupported_platform",
      name: "RevenueCatCustomerCenterError",
    });
    await expect(client.presentCustomerCenter()).rejects.toBeInstanceOf(
      RevenueCatCustomerCenterError,
    );
  });

  it("never references react-native-purchases-ui, so the web bundle stays clean", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const webSource = readFileSync(
      resolve(here, "revenuecatCustomerCenter.web.ts"),
      "utf8",
    );
    const facadeSource = readFileSync(
      resolve(here, "revenuecatCustomerCenter.ts"),
      "utf8",
    );
    expect(webSource).not.toContain("react-native-purchases-ui");
    expect(facadeSource).not.toContain("react-native-purchases-ui");
    expect(facadeSource).toContain("./revenuecatCustomerCenter.web");
  });
});
