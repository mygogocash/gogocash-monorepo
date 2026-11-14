import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  mapMerchantOfferToShopDetail,
  UNNAMED_SHOP_NAME,
} from "@mobile/api/merchantMapper";
import { isMerchantOfferResponse } from "@mobile/api/merchantTypes";
import { isProductionMobileEnv, validateMobileEnv } from "@mobile/config/env";
import { envDefaults } from "@mobile/config/mobileAppConfig";
import { webShopDetailGroceryGalaxy } from "@mobile/design/webDesignParity";
import { translateCopy } from "@mobile/i18n/messages";

/**
 * Contract: a PRODUCTION build must never serve fixture/mock data.
 *
 * Two holes made that possible before:
 *  1. `envDefaults.accountDataSource` was "fixtures", so a deploy that omitted
 *     EXPO_PUBLIC_ACCOUNT_DATA_SOURCE silently served hardcoded money.
 *  2. `envDefaults.appEnv` is "staging", so omitting EXPO_PUBLIC_APP_ENV made
 *     validateMobileEnv return early — disabling every production guard on a
 *     build that was still pointed at the production API.
 *
 * A third hole (TestFlight OTA 2026-08-01): `app.config.js` still defaulted
 * `extra.accountDataSource` to "fixtures". `eas update --environment production`
 * without EAS `EXPO_PUBLIC_ACCOUNT_DATA_SOURCE` baked fixtures into the update
 * manifest → login toasts "Coming soon" (`liveAuth === false`).
 */
const prod = {
  accountDataSource: "backend" as const,
  apiUrl: "https://api.gogocash.co",
  appEnv: "production",
  frontendUrl: "https://app.gogocash.co",
  posthogHost: "",
  posthogKey: "",
  gaMeasurementId: "",
  sentryDsn: "",
};

describe("production must not serve mock data", () => {
  it("the DEFAULT data source is not fixtures (a missing env var cannot mock)", () => {
    expect(envDefaults.accountDataSource).not.toBe("fixtures");
    expect(envDefaults.accountDataSource).toBe("backend");
  });

  it("app.config.js envDefaults > given missing ACCOUNT_DATA_SOURCE > then OTA extra cannot bake fixtures", () => {
    const source = readFileSync(
      resolve(__dirname, "../../app.config.js"),
      "utf8",
    );
    const block = source.match(/const envDefaults = \{[\s\S]*?\n\};/);
    expect(block?.[0]).toBeTruthy();
    expect(block?.[0]).toContain('accountDataSource: "backend"');
    expect(block?.[0]).not.toContain('accountDataSource: "fixtures"');
  });

  it("staging OTA helper > stays retired while no update can match a staging build", () => {
    // Retired 13 Nov 2026 (docs/ota-rollout.md, "Staging OTAs are retired"):
    // the EAS preview environment lacks most public values the preview build
    // pins, Google and LINE sign-in among them, and the staging channel serves
    // profiles whose pinned values differ. Bringing the helper back needs both
    // fixed first.
    expect(
      existsSync(
        resolve(__dirname, "../../../../scripts/ota-update-staging.sh"),
      ),
    ).toBe(false);
  });

  it("rejects fixtures when appEnv is production", () => {
    expect(() =>
      validateMobileEnv({ ...prod, accountDataSource: "fixtures" }),
    ).toThrow("Production Expo account data source cannot use fixtures.");
  });

  it.each([
    "production",
    "production-closed",
    "production-gogopass",
    "production-push-internal",
  ])(
    "%s OTA channel rejects staging defaults even when every public env var was omitted",
    (updateChannel) => {
      const missingEnvFallback = {
        ...prod,
        accountDataSource: envDefaults.accountDataSource,
        apiUrl: envDefaults.apiUrl,
        appEnv: envDefaults.appEnv,
        frontendUrl: envDefaults.frontendUrl,
        updateChannel,
      };

      expect(isProductionMobileEnv(missingEnvFallback)).toBe(true);
      expect(() => validateMobileEnv(missingEnvFallback)).toThrow(
        "Production update channel requires the exact production mobile identity.",
      );
    },
  );

  it.each([
    "production",
    "production-closed",
    "production-gogopass",
    "production-push-internal",
  ])(
    "%s OTA channel accepts only the exact production identity",
    (updateChannel) => {
      expect(() => validateMobileEnv({ ...prod, updateChannel })).not.toThrow();
      expect(() =>
        validateMobileEnv({
          ...prod,
          apiUrl: "https://api-staging.gogocash.co",
          updateChannel,
        }),
      ).toThrow(
        "Production update channel requires the exact production mobile identity.",
      );
    },
  );

  // The hole: appEnv omitted => defaults to "staging" => guards skipped.
  it("rejects fixtures when appEnv is unset but the API host is production", () => {
    expect(() =>
      validateMobileEnv({
        ...prod,
        appEnv: envDefaults.appEnv, // "staging" — the silent default
        accountDataSource: "fixtures",
      }),
    ).toThrow("Production Expo account data source cannot use fixtures.");
  });

  it("rejects fixtures when only the FRONTEND host is production", () => {
    expect(() =>
      validateMobileEnv({
        ...prod,
        appEnv: "staging",
        apiUrl: "https://api-staging.gogocash.co",
        accountDataSource: "fixtures",
      }),
    ).toThrow("Production Expo account data source cannot use fixtures.");
  });

  it("still enforces HTTPS on a production host even without appEnv", () => {
    expect(() =>
      validateMobileEnv({
        ...prod,
        appEnv: "staging",
        frontendUrl: "http://app.gogocash.co",
      }),
    ).toThrow("Production Expo frontend URL must use HTTPS.");
  });

  it("leaves genuine staging alone — fixtures stay allowed there", () => {
    const staging = {
      ...prod,
      appEnv: "staging",
      accountDataSource: "fixtures" as const,
      apiUrl: "https://api-staging.gogocash.co",
      frontendUrl: "https://app-staging.gogocash.co",
    };
    expect(isProductionMobileEnv(staging)).toBe(false);
    expect(() => validateMobileEnv(staging)).not.toThrow();
  });

  it("does not treat a GoGoPass production-channel look-alike as production", () => {
    const staging = {
      ...prod,
      appEnv: "staging",
      apiUrl: "https://api-staging.gogocash.co",
      frontendUrl: "https://app-staging.gogocash.co",
      updateChannel: "production-gogopass-preview",
    };

    expect(isProductionMobileEnv(staging)).toBe(false);
  });

  it("does not treat dev hosts as production", () => {
    expect(
      isProductionMobileEnv({
        ...prod,
        appEnv: "dev",
        apiUrl: "https://api-staging.gogocash.co",
        frontendUrl: "https://app-dev.gogocash.co",
      }),
    ).toBe(false);
  });

  it("tolerates an unparseable url without crashing the guard", () => {
    expect(
      isProductionMobileEnv({
        ...prod,
        appEnv: "staging",
        apiUrl: "not-a-url",
        frontendUrl: "also-bad",
      }),
    ).toBe(false);
  });

  // The exact live production configuration on 2026-07-25: the service runs on
  // the beta hosts with EXPO_PUBLIC_APP_ENV still "staging". Those hosts were
  // missing from the production-host list, so isProductionMobileEnv() returned
  // false and every guard keyed off it — including the fixture-data block — was
  // inert on real production. The URL fallback only works if it names the hosts
  // production actually serves.
  it("treats the beta production hosts as production even when appEnv says staging", () => {
    const liveProduction = {
      ...prod,
      appEnv: "staging",
      apiUrl: "https://api-beta.gogocash.co",
      frontendUrl: "https://beta.gogocash.co",
    };
    expect(isProductionMobileEnv(liveProduction)).toBe(true);
  });

  it("blocks fixture data on the beta production hosts regardless of appEnv", () => {
    expect(
      isProductionMobileEnv({
        ...prod,
        appEnv: "staging",
        accountDataSource: "fixtures" as const,
        apiUrl: "https://api-beta.gogocash.co",
        frontendUrl: "https://beta.gogocash.co",
      }),
    ).toBe(true);
  });

  // An explicit port is part of `URL.host` but not of `URL.hostname`. Matching
  // on `host` meant a URL that named a production host with a port slipped past
  // the list and disabled every guard — the exact failure mode the URL fallback
  // exists to prevent. The port does not change which service is being talked to.
  it("treats a production host as production even when the URL carries an explicit port", () => {
    expect(
      isProductionMobileEnv({
        ...prod,
        appEnv: "staging",
        apiUrl: "https://api.gogocash.co:8443",
        frontendUrl: "https://app.gogocash.co:8443",
      }),
    ).toBe(true);
  });

  it("matches the production hosts exactly, not as substrings", () => {
    // A look-alike host must not inherit production treatment.
    expect(
      isProductionMobileEnv({
        ...prod,
        appEnv: "staging",
        apiUrl: "https://api-beta.gogocash.co.evil.test",
        frontendUrl: "https://beta.gogocash.co.evil.test",
      }),
    ).toBe(false);
  });
});

// #2840 — the shop page used to fall back to the demo shop "Grocery Galaxy"
// (26.5% cashback) whenever a live offer had no `offer_name`, and every live
// shop with no cover kept the demo watch photo. Production has both today:
// AccessTrade offer 520 (TH) sends no name, and 46 shops have no cover.
describe("a live shop never shows the demo shop", () => {
  const namelessOffer = {
    _id: "6a49f3e6ce2e0da81d6dc520",
    commissions: [{ Commission: "3%" }],
    tracking_link: "https://tracking.example/520",
  };

  it("accepts a live offer with no offer_name instead of falling back to the demo shop", () => {
    expect(isMerchantOfferResponse(namelessOffer)).toBe(true);
  });

  it("rejects the demo shop itself and a non-string offer_name", () => {
    expect(isMerchantOfferResponse(webShopDetailGroceryGalaxy)).toBe(false);
    expect(isMerchantOfferResponse({ ...namelessOffer, offer_name: 520 })).toBe(
      false,
    );
  });

  it("gives a nameless live offer a neutral name, not the demo shop's name", () => {
    if (!isMerchantOfferResponse(namelessOffer)) {
      throw new Error("nameless offer must narrow");
    }
    const shop = mapMerchantOfferToShopDetail(
      namelessOffer,
      webShopDetailGroceryGalaxy,
    );
    expect(shop.brand).toBe(UNNAMED_SHOP_NAME);
    expect(shop.brand).not.toBe(webShopDetailGroceryGalaxy.brand);
    expect(shop.logoText).toBe("GO");
    // #3129 — no member rate: no figure, never the demo's 26.5% nor the
    // partner's own 3%.
    expect(shop.cashback).toBe("—");
    expect(shop.cashback).not.toBe(webShopDetailGroceryGalaxy.cashback);
    expect(shop.productRates.map((row) => row.name)).not.toContain(
      webShopDetailGroceryGalaxy.brand,
    );
  });

  it("uses the caller's translated neutral name when one is given", () => {
    if (!isMerchantOfferResponse(namelessOffer)) {
      throw new Error("nameless offer must narrow");
    }
    const shop = mapMerchantOfferToShopDetail(
      namelessOffer,
      webShopDetailGroceryGalaxy,
      { unnamedShopName: "ร้านค้าที่ไม่มีชื่อ" },
    );
    expect(shop.brand).toBe("ร้านค้าที่ไม่มีชื่อ");
  });

  it("never gives a live offer with no cover the demo shop's cover art", () => {
    const offer = { ...namelessOffer, offer_name: "Coverless" };
    if (!isMerchantOfferResponse(offer)) {
      throw new Error("offer must narrow");
    }
    const shop = mapMerchantOfferToShopDetail(
      offer,
      webShopDetailGroceryGalaxy,
    );
    expect(shop.bannerUri).toBeUndefined();
    expect(shop.bannerAsset).toBeUndefined();
  });

  it("translates the neutral name for Thai and Vietnamese members", () => {
    expect(translateCopy(UNNAMED_SHOP_NAME, "th")).toBe("ร้านค้าที่ไม่มีชื่อ");
    expect(translateCopy(UNNAMED_SHOP_NAME, "vi")).toBe("Cửa hàng chưa có tên");
  });
});
