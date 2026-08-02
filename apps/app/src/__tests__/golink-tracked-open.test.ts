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

// #1359 — a 428 TERMS_REACCEPTANCE_REQUIRED is not a transient mint failure.
// Falling through to `offer.tracking_link` opens the SHARED partner link, which
// carries no member identity (`appendUserAffSub` is only applied on the Xtra
// path), so the purchase attributes to GoGoCash as publisher and credits the
// member nothing. That is worse than the Shop Detail wall this ticket was filed
// for: it is silent, and the cashback is already lost by the time anyone knows.
//
// The shared client fires the gate re-check on the 428, but the re-render is
// async React state while this navigation is immediate — so the flow has to
// stop here rather than race it.
describe("openGoLinkTracked > terms re-acceptance", () => {
  it("given a mint rejected for terms re-acceptance > then never opens the unattributed fallback", async () => {
    openURL.mockClear();
    mintUserTrackingLink.mockImplementationOnce(
      async ({
        onFallback,
      }: {
        onFallback?: (reason: string, detail?: { status?: number }) => void;
      }) => {
        onFallback?.("terms_required", { status: 428 });
        return null;
      },
    );
    const offer: GoLinkOfferLike = {
      tracking_link: "https://invl.me/aff_m?offer_id=1",
      merchant_id: 1,
      offer_id: 2,
    };

    await openGoLinkTracked(offer, PASTED_URL, CALL_ARGS);

    expect(openURL).not.toHaveBeenCalled();
  });

  // The guard must be specific to the consent gate: a provider outage or a
  // timeout still gets the disclosed untracked fallback, which is existing
  // behaviour the member is told about.
  it("given a mint that failed for any other reason > still opens the fallback", async () => {
    openURL.mockClear();
    mintUserTrackingLink.mockImplementationOnce(
      async ({
        onFallback,
      }: {
        onFallback?: (reason: string, detail?: { status?: number }) => void;
      }) => {
        onFallback?.("server_error", { status: 503 });
        return null;
      },
    );
    const offer: GoLinkOfferLike = {
      tracking_link: "https://invl.me/aff_m?offer_id=1",
      merchant_id: 1,
      offer_id: 2,
    };

    await openGoLinkTracked(offer, PASTED_URL, CALL_ARGS);

    expect(openURL).toHaveBeenCalledTimes(1);
  });
});

// #1359 follow-up — GoGoLink had no failure surface at all: `openGoLinkTracked`
// returned void, so neither the screen nor any caller could tell an attributed
// click-out from an unattributed one. That is what made the untracked fallback
// SILENT — the member is sent to the merchant earning nothing and is never told,
// while Shop Detail discloses the same outcome ("Continue without cashback").
//
// Returning the outcome is the seam that makes disclosure possible at all. It
// deliberately does not change what gets opened: the "losing attribution is bad,
// but losing the sale is worse" trade-off in the docstring stays intact.
describe("openGoLinkTracked > outcome", () => {
  it("given a successful mint > reports the click-out as attributed", async () => {
    openURL.mockClear();
    mintUserTrackingLink.mockResolvedValueOnce("https://invl.me/minted");

    const outcome = await openGoLinkTracked(
      { tracking_link: "https://invl.me/aff_m?offer_id=1", merchant_id: 1, offer_id: 2 },
      PASTED_URL,
      CALL_ARGS,
    );

    expect(outcome).toEqual({ attributed: true });
    expect(openURL).toHaveBeenCalledTimes(1);
  });

  it("given a mint failure that still opens > reports it unattributed, with the reason", async () => {
    openURL.mockClear();
    mintUserTrackingLink.mockImplementationOnce(
      async ({ onFallback }: { onFallback?: (reason: string) => void }) => {
        onFallback?.("server_error");
        return null;
      },
    );

    const outcome = await openGoLinkTracked(
      { tracking_link: "https://invl.me/aff_m?offer_id=1", merchant_id: 1, offer_id: 2 },
      PASTED_URL,
      CALL_ARGS,
    );

    // The member DID reach the merchant — the sale is intact — but earns
    // nothing on it, which is exactly what has to be disclosable.
    expect(openURL).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({ attributed: false, reason: "server_error" });
  });

  it("given a 428 > reports unattributed without opening anything", async () => {
    openURL.mockClear();
    mintUserTrackingLink.mockImplementationOnce(
      async ({ onFallback }: { onFallback?: (reason: string) => void }) => {
        onFallback?.("terms_required");
        return null;
      },
    );

    const outcome = await openGoLinkTracked(
      { tracking_link: "https://invl.me/aff_m?offer_id=1", merchant_id: 1, offer_id: 2 },
      PASTED_URL,
      CALL_ARGS,
    );

    expect(openURL).not.toHaveBeenCalled();
    expect(outcome).toEqual({ attributed: false, reason: "terms_required" });
  });
});
