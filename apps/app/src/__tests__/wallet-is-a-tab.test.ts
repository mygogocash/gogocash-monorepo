import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Every dock destination is a tab. Wallet was the one root-stack screen among
 * them, so a dock tap pushed it as a card (its own dock riding along), and the
 * tap back to Home rebuilt the whole (tabs) group: Home lost its scroll and
 * flashed its loading skeleton, and Wallet re-ran its sign-in check on every
 * visit. As a tab it swaps like Home, Quest and Profile — one dock held still,
 * every scene kept mounted. The URL is unchanged (`(tabs)` is a group), and the
 * `/wallet/*` sub-pages stay on the root stack above the tabs.
 */

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../app");
const read = (file: string) => fs.readFileSync(path.join(appDir, file), "utf8");

describe("Wallet is a tab", () => {
  it("the route lives in the tab group and still guards itself", () => {
    expect(fs.existsSync(path.join(appDir, "(tabs)/wallet.tsx"))).toBe(true);
    expect(fs.existsSync(path.join(appDir, "wallet.tsx"))).toBe(false);
    const route = read("(tabs)/wallet.tsx");
    expect(route).toContain("useAuthGuardSession");
    expect(route).toContain("buildProtectedLoginRedirect");
    expect(route).toContain("<Redirect");
  });

  it("the tab navigator declares it beside Home, Quest and Profile", () => {
    const tabs = read("(tabs)/_layout.tsx");
    expect(tabs).toMatch(/<Tabs\.Screen name="wallet"/);
  });

  it("the root stack no longer declares its own wallet screen", () => {
    expect(read("_layout.tsx")).not.toContain('<Stack.Screen name="wallet"');
  });

  it("the /wallet sub-pages stay on the root stack", () => {
    for (const page of ["coupons", "support", "transactions", "updates"]) {
      expect(fs.existsSync(path.join(appDir, `wallet/${page}.tsx`))).toBe(true);
    }
  });
});
