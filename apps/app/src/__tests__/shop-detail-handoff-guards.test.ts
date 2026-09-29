import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readCustomerShopDetailSources } from "../test-support/customerShopDetailSource";

/*
 * UX-09-AC04 — truthful activation. Repeated taps must not start concurrent
 * duplicate handoffs, and no purchase/earned-cashback celebration may follow
 * link creation alone. Guards live in the clickout attempt flow; this pins
 * their presence so a refactor cannot silently drop one side.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const shopDetail = () =>
  fs.readFileSync(
    path.join(root, "screens/CustomerShopDetailScreen.tsx"),
    "utf8",
  );

function count(source: string, needle: string): number {
  return source.split(needle).length - 1;
}

describe("shop detail handoff guards (UX-09-AC04)", () => {
  it("refuses a second handoff while one is in flight", () => {
    const source = shopDetail();
    expect(count(source, "if (clickoutInFlightRef.current) return;")).toBeGreaterThanOrEqual(2);
    expect(count(source, "clickoutInFlightRef.current = true")).toBeGreaterThanOrEqual(1);
  });

  it("releases the in-flight flag on every settle path", () => {
    // Acquires are rare, releases must outnumber them — otherwise one failure
    // path wedges Shop Now until remount.
    const source = shopDetail();
    const releases = count(source, "clickoutInFlightRef.current = false");
    const acquires = count(source, "clickoutInFlightRef.current = true");
    expect(releases).toBeGreaterThan(acquires);
  });

  it("abandons stale clickout attempts instead of double-opening", () => {
    const source = shopDetail();
    expect(source).toContain("isStaleClickout");
    expect(source).toContain("abandonStaleClickout");
  });

  it("stages no purchase celebration on the merchant screen", () => {
    // Every module split out of the screen, so a celebration cannot hide in one.
    const source = readCustomerShopDetailSources(path.resolve(root, "..")).toLowerCase();
    expect(source).not.toContain("confetti");
    expect(source).not.toContain("celebrat");
  });
});
