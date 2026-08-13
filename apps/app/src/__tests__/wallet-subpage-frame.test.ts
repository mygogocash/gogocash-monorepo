import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * My Wallet adopts the locked sub-page layout on phone.
 *
 * It hand-rolled its own header — a 28pt caret in a bordered box with a divider rule
 * under it — inside the shell's mobile profile surface, so the page arrived with a
 * card, a shadow and a hairline the locked layout does not have.
 *
 * Unlike the four Profile pages it owns a bottom-nav tab and carries pull-to-refresh
 * plus a scroll handle, which is why the frame grew three optional props rather than
 * this page forking the layout.
 *
 * Source-read suite — the repo idiom for layout parity (see profile-subpage-frame).
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const source = fs.readFileSync(
  path.join(mobileRoot, "src/screens/CustomerWalletScreen.tsx"),
  "utf8",
);

describe("My Wallet — locked sub-page layout on phone", () => {
  it("phone > given the wallet > then it renders inside the shared frame", () => {
    expect(source).toContain('from "@mobile/components/ProfileSubPageFrame"');
    expect(source).toContain("<ProfileSubPageFrame");
  });

  it("nav > given the wallet owns a tab > then that tab stays lit", () => {
    // The frame defaults to "profile". Without this the member would stand on Wallet
    // with Profile highlighted underneath.
    expect(source).toMatch(/<ProfileSubPageFrame[\s\S]{0,400}activeRouteId="wallet"/);
  });

  it("features > given pull-to-refresh and paging > then neither is lost to the layout", () => {
    expect(source).toMatch(/<ProfileSubPageFrame[\s\S]{0,400}onRefresh=\{refreshWallet\}/);
    expect(source).toMatch(/<ProfileSubPageFrame[\s\S]{0,400}scrollRef=\{pageScrollRef\}/);
  });

  it("back row > given the wallet is reachable from the tab bar > then back is not a fixed page", () => {
    // Arriving by tapping the Wallet tab and being sent to Profile is a place the member
    // was never at. The frame's own default href is wrong here for the same reason.
    expect(source).toMatch(/<ProfileSubPageFrame[\s\S]{0,400}onBackPress=/);
  });

  it("header > given the frame supplies the back row > then the hand-rolled one is gone", () => {
    expect(source).not.toContain("function WalletHeader");
    expect(source).not.toContain("<WalletHeader");
    // ...and its styles with it, or the next reader inherits a dead divider rule.
    expect(source).not.toContain("walletHeader:");
    expect(source).not.toContain("walletHeaderTitle:");
    expect(source).not.toContain("backButton:");
    expect(source).not.toContain("backButtonHovered:");
  });

  it("desktop > given this slice is phone-only > then the desktop shell path survives", () => {
    // Desktop keeps the persistent rail via showProfileRail; the frame does not pass it,
    // so desktop must NOT go through the frame.
    expect(source).toContain("<AccountPageShell");
    expect(source).toContain("showProfileRail");
    expect(source).toMatch(/isDesktop/);
  });
});
