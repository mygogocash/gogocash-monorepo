import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  goLinkTargetRequiresResolution,
  resolveGoLinkMintTarget,
} from "@mobile/features/goLinkMintTarget";

/**
 * #1410 — "Shop Now" opened the Shopee homepage instead of the pasted product.
 *
 * A short link (`s.shopee.co.th/3LPkLZg1iP`) has no product identity in its
 * path, and it was what the provider was asked to mint against. #1572 fixed it
 * by carrying the redirect walk's destination back as `resolvedUrl`.
 *
 * The decision itself had no test. That matters here more than usual: #1447
 * listed this ticket under `Closes`, auto-closed it on merge, and the
 * short-link path stayed broken for another release. This suite is the guard.
 *
 * The reported URL and the resolved product below are the ones from the ticket.
 */
const REPORTED_SHORT_LINK = "https://s.shopee.co.th/3LPkLZg1iP";
const RESOLVED_PRODUCT = "https://shopee.co.th/opaanlp/33910323/46611519741";

describe("#1410 — the mint targets the resolved product, not the short link", () => {
  it("given the reported short link and its resolved product > then mints against the product", () => {
    expect(resolveGoLinkMintTarget(REPORTED_SHORT_LINK, RESOLVED_PRODUCT)).toBe(
      RESOLVED_PRODUCT,
    );
  });

  it("given a full product URL that needs no resolving > then mints against it", () => {
    const full = "https://shopee.co.th/product-i.989284521.50957026716";
    expect(resolveGoLinkMintTarget(full, full)).toBe(full);
  });

  it("given no resolved URL > then falls back to what the member pasted", () => {
    // Pure resolver fallback; the click boundary separately refuses a known
    // redirect-only host rather than opening it.
    expect(resolveGoLinkMintTarget(REPORTED_SHORT_LINK, null)).toBe(REPORTED_SHORT_LINK);
    expect(resolveGoLinkMintTarget(REPORTED_SHORT_LINK, undefined)).toBe(REPORTED_SHORT_LINK);
    expect(resolveGoLinkMintTarget(REPORTED_SHORT_LINK, "")).toBe(REPORTED_SHORT_LINK);
  });

  it("given a resolved URL that is not safe http(s) > then refuses it", () => {
    // It crosses the wire as JSON, so it is re-checked rather than trusted.
    for (const hostile of [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "not a url",
      "//shopee.co.th/product",
    ]) {
      expect(
        resolveGoLinkMintTarget(REPORTED_SHORT_LINK, hostile),
        `${hostile} must not become a mint target`,
      ).toBe(REPORTED_SHORT_LINK);
    }
  });
});

describe("#1410 — redirect-only targets require product resolution", () => {
  it("recognises the reported Shopee short host and shp.ee variants", () => {
    expect(goLinkTargetRequiresResolution(REPORTED_SHORT_LINK)).toBe(true);
    expect(goLinkTargetRequiresResolution("https://th.shp.ee/z8iq8y9i")).toBe(true);
    expect(
      goLinkTargetRequiresResolution("https://s.shopee.co.th/8KpFUUfV1s"),
    ).toBe(true);
  });

  it("does not block a resolved Shopee product URL", () => {
    expect(goLinkTargetRequiresResolution(RESOLVED_PRODUCT)).toBe(false);
  });
});

describe("#1410 — the hook still routes through this decision", () => {
  const source = fs.readFileSync(
    path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../features/useGoLinkResolution.ts",
    ),
    "utf8",
  );

  it("uses the shared resolver rather than re-deriving the target inline", () => {
    expect(source).toContain("resolveGoLinkMintTarget");
    expect(source).toContain("deeplink: clickTarget");
  });

  it("does not mint against the pasted url directly again", () => {
    // The exact shape of the original defect.
    expect(source).not.toContain("deeplink: pastedUrl");
  });
});
