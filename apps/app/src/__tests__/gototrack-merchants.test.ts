import {
  findGoGoTrackMerchant,
  mapGoGoTrackMerchants,
} from "@mobile/gototrack/useGoGoTrackMerchants";
import { describe, expect, it } from "vitest";

describe("GoGoTrack merchant catalog", () => {
  it("maps backend merchant rows into app-facing catalog entries", () => {
    // offer_id / network_merchant_id are deliberately absent here: the
    // server's PublicMerchant projection stopped sending them (see
    // apps/api/src/gototrack/public-merchant.ts), so the mapper no longer
    // parses them and GoGoTrackMerchant no longer carries the fields.
    const merchants = mapGoGoTrackMerchants([
      {
        affiliate_network: "involve",
        android_packages: ["com.shopee.th"],
        domains: ["shopee.co.th"],
        enabled: true,
        merchant_id: "shopee",
        merchant_name: "Shopee",
      },
    ]);

    expect(merchants).toEqual([
      {
        affiliateNetwork: "involve",
        androidPackages: ["com.shopee.th"],
        domains: ["shopee.co.th"],
        enabled: true,
        id: "shopee",
        name: "Shopee",
      },
    ]);
  });

  it("finds merchants by backend id or display-name slug", () => {
    const merchants = mapGoGoTrackMerchants({
      merchants: [
        {
          androidPackages: ["com.grocery.galaxy"],
          enabled: true,
          merchantId: "merchant-grocery-galaxy",
          merchantName: "Grocery Galaxy",
        },
      ],
    });

    expect(findGoGoTrackMerchant(merchants, "merchant-grocery-galaxy")?.name).toBe(
      "Grocery Galaxy",
    );
    expect(findGoGoTrackMerchant(merchants, "grocery-galaxy")?.id).toBe(
      "merchant-grocery-galaxy",
    );
  });
});
