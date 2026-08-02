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

const { appendUserAffSub, mintUserTrackingLink, registerXtraClick } = vi.hoisted(
  () => ({
    appendUserAffSub: vi.fn(
      (link: string, userId: string | null | undefined) =>
        `${link}${link.includes("?") ? "&" : "?"}aff_sub=${encodeURIComponent(`user_id:${userId ?? "guest"}`)}`,
    ),
    mintUserTrackingLink: vi.fn(),
    registerXtraClick: vi.fn(async () => true),
  }),
);

vi.mock("@mobile/api/affiliateDeeplink", () => ({
  appendUserAffSub,
  mintUserTrackingLink,
  registerXtraClick,
}));

vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({
    getSession: async () => ({
      _id: "660f0000abc",
      access_token: "backend-token-a",
    }),
  }),
}));

import { openGoLinkTracked } from "@mobile/features/useGoLinkResolution";
import type { GoLinkOfferLike } from "@mobile/features/golinkResolve";

// #6 — mintUserTrackingLink returns null on every mint timeout (2500ms client
// abort vs 10s+ server provider calls per its own doc comment), so the raw
// offer.tracking_link fallback branch below is routinely hit, not an edge
// case. It must never reach Linking.openURL unvalidated.
const PASTED_URL = "https://shopee.co.th/product/1";
const CALL_ARGS = {
  apiUrl: "https://api.example",
  requestIdentity: {
    accountId: "660f0000abc",
    accessToken: "backend-token-a",
  },
  userId: "660f0000abc",
};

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

  it("given an Xtra offer > then skips mint, appends aff_sub, registers click, and opens product URL", async () => {
    openURL.mockClear();
    mintUserTrackingLink.mockClear();
    appendUserAffSub.mockClear();
    registerXtraClick.mockClear();
    const offer: GoLinkOfferLike = {
      tracking_link: "https://invl.me/aff_m?offer_id=xtra",
      merchant_id: 103877,
      offer_id: 5031,
      isXtra: true,
    };

    await openGoLinkTracked(offer, PASTED_URL, CALL_ARGS);

    expect(mintUserTrackingLink).not.toHaveBeenCalled();
    expect(appendUserAffSub).toHaveBeenCalledWith(
      "https://invl.me/aff_m?offer_id=xtra",
      "660f0000abc",
    );
    expect(registerXtraClick).toHaveBeenCalledWith({
      apiUrl: "https://api.example",
      offerId: 5031,
      requestIdentity: CALL_ARGS.requestIdentity,
    });
    expect(openURL).toHaveBeenCalledWith(
      `https://invl.me/aff_m?offer_id=xtra&aff_sub=${encodeURIComponent("user_id:660f0000abc")}&url=${encodeURIComponent(PASTED_URL)}`,
    );
  });
});
