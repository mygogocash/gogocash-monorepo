import { describe, expect, it } from "vitest";

import { ApiError } from "@mobile/api/client";
import { translateCopy } from "@mobile/i18n/messages";
import {
  FROZEN_SHOP_COPY,
  FROZEN_SHOP_HOME_HREF,
  frozenTrackingShouldReturnHome,
  inactiveShopShouldReturnHome,
  merchantHttpStatus,
} from "@mobile/features/frozenShopUx";

describe("inactiveShopShouldReturnHome (#2163)", () => {
  it("sends a 404 catalogue miss home — the offer was inactivated", () => {
    expect(
      inactiveShopShouldReturnHome({
        merchantStatus: "error",
        merchantHttpStatus: 404,
      }),
    ).toBe(true);
  });

  it("sends an empty merchant resource home", () => {
    expect(
      inactiveShopShouldReturnHome({
        merchantStatus: "empty",
      }),
    ).toBe(true);
  });

  it("does not bounce a loading, offline, or ready shop", () => {
    expect(
      inactiveShopShouldReturnHome({ merchantStatus: "loading" }),
    ).toBe(false);
    expect(
      inactiveShopShouldReturnHome({ merchantStatus: "offline" }),
    ).toBe(false);
    expect(
      inactiveShopShouldReturnHome({ merchantStatus: "ready" }),
    ).toBe(false);
  });

  it("does not treat a 500 as an inactivated brand", () => {
    expect(
      inactiveShopShouldReturnHome({
        merchantStatus: "error",
        merchantHttpStatus: 500,
      }),
    ).toBe(false);
  });
});

describe("frozenTrackingShouldReturnHome (#2163)", () => {
  it("sends offer_unavailable home — the brand cannot mint", () => {
    expect(frozenTrackingShouldReturnHome("offer_unavailable")).toBe(true);
  });

  it("sends the 503 provider_started fence home — retry cannot thaw it", () => {
    expect(frozenTrackingShouldReturnHome("server_error", 503)).toBe(true);
  });

  it("does not bounce retryable transport failures", () => {
    expect(frozenTrackingShouldReturnHome("timeout")).toBe(false);
    expect(frozenTrackingShouldReturnHome("network_error")).toBe(false);
    expect(frozenTrackingShouldReturnHome("server_error", 500)).toBe(false);
  });

  it("does not bounce auth/consent walls that have their own remedy", () => {
    expect(frozenTrackingShouldReturnHome("missing_auth")).toBe(false);
    expect(frozenTrackingShouldReturnHome("unauthorized")).toBe(false);
    expect(frozenTrackingShouldReturnHome("terms_required")).toBe(false);
  });
});

describe("merchantHttpStatus", () => {
  it("reads ApiError.status and ignores other errors", () => {
    expect(merchantHttpStatus(new ApiError("gone", 404))).toBe(404);
    expect(merchantHttpStatus(new Error("boom"))).toBeUndefined();
    expect(merchantHttpStatus(null)).toBeUndefined();
  });
});

describe("frozen shop copy", () => {
  it("homes at / and is translated in TH and VI", () => {
    expect(FROZEN_SHOP_HOME_HREF).toBe("/");
    expect(translateCopy(FROZEN_SHOP_COPY, "th")).toBe(
      "ร้านนี้ยังไม่เปิดติดตามเงินคืนในขณะนี้",
    );
    expect(translateCopy(FROZEN_SHOP_COPY, "vi")).toBe(
      "Cửa hàng này hiện không theo dõi hoàn tiền.",
    );
  });
});
