import { describe, expect, it } from "vitest";

import { deepLinkRoutes } from "@mobile/config/mobileAppConfig";
import {
  buildClickoutLiveActivityProps,
  clickoutDeepLinkUrl,
  type ClickoutLiveActivityInput,
  type ClickoutOpenMethod,
} from "@mobile/liveactivity/clickoutSession";

const baseInput: ClickoutLiveActivityInput = {
  brandId: "shopee-th",
  brandName: "Shopee",
  openMethod: "external",
  locale: "en",
  platformOS: "ios",
  enabled: true,
};

describe("clickoutDeepLinkUrl", () => {
  it("given a brand id > then it builds the shared shop-detail route rather than a hand-written string", () => {
    // Asserted against the constant, not a literal: if the route table moves,
    // this must move with it instead of silently deep-linking nowhere.
    expect(clickoutDeepLinkUrl("shopee-th")).toBe(
      deepLinkRoutes.shopDetail.replace(":id", "shopee-th"),
    );
  });

  it("given an id needing escaping > then it is percent-encoded", () => {
    expect(clickoutDeepLinkUrl("a b/c")).toBe("gogocash://shop/a%20b%2Fc");
  });
});

describe("buildClickoutLiveActivityProps > fail-closed gates", () => {
  it("given the feature flag is off > then no card is built", () => {
    expect(
      buildClickoutLiveActivityProps({ ...baseInput, enabled: false }),
    ).toBeNull();
  });

  it.each(["android", "web", "macos", ""])(
    "given platform %s > then no card is built",
    (platformOS) => {
      expect(
        buildClickoutLiveActivityProps({ ...baseInput, platformOS }),
      ).toBeNull();
    },
  );

  it.each<ClickoutOpenMethod>(["web_same_tab", "inapp_browser", "app_deeplink"])(
    "given openMethod %s > then no card is built, because the customer never left for another app",
    (openMethod) => {
      expect(
        buildClickoutLiveActivityProps({ ...baseInput, openMethod }),
      ).toBeNull();
    },
  );

  it("given a blank brand id > then no card is built", () => {
    for (const brandId of ["", "   "]) {
      expect(buildClickoutLiveActivityProps({ ...baseInput, brandId })).toBeNull();
    }
  });

  it("given a blank brand name > then no card is built rather than showing an empty merchant", () => {
    for (const brandName of ["", "   "]) {
      expect(
        buildClickoutLiveActivityProps({ ...baseInput, brandName }),
      ).toBeNull();
    }
  });

  it("given a real external hand-off on ios with the flag on > then a card IS built", () => {
    // The positive case matters as much as the gates: an over-eager guard that
    // returned null always would satisfy every assertion above.
    const props = buildClickoutLiveActivityProps(baseInput);
    expect(props).not.toBeNull();
    expect(props!.merchantName).toBe("Shopee");
  });
});

describe("buildClickoutLiveActivityProps > content shape", () => {
  it("given surrounding whitespace > then the merchant name is trimmed", () => {
    const props = buildClickoutLiveActivityProps({
      ...baseInput,
      brandName: "  Lazada  ",
    })!;
    expect(props.merchantName).toBe("Lazada");
  });

  it("given an absent tracking window > then it falls back to the API default of 30 days", () => {
    const props = buildClickoutLiveActivityProps(baseInput)!;
    expect(props.body).toContain("30 days");
  });

  it.each([0, -5, 1.5, Number.NaN])(
    "given a nonsense tracking window (%s) > then it falls back rather than printing it",
    (trackingDays) => {
      const props = buildClickoutLiveActivityProps({
        ...baseInput,
        trackingDays,
      })!;
      expect(props.body).toContain("30 days");
    },
  );

  it("given every field > then all props are finished strings the widget can render directly", () => {
    // The widget runtime drops module scope and cannot translate or format, so
    // a non-string prop would render as nothing on the Lock Screen.
    const props = buildClickoutLiveActivityProps({
      ...baseInput,
      cashbackRate: "5%",
    })!;
    for (const [key, value] of Object.entries(props)) {
      expect(typeof value, `${key} must already be a string`).toBe("string");
    }
    expect(props.stepPurchase).toBe("Purchase");
    expect(props.stepTracking).toBe("Tracking");
    expect(props.stepConfirm).toBe("Confirm");
  });
});
