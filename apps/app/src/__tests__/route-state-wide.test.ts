import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Full-bleed zero states: the wallet and referral-invite empty boxes float as
 * narrow 430pt tiles on wide layouts. Opt-in `wide` drops the cap so they
 * span their section — every other caller keeps the compact card.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

describe("route-state wide zero states", () => {
  it("the shared card offers a wide variant without changing the default", () => {
    const source = read("components/CustomerRouteState.tsx");
    expect(source).toContain("cardWide");
    expect(source).toMatch(/maxWidth: "100%"/);
    expect(source).toMatch(/wide = false/);
  });

  it("wallet and referral zero-states take it, no-results does not", () => {
    const wallet = read("screens/CustomerWalletScreen.tsx");
    const referral = read("screens/CustomerReferralScreen.tsx");
    // Zero (genuinely nothing yet) spans; no-results keeps the compact card.
    expect(wallet).toMatch(/reason="zero"[\s\S]*?wide/);
    expect(referral).toMatch(/reason="zero"[\s\S]*?wide/);
    expect(wallet).not.toMatch(/reason="no-results"[\s\S]{0,200}?wide/);
  });
});
