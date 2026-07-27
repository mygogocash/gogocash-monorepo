import { describe, expect, it, vi } from "vitest";

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      version: "1.0.0",
      ios: { buildNumber: "1" },
      android: { versionCode: 1 },
    },
  },
}));

const { openURL } = vi.hoisted(() => ({
  openURL: vi.fn(async () => undefined),
}));

vi.mock("react-native", () => ({
  Linking: { openURL },
  Platform: { OS: "web", select: (spec: { web?: unknown; default?: unknown }) =>
    spec.web ?? spec.default,
  },
}));

const { mintUserTrackingLink } = vi.hoisted(() => ({
  mintUserTrackingLink: vi.fn(),
}));

vi.mock("@mobile/api/affiliateDeeplink", () => ({
  mintUserTrackingLink,
}));

import { openGoLinkTracked } from "@mobile/features/useGoLinkResolution";
import type { GoLinkOfferLike } from "@mobile/features/golinkResolve";

// #6 — mintUserTrackingLink returns null on every mint timeout (2500ms client
// abort vs 10s+ server provider calls per its own doc comment), so the raw
// offer.tracking_link fallback branch below is routinely hit, not an edge
// case. It must never reach Linking.openURL unvalidated.
const PASTED_URL = "https://shopee.co.th/product/1";
const CALL_ARGS = { accessToken: "token-123", apiUrl: "https://api.example" };

describe("openGoLinkTracked", () => {
  it("given a mint timeout and an intent:// fallback tracking_link > then Linking.openURL is never called", async () => {
    openURL.mockClear();
    mintUserTrackingLink.mockResolvedValueOnce(null);
    const offer: GoLinkOfferLike = {
      tracking_link: "intent://evil#Intent;scheme=http;end",
      merchant_id: 1,
      offer_id: 2,
    };

    await openGoLinkTracked(offer, PASTED_URL, CALL_ARGS);

    expect(openURL).not.toHaveBeenCalled();
  });

  it("given a mint timeout and a javascript: fallback tracking_link > then Linking.openURL is never called", async () => {
    openURL.mockClear();
    mintUserTrackingLink.mockResolvedValueOnce(null);
    const offer: GoLinkOfferLike = {
      tracking_link: "javascript:alert(1)",
      merchant_id: 1,
      offer_id: 2,
    };

    await openGoLinkTracked(offer, PASTED_URL, CALL_ARGS);

    expect(openURL).not.toHaveBeenCalled();
  });

  it("given a mint timeout and a valid https fallback tracking_link > then Linking.openURL opens it", async () => {
    openURL.mockClear();
    mintUserTrackingLink.mockResolvedValueOnce(null);
    const offer: GoLinkOfferLike = {
      tracking_link: "https://invl.me/aff_m?offer_id=1",
      merchant_id: 1,
      offer_id: 2,
    };

    await openGoLinkTracked(offer, PASTED_URL, CALL_ARGS);

    expect(openURL).toHaveBeenCalledTimes(1);
    expect(openURL).toHaveBeenCalledWith(
      `https://invl.me/aff_m?offer_id=1&url=${encodeURIComponent(PASTED_URL)}`,
    );
  });
});
