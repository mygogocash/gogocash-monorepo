import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { scannableAnalyticsPayload } from "../test-support/analyticsPayloadScan";

/*
 * #1847 — this helper exists to remove a flake, and the danger with removing a
 * flake is removing the guard along with it. These cases pin that the guard
 * still catches what it was written to catch, and that the helper fails loudly
 * rather than quietly narrowing if the payload shape drifts.
 *
 * The fixture mirrors a real `brand_detail_opened` payload observed on
 * 2026-08-15: base context from the bus plus the event's own fields.
 */
function payload(extra: Record<string, unknown> = {}) {
  return {
    platform: "web",
    app_version: "1.0.0",
    env: "staging",
    login_state: "guest",
    session_id: "s_msttjwd6_tk0isyzgdxb",
    analytics_session_id: "s_msttjwd6_tk0isyzgdxb",
    journey_id: "j_msttjwdu_fc3cezufnuf",
    schema_version: 1,
    brand_id: "offer-shopee",
    source_section: "xtra",
    ...extra,
  };
}

describe("scannableAnalyticsPayload (#1847)", () => {
  it("drops the generated ids so a digit run inside one cannot fail the guard", () => {
    // The exact shape that reddened CI: 9988 inside a random session id.
    const scanned = scannableAnalyticsPayload(
      payload({
        session_id: "s_mstsqmf5_v9988385z7",
        analytics_session_id: "s_mstsqmf5_v9988385z7",
      }),
    );

    expect(scanned).not.toContain("9988");
    expect(scanned).not.toContain("session_id");
  });

  /*
   * THE LOAD-BEARING CASE. If this ever passes, the fix for #1847 has turned
   * the guard into decoration: a real shop-id leak would go unreported.
   */
  it("still catches the leak the guard exists for", () => {
    const leaked = scannableAnalyticsPayload(payload({ xtra_shop_id: "9988" }));

    expect(leaked).toContain("9988");
  });

  it("keeps scanning the fields a leak would realistically land in", () => {
    const scanned = scannableAnalyticsPayload(payload());

    expect(scanned).toContain("brand_id");
    expect(scanned).toContain("source_section");
    expect(scanned).toContain("offer-shopee");
  });

  it("fails when the bus renames its id fields, instead of silently redacting nothing", () => {
    expect(() =>
      scannableAnalyticsPayload({
        brand_id: "offer-shopee",
        // renamed: the helper's field list no longer matches reality
        sessionId: "s_mstsqmf5_v9988385z7",
      }),
    ).toThrow(/field names have changed/);
  });

  it("fails when a NEW generated id appears, instead of reopening the lottery", () => {
    expect(() =>
      scannableAnalyticsPayload(payload({ trace_id: "t_msttjwd6_abc123def" })),
    ).toThrow(/looks like a generated id/);
  });

  it("rejects a payload that was never captured", () => {
    expect(() => scannableAnalyticsPayload(undefined)).toThrow(
      /was not captured/,
    );
  });

  /*
   * #2205 — the render suite was switched to this helper in #1847; the unit
   * file kept JSON.stringify-ing the whole payload, so a random journey_id
   * containing "9988" still reddened the coverage run. Pin the leftover.
   */
  it("the brand_detail_opened unit guard uses the redacting scan (#2205)", () => {
    const source = readFileSync(
      resolve(__dirname, "./brand-detail-opened-analytics.test.ts"),
      "utf8",
    );
    expect(source).toContain("scannableAnalyticsPayload");
    expect(source).not.toMatch(
      /JSON\.stringify\(\s*posthog\.mock\.calls\[0\]\[1\]\s*\)/,
    );
  });
});
