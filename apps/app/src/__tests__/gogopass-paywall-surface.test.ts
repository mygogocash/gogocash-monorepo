import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");

const MEMBERSHIP_DIR = "screens/v2/membership";
const membership = read(`${MEMBERSHIP_DIR}/MembershipV2Screen.tsx`);
const membershipSources = readdirSync(resolve(root, MEMBERSHIP_DIR))
  .filter((file) => /\.(ts|tsx)$/.test(file))
  .map((file) => ({ file, source: read(`${MEMBERSHIP_DIR}/${file}`) }));
const settings = read("screens/CustomerAccountSettingsScreen.tsx");
const appPackage = JSON.parse(read("../package.json"));

/**
 * GoGoPass paywall + Customer Center surfaces (#1665).
 *
 * The RevenueCat paywall is display-only: purchases must keep flowing through
 * the server-coordinated controller (permits, identity/price assertions,
 * reconciliation). These source signals pin that wiring so a refactor cannot
 * quietly hand purchasing back to the SDK.
 */
describe("GoGoPass paywall surface (#1665)", () => {
  it("membership screen never imports the native RevenueCat UI package", () => {
    for (const { file, source } of membershipSources) {
      expect(source, file).not.toContain("react-native-purchases-ui");
    }
  });

  it("purchases, restores and management run the app's own billing flow", () => {
    expect(membership).toContain("useGoGoPassPurchase");
    expect(membership).toContain("billing.purchaseWithOutcome(");
    expect(membership).toContain("billing.restore()");
    expect(membership).toContain("billing.manageSubscription()");
    // The offering reader is display-only: it never buys, configures or logs in.
    for (const { file, source } of membershipSources) {
      expect(source, file).not.toMatch(/purchasePackage\(|\.purchase\(\{|\.configure\(|logIn\(/);
    }
  });

  it("prepares the store SDK through the controller before reading prices", () => {
    expect(membership).toContain("prepare: billing.preparePaywall");
    expect(read(`${MEMBERSHIP_DIR}/useMembershipOffering.ts`)).toContain(
      "await prepareRef.current()",
    );
  });

  it("retired the branded checkout and its hard-coded prices (brief section 10, B1)", () => {
    for (const retired of [
      "billing/GoGoPassBrandedCheckout.tsx",
      "billing/GoGoPassPaywall.tsx",
      "billing/GoGoPassPaywall.native.tsx",
      "screens/CustomerMembershipScreen.tsx",
    ]) {
      expect(existsSync(resolve(root, retired)), retired).toBe(false);
    }
    expect(read("../app/membership.tsx")).toContain("MembershipV2Screen");
  });

  it("the paywall UI package stays version-locked to the purchases SDK", () => {
    expect(appPackage.dependencies["react-native-purchases-ui"]).toBe(
      appPackage.dependencies["react-native-purchases"],
    );
  });
});

describe("Customer Center settings surface (#1665)", () => {
  it("account settings reach the Customer Center only on supporting platforms", () => {
    expect(settings).toContain("ManageSubscriptionRow");
    expect(settings).toContain("supportsCustomerCenter");
    expect(settings).toContain("manageSubscription");
  });

  it("the settings screen never imports the native UI package directly", () => {
    expect(settings).not.toContain("react-native-purchases-ui");
  });
});
