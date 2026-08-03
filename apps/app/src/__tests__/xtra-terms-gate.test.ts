import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { mintFailureKind, isRetryableMintFailure } from "@mobile/features/mintFailureKind";

const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(resolve(srcRoot, rel), "utf8");

const SHOP_DETAIL = "screens/CustomerShopDetailScreen.tsx";

/** The `registerXtraClick({ … })` argument object as written in the screen. */
function xtraClickCall(source: string): string {
  const start = source.indexOf("registerXtraClick({");
  expect(start, "Shop Detail no longer calls registerXtraClick").toBeGreaterThan(
    -1,
  );
  // Up to the closing `})` of the call — enough to cover the argument object
  // and the `.then` that follows it.
  const tail = source.slice(start);
  return tail.slice(0, tail.indexOf("setRedirecting(true)"));
}

/*
 * #1390 — Involve Xtra was the one Shop Detail branch still dead-ending a 428.
 *
 * `registerXtraClick` had no `onFallback`, so its bare catch discarded the
 * ApiError and the screen reported a hardcoded `network_error`. That classes
 * `transient`, which is RETRYABLE — so the member behind a Terms gate was shown
 * "Trying again usually works" above a Try again button that re-fired the same
 * 428 forever, and the consent wall #1402 built never rendered because
 * `ShopRedirectOverlay` gates it on `failureKind === "consent"`.
 */
describe("Involve Xtra terms gate (#1390)", () => {
  it("Xtra click-out > given a mint fallback > then the screen reports the cause registerXtraClick named", () => {
    expect(
      xtraClickCall(read(SHOP_DETAIL)),
      "the Xtra branch must pass onFallback, or a 428 arrives as an unclassified null",
    ).toContain("onFallback");
  });

  it("Xtra click-out > given registerXtraClick named a cause > then the screen does not overwrite it with network_error", () => {
    const call = xtraClickCall(read(SHOP_DETAIL));
    const reportsNetworkError = /reportMintFallback\("network_error"\)/.test(call);
    if (!reportsNetworkError) return;
    /*
     * Keeping the `network_error` floor is fine — `registerXtraClick` still
     * returns null without reporting for a missing id or an unusable deeplink,
     * and the member deserves a wall either way. It just must not fire when the
     * fallback already named a real cause, because `reportMintFallback` calls
     * `setFailureKind` and the last writer wins: an unconditional
     * `network_error` would relabel a consent gate as transient all over again.
     */
    expect(
      call,
      "network_error must be conditional on nothing having been reported yet",
    ).toMatch(/if\s*\(!\w+\)\s*\{?\s*reportMintFallback\("network_error"\)/);
  });

  /*
   * The classification these tests protect. Pinned here rather than assumed, so
   * that a future edit to mintFailureKind cannot quietly restore the retry loop
   * without failing a test that explains what it costs.
   */
  it("Xtra click-out > given a 428 > then the kind is consent and no retry is offered", () => {
    expect(mintFailureKind("terms_required", 428)).toBe("consent");
    expect(isRetryableMintFailure("terms_required", 428)).toBe(false);
  });

  it("Xtra click-out > given the old misclassification > then network_error would have been retryable", () => {
    // Documents the defect: this is what the member used to get.
    expect(mintFailureKind("network_error")).toBe("transient");
    expect(isRetryableMintFailure("network_error")).toBe(true);
  });
});
