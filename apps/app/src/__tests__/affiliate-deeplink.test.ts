import { beforeEach, describe, expect, it, vi } from "vitest";

const sharedClientMocks = vi.hoisted(() => ({
  getSharedMobileApiClient: vi.fn(),
  post: vi.fn(),
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: sharedClientMocks.getSharedMobileApiClient,
}));

import { ApiError } from "@mobile/api/client";
import {
  activateManualTrackingLink,
  affiliateMintSource,
  catalogOfferSource,
  type MintFallbackDetail,
  mintFallbackFingerprint,
  mintFallbackOrigin,
  shouldReportMintFallbackException,
  mintFallbackReasonForHttpError,
  mintUserTrackingLink,
  registerXtraClick,
} from "@mobile/api/affiliateDeeplink";

const REQUEST_IDENTITY = {
  accessToken: "backend-jwt",
  accountId: "user-a",
};

const BASE = {
  accessToken: "backend-jwt",
  apiUrl: "https://api-staging.gogocash.co",
  deeplink: "",
  merchantId: 103877,
  offerId: 5031,
  requestIdentity: REQUEST_IDENTITY,
};

describe("mintFallbackOrigin (#1236 follow-up)", () => {
  it("maps our own RateLimitGuard code to 'self'", () => {
    expect(mintFallbackOrigin("RATE_LIMITED")).toBe("self");
  });

  it("maps Involve's provider-cap code to 'provider'", () => {
    expect(mintFallbackOrigin("PROVIDER_RATE_LIMITED")).toBe("provider");
  });

  it("returns null for codes without a 429 self/provider distinction", () => {
    // Narrow by design: server_error already carries the disambiguating status
    // (#1215), so a non-429 PROVIDER_* code must not re-group that issue.
    expect(mintFallbackOrigin(undefined)).toBeNull();
    expect(mintFallbackOrigin("")).toBeNull();
    expect(mintFallbackOrigin("MISSING_AUTH")).toBeNull();
    expect(mintFallbackOrigin("PROVIDER_REJECTED")).toBeNull();
  });
});

describe("mintFallbackReasonForHttpError (#1410 device follow-up)", () => {
  it("classifies the verified provider product mismatch as terminal", () => {
    expect(
      mintFallbackReasonForHttpError(
        422,
        "AFFILIATE_DESTINATION_UNVERIFIED",
      ),
    ).toBe("destination_mismatch");
  });

  it("does not relabel unrelated 422 responses", () => {
    // #1818 — a bare 422 is the named offer_unavailable failure; only the
    // AFFILIATE_DESTINATION_UNVERIFIED code turns it into destination_mismatch.
    expect(mintFallbackReasonForHttpError(422, "OTHER_ERROR")).toBe(
      "offer_unavailable",
    );
  });

  it("classifies the Involve mint quota ration as quota_rationed (#2258)", () => {
    expect(
      mintFallbackReasonForHttpError(422, "INVOLVE_MINT_QUOTA_RATIONED"),
    ).toBe("quota_rationed");
  });

  it("classifies a refused Shop now page as offer_unavailable, not a retry (#3054)", () => {
    // The offer's admin-set Shop now page is invalid or off its merchant
    // domains: a catalogue fault the member cannot fix by retrying.
    expect(mintFallbackReasonForHttpError(400, "SHOP_NOW_PAGE_REFUSED")).toBe(
      "offer_unavailable",
    );
  });

  it("classifies named catalogue refusals as offer_unavailable (Wave A)", () => {
    expect(
      mintFallbackReasonForHttpError(400, "OFFER_NOT_AVAILABLE"),
    ).toBe("offer_unavailable");
    expect(mintFallbackReasonForHttpError(400, "OFFER_NOT_ACTIVE")).toBe(
      "offer_unavailable",
    );
    expect(
      mintFallbackReasonForHttpError(400, "OFFER_MANUAL_NO_PROVIDER"),
    ).toBe("offer_unavailable");
    expect(
      mintFallbackReasonForHttpError(400, "MINT_IDENTITY_INVALID"),
    ).toBe("offer_unavailable");
  });

  // #3041 — the mint family answers 504 during maintenance, every other write
  // 503. Either must read as maintenance, never as the 503 reservation fence.
  it.each([503, 504])(
    "classifies a %i carrying MAINTENANCE as maintenance (#3041)",
    (status) => {
      expect(mintFallbackReasonForHttpError(status, "MAINTENANCE")).toBe(
        "maintenance",
      );
    },
  );

  it("keeps a bare 503 a server_error, and the code alone outside 5xx means nothing (#3041)", () => {
    expect(mintFallbackReasonForHttpError(503)).toBe("server_error");
    expect(mintFallbackReasonForHttpError(422, "MAINTENANCE")).toBe(
      "offer_unavailable",
    );
    expect(mintFallbackReasonForHttpError(429, "MAINTENANCE")).toBe(
      "rate_limited",
    );
  });
});

describe("activateManualTrackingLink", () => {
  beforeEach(() => {
    sharedClientMocks.getSharedMobileApiClient.mockReset();
    sharedClientMocks.post.mockReset();
    sharedClientMocks.getSharedMobileApiClient.mockResolvedValue({
      post: sharedClientMocks.post,
    });
  });

  it("uses the authenticated manual-click route and returns its safe link", async () => {
    sharedClientMocks.post.mockResolvedValue({
      activationEventId: "68bf99fed9667685c1637607",
      deeplink:
        "https://invl.me/manual?aff_sub=user_id%3Aabc&aff_sub2=68bf99fed9667685c1637607",
    });

    await expect(
      activateManualTrackingLink({
        apiUrl: BASE.apiUrl,
        offerId: 116955730846111,
        requestIdentity: REQUEST_IDENTITY,
      }),
    ).resolves.toBe(
      "https://invl.me/manual?aff_sub=user_id%3Aabc&aff_sub2=68bf99fed9667685c1637607",
    );
    expect(sharedClientMocks.post).toHaveBeenCalledWith(
      "/involve/manual-click",
      { offer_id: 116955730846111 },
      undefined,
      {
        expectedSessionIdentity: REQUEST_IDENTITY,
        signal: expect.any(AbortSignal),
      },
    );
  });

  it("fails closed when the API returns an unsafe link", async () => {
    const onFallback = vi.fn();
    sharedClientMocks.post.mockResolvedValue({
      deeplink: "javascript:alert(1)",
    });

    await expect(
      activateManualTrackingLink({
        apiUrl: BASE.apiUrl,
        offerId: 116955730846111,
        onFallback,
        requestIdentity: REQUEST_IDENTITY,
      }),
    ).resolves.toBeNull();
    expect(onFallback).toHaveBeenCalledWith("invalid_url");
  });

  it.each([
    [401, "unauthorized"],
    [428, "terms_required"],
    [429, "rate_limited"],
    [503, "server_error"],
  ])(
    "given manual activation HTTP %i > reports %s with the status attached",
    async (status, expectedReason) => {
      const calls: Array<{ reason: string; status?: number }> = [];
      sharedClientMocks.post.mockRejectedValue(
        Object.assign(new Error(`HTTP ${status}`), { status }),
      );

      await activateManualTrackingLink({
        apiUrl: BASE.apiUrl,
        offerId: 116955730846111,
        onFallback: (reason, detail) =>
          calls.push({ reason, status: detail?.status }),
        requestIdentity: REQUEST_IDENTITY,
      });

      expect(calls).toEqual([{ reason: expectedReason, status }]);
    },
  );

  // #1243: manual activation shares reportMintFallback with the mint path, and
  // that emitter splits the error-tracking fingerprint on `detail.code`. This
  // catch dropped the code, so a 429 from /involve/manual-click's RateLimitGuard
  // reached PostHog as a bare `affiliate_mint_fallback:rate_limited` —
  // indistinguishable from a provider cap, and untriageable. The shared client
  // already populates ApiError.code; only this path failed to read it.
  it("#1243 > given manual activation 429 > forwards the API error code so the fingerprint can name the throttling layer", async () => {
    const calls: Array<{
      reason: string;
      status?: number;
      code?: string;
    }> = [];
    sharedClientMocks.post.mockRejectedValue(
      Object.assign(new Error("HTTP 429"), {
        status: 429,
        code: "RATE_LIMITED",
      }),
    );

    await activateManualTrackingLink({
      apiUrl: BASE.apiUrl,
      offerId: 116955730846111,
      onFallback: (reason, detail) =>
        calls.push({ reason, status: detail?.status, code: detail?.code }),
      requestIdentity: REQUEST_IDENTITY,
    });

    expect(calls).toEqual([
      { reason: "rate_limited", status: 429, code: "RATE_LIMITED" },
    ]);
  });

  // Same defensive contract as the mint path: an unexpected free-form code must
  // never ride into a $exception_fingerprint and balloon issue cardinality.
  it("#1243 > given manual activation 429 with a malformed code > drops the code rather than forwarding it", async () => {
    const calls: Array<{ reason: string; code?: string }> = [];
    sharedClientMocks.post.mockRejectedValue(
      Object.assign(new Error("HTTP 429"), {
        status: 429,
        code: "not a safe code",
      }),
    );

    await activateManualTrackingLink({
      apiUrl: BASE.apiUrl,
      offerId: 116955730846111,
      onFallback: (reason, detail) =>
        calls.push({ reason, code: detail?.code }),
      requestIdentity: REQUEST_IDENTITY,
    });

    expect(calls).toEqual([{ reason: "rate_limited", code: undefined }]);
  });

  // #3041 — /involve/manual-click answers 504 MAINTENANCE during a window. It
  // must reach the caller as maintenance with the retry window, never as the
  // plain server_error a 5xx reads as on its status alone.
  it("#3041 > given manual activation refused for maintenance > reports maintenance with the retry window", async () => {
    const calls: Array<{ reason: string; detail?: MintFallbackDetail }> = [];
    sharedClientMocks.post.mockRejectedValue(
      new ApiError("x", 504, "MAINTENANCE", 60),
    );

    await expect(
      activateManualTrackingLink({
        apiUrl: BASE.apiUrl,
        offerId: 116955730846111,
        onFallback: (reason, detail) => calls.push({ reason, detail }),
        requestIdentity: REQUEST_IDENTITY,
      }),
    ).resolves.toBeNull();

    expect(calls).toEqual([
      {
        reason: "maintenance",
        detail: { status: 504, code: "MAINTENANCE", retryAfterSeconds: 60 },
      },
    ]);
  });
});

describe("affiliateMintSource / catalogOfferSource", () => {
  it("mints Impact as impact, not Involve", () => {
    expect(affiliateMintSource("impact")).toBe("impact");
    expect(affiliateMintSource("optimise")).toBe("optimise");
    expect(affiliateMintSource("manual")).toBe("involve");
    expect(affiliateMintSource(undefined)).toBe("involve");
  });

  it("keeps catalog source including impact and drops unknown values", () => {
    expect(catalogOfferSource("impact")).toBe("impact");
    expect(catalogOfferSource("manual")).toBe("manual");
    expect(catalogOfferSource("other")).toBeUndefined();
  });
});

describe("mintUserTrackingLink", () => {
  beforeEach(() => {
    sharedClientMocks.getSharedMobileApiClient.mockReset();
    sharedClientMocks.post.mockReset();
    sharedClientMocks.getSharedMobileApiClient.mockResolvedValue({
      post: sharedClientMocks.post,
    });
  });

  it("#1056 > uses the shared authenticated client so session refresh and 401 cleanup are not bypassed", async () => {
    sharedClientMocks.post.mockResolvedValue({
      deeplink: "https://invl.me/aff_m?aff_sub=user_id%3Aabc",
    });

    await expect(
      mintUserTrackingLink({
        apiUrl: BASE.apiUrl,
        deeplink: BASE.deeplink,
        merchantId: BASE.merchantId,
        offerId: BASE.offerId,
        source: "optimise",
        requestIdentity: REQUEST_IDENTITY,
      }),
    ).resolves.toBe("https://invl.me/aff_m?aff_sub=user_id%3Aabc");

    expect(sharedClientMocks.getSharedMobileApiClient).toHaveBeenCalledWith(
      BASE.apiUrl,
    );
    expect(sharedClientMocks.post).toHaveBeenCalledWith(
      "/affiliate/tracking-link",
      {
        deeplink: "",
        merchant_id: 103877,
        offer_id: 5031,
        source: "optimise",
      },
      undefined,
      {
        expectedSessionIdentity: REQUEST_IDENTITY,
        signal: expect.any(AbortSignal),
      },
    );
  });

  it("sends source=impact so Impact ids are not minted as Involve", async () => {
    sharedClientMocks.post.mockResolvedValue({
      deeplink: "https://sheetspopaipro.sjv.io/c/6999675/3834578/50251?subId1=u",
    });

    await mintUserTrackingLink({
      apiUrl: BASE.apiUrl,
      deeplink: "",
      merchantId: 50251,
      offerId: 50251,
      source: "impact",
      requestIdentity: REQUEST_IDENTITY,
    });

    expect(sharedClientMocks.post).toHaveBeenCalledWith(
      "/affiliate/tracking-link",
      {
        deeplink: "",
        merchant_id: 50251,
        offer_id: 50251,
        source: "impact",
      },
      undefined,
      {
        expectedSessionIdentity: REQUEST_IDENTITY,
        signal: expect.any(AbortSignal),
      },
    );
  });

  it("given a successful create-affiliate response > then returns the per-user tracking link", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      json: async () => ({
        deeplink:
          "https://invl.me/aff_m?offer_id=103877&aff_id=23854&aff_sub=user_id%3Aabc",
      }),
      ok: true,
    });

    await expect(mintUserTrackingLink({ ...BASE, fetchImpl })).resolves.toBe(
      "https://invl.me/aff_m?offer_id=103877&aff_id=23854&aff_sub=user_id%3Aabc",
    );
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api-staging.gogocash.co/affiliate/tracking-link",
      expect.objectContaining({
        body: JSON.stringify({
          deeplink: "",
          merchant_id: 103877,
          offer_id: 5031,
          source: "involve",
        }),
        method: "POST",
      }),
    );
    const headers = fetchImpl.mock.calls[0][1].headers as Record<
      string,
      string
    >;
    expect(headers.Authorization).toBe("Bearer backend-jwt");
  });

  it("given missing network ids or token > then returns null without calling the API", async () => {
    const fetchImpl = vi.fn();
    await expect(
      mintUserTrackingLink({ ...BASE, fetchImpl, offerId: undefined }),
    ).resolves.toBeNull();
    await expect(
      mintUserTrackingLink({ ...BASE, fetchImpl, merchantId: undefined }),
    ).resolves.toBeNull();
    await expect(
      mintUserTrackingLink({ ...BASE, accessToken: "", fetchImpl }),
    ).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("given a non-ok response or a network failure > then returns null (caller falls back)", async () => {
    await expect(
      mintUserTrackingLink({
        ...BASE,
        fetchImpl: vi.fn().mockResolvedValue({
          json: async () => ({}),
          ok: false,
          status: 500,
        }),
      }),
    ).resolves.toBeNull();
    await expect(
      mintUserTrackingLink({
        ...BASE,
        fetchImpl: vi.fn().mockRejectedValue(new Error("net")),
      }),
    ).resolves.toBeNull();
  });

  it("given a response without a usable deeplink > then returns null", async () => {
    await expect(
      mintUserTrackingLink({
        ...BASE,
        fetchImpl: vi.fn().mockResolvedValue({
          json: async () => ({ deeplink: "" }),
          ok: true,
        }),
      }),
    ).resolves.toBeNull();
  });

  it.each([
    "javascript:alert(1)",
    "/relative/tracking-link",
    "https://user@tracking.example/path",
    "https://:secret@tracking.example/path",
    "https://user:secret@tracking.example/path",
  ])(
    "given an unsafe returned deeplink %p > then returns null",
    async (deeplink) => {
      await expect(
        mintUserTrackingLink({
          ...BASE,
          fetchImpl: vi.fn().mockResolvedValue({
            json: async () => ({ deeplink }),
            ok: true,
          }),
        }),
      ).resolves.toBeNull();
    },
  );

  it("given a mint slower than the timeout > then aborts and returns null so the redirect can fall back to the raw link", async () => {
    vi.useFakeTimers();
    try {
      // A backend mint can be auth + 401 refresh + a retried provider call
      // (PROVIDER_TIMEOUT_MS = 10s each). Simulate one that never resolves; the
      // client must abort at timeoutMs and return null, NOT hang the redirect.
      const fetchImpl = vi.fn(
        (_url: string, init?: { signal?: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(
                new DOMException("The operation was aborted.", "AbortError"),
              );
            });
          }),
      );
      const pending = mintUserTrackingLink({
        ...BASE,
        fetchImpl: fetchImpl as unknown as typeof fetch,
        timeoutMs: 2500,
      });
      await vi.advanceTimersByTimeAsync(2500);
      await expect(pending).resolves.toBeNull();
      expect(
        (fetchImpl.mock.calls[0][1] as { signal?: AbortSignal }).signal,
      ).toBeInstanceOf(AbortSignal);
    } finally {
      vi.useRealTimers();
    }
  });

  it("given a fast successful mint > then clears the timeout and returns the link", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      json: async () => ({
        deeplink: "https://invl.me/aff_m?aff_sub=user_id%3Aabc",
      }),
      ok: true,
    });
    await expect(
      mintUserTrackingLink({ ...BASE, fetchImpl, timeoutMs: 2500 }),
    ).resolves.toBe("https://invl.me/aff_m?aff_sub=user_id%3Aabc");
  });

  describe("fallback reporting", () => {
    // `mintUserTrackingLink` already accepts an injectable `fetchImpl`
    // (affiliateDeeplink.ts:46,55), and the existing tests in this file use it.
    // Inject the stub — do NOT reassign `global.fetch`, which leaks across tests.
    const base = {
      accessToken: "t",
      apiUrl: "https://api.test",
      deeplink: "https://shopee.co.th/x",
      merchantId: 2,
      offerId: 1,
      requestIdentity: REQUEST_IDENTITY,
    };

    it("given no access token > reports missing_auth", async () => {
      const reasons: string[] = [];
      const result = await mintUserTrackingLink({
        ...base,
        accessToken: "",
        fetchImpl: vi.fn(),
        onFallback: (reason) => reasons.push(reason),
      });
      expect(result).toBeNull();
      expect(reasons).toEqual(["missing_auth"]);
    });

    it("given a missing offer or merchant id > reports missing_ids", async () => {
      const reasons: string[] = [];
      const fetchImpl = vi.fn();
      await mintUserTrackingLink({
        ...base,
        offerId: undefined,
        fetchImpl,
        onFallback: (reason) => reasons.push(reason),
      });
      expect(reasons).toEqual(["missing_ids"]);
      // Guard clauses must short-circuit before any network call.
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it.each([
      [401, "unauthorized"],
      [429, "rate_limited"],
      [500, "server_error"],
      [503, "server_error"],
      [400, "http_error"],
    ])(
      "given HTTP %i > reports the typed %s reason with the status attached",
      async (status, expectedReason) => {
        const calls: Array<{ reason: string; status?: number }> = [];
        await mintUserTrackingLink({
          ...base,
          fetchImpl: vi.fn().mockResolvedValue({ ok: false, status }),
          onFallback: (reason, detail) =>
            calls.push({ reason, status: detail?.status }),
        });
        // The HTTP status rides along so a fail-closed caller can record which
        // 5xx blocked the click-out (#1215), not just the coarse reason bucket.
        expect(calls).toEqual([{ reason: expectedReason, status }]);
      },
    );

    it.each([
      [401, "unauthorized"],
      [429, "rate_limited"],
      [502, "server_error"],
    ])(
      "given the shared client rejects HTTP %i > preserves the typed %s reason",
      async (status, expectedReason) => {
        const reasons: string[] = [];
        sharedClientMocks.post.mockRejectedValue(
          Object.assign(new Error(`HTTP ${status}`), { status }),
        );

        await mintUserTrackingLink({
          apiUrl: base.apiUrl,
          deeplink: base.deeplink,
          merchantId: base.merchantId,
          offerId: base.offerId,
          onFallback: (reason) => reasons.push(reason),
          requestIdentity: REQUEST_IDENTITY,
        });

        expect(reasons).toEqual([expectedReason]);
      },
    );

    /**
     * #2254 — the Shopee product-deeplink backstop. `mintUserTrackingLink`
     * calls the one endpoint that raises AFFILIATE_DESTINATION_UNVERIFIED and
     * already reads the code for the fallback detail, but classified on status
     * alone, so the refusal was counted as a generic `offer_unavailable`
     * alongside disabled offers. `activateManualTrackingLink` has used the
     * code-aware mapper since #1410; this path had not caught up.
     */
    it("given a 422 with AFFILIATE_DESTINATION_UNVERIFIED > reports destination_mismatch, not offer_unavailable", async () => {
      const calls: Array<{ reason: string; code?: string }> = [];
      sharedClientMocks.post.mockRejectedValue(
        Object.assign(new Error("HTTP 422"), {
          status: 422,
          code: "AFFILIATE_DESTINATION_UNVERIFIED",
        }),
      );

      await mintUserTrackingLink({
        apiUrl: base.apiUrl,
        deeplink: base.deeplink,
        merchantId: base.merchantId,
        offerId: base.offerId,
        onFallback: (reason, detail) =>
          calls.push({ reason, code: detail?.code }),
        requestIdentity: REQUEST_IDENTITY,
      });

      expect(calls).toEqual([
        {
          reason: "destination_mismatch",
          code: "AFFILIATE_DESTINATION_UNVERIFIED",
        },
      ]);
    });

    it("leaves a bare 422 as offer_unavailable so a disabled offer is not relabelled", async () => {
      const reasons: string[] = [];
      sharedClientMocks.post.mockRejectedValue(
        Object.assign(new Error("HTTP 422"), { status: 422 }),
      );

      await mintUserTrackingLink({
        apiUrl: base.apiUrl,
        deeplink: base.deeplink,
        merchantId: base.merchantId,
        offerId: base.offerId,
        onFallback: (reason) => reasons.push(reason),
        requestIdentity: REQUEST_IDENTITY,
      });

      expect(reasons).toEqual(["offer_unavailable"]);
    });

    it.each([["RATE_LIMITED"], ["PROVIDER_RATE_LIMITED"]])(
      "given the shared client rejects 429 with code %s > carries the code in the fallback detail",
      async (code) => {
        // Both our own RateLimitGuard and Involve's provider cap return 429; the
        // API error `code` is the only signal that tells the two apart, so it must
        // reach the fail-closed caller for the fingerprint split.
        const calls: Array<{
          reason: string;
          detail?: { status?: number; code?: string };
        }> = [];
        sharedClientMocks.post.mockRejectedValue(
          Object.assign(new Error("HTTP 429"), { status: 429, code }),
        );

        await mintUserTrackingLink({
          apiUrl: base.apiUrl,
          deeplink: base.deeplink,
          merchantId: base.merchantId,
          offerId: base.offerId,
          onFallback: (reason, detail) => calls.push({ reason, detail }),
          requestIdentity: REQUEST_IDENTITY,
        });

        expect(calls).toEqual([
          { reason: "rate_limited", detail: { status: 429, code } },
        ]);
      },
    );

    it("given a 429 with no API code (raw-fetch seam) > omits code from the detail", async () => {
      const calls: Array<{
        reason: string;
        detail?: { status?: number; code?: string };
      }> = [];
      await mintUserTrackingLink({
        ...base,
        fetchImpl: vi.fn().mockResolvedValue({ ok: false, status: 429 }),
        onFallback: (reason, detail) => calls.push({ reason, detail }),
      });
      expect(calls).toEqual([
        { reason: "rate_limited", detail: { status: 429 } },
      ]);
    });

    // #1243: the guard now says WHICH bucket rejected + the retry window. Both
    // ride ApiError -> the fallback detail so a self-inflicted 429 is decidable
    // per occurrence (per-member `principal` cap vs shared `client-fallback`).
    it("given the shared client rejects 429 with bucket + retry-after > carries both in the fallback detail", async () => {
      const calls: Array<{ reason: string; detail?: MintFallbackDetail }> = [];
      sharedClientMocks.post.mockRejectedValue(
        Object.assign(new Error("HTTP 429"), {
          status: 429,
          code: "RATE_LIMITED",
          bucket: "client-fallback:edge-unverified",
          retryAfterSeconds: 42,
        }),
      );

      await mintUserTrackingLink({
        apiUrl: base.apiUrl,
        deeplink: base.deeplink,
        merchantId: base.merchantId,
        offerId: base.offerId,
        onFallback: (reason, detail) => calls.push({ reason, detail }),
        requestIdentity: REQUEST_IDENTITY,
      });

      expect(calls).toEqual([
        {
          reason: "rate_limited",
          detail: {
            status: 429,
            code: "RATE_LIMITED",
            bucket: "client-fallback:edge-unverified",
            retryAfterSeconds: 42,
          },
        },
      ]);
    });

    // #3041 — the mint answers 504 MAINTENANCE during a window. The shared
    // client's ApiError carries the code and the retry window; both must reach
    // the caller so Shop Now and GoGoLink show the maintenance sentence.
    it("#3041 > given the mint is refused for maintenance > reports maintenance with the retry window", async () => {
      const calls: Array<{ reason: string; detail?: MintFallbackDetail }> = [];
      sharedClientMocks.post.mockRejectedValue(
        new ApiError("x", 504, "MAINTENANCE", 60),
      );

      await expect(
        mintUserTrackingLink({
          apiUrl: base.apiUrl,
          deeplink: base.deeplink,
          merchantId: base.merchantId,
          offerId: base.offerId,
          onFallback: (reason, detail) => calls.push({ reason, detail }),
          requestIdentity: REQUEST_IDENTITY,
        }),
      ).resolves.toBeNull();

      expect(calls).toEqual([
        {
          reason: "maintenance",
          detail: { status: 504, code: "MAINTENANCE", retryAfterSeconds: 60 },
        },
      ]);
    });

    it("given a 429 with a malformed bucket > drops it rather than forwarding into telemetry", async () => {
      const calls: Array<{ reason: string; detail?: MintFallbackDetail }> = [];
      sharedClientMocks.post.mockRejectedValue(
        Object.assign(new Error("HTTP 429"), {
          status: 429,
          code: "RATE_LIMITED",
          bucket: "Robert'); DROP TABLE buckets;--",
          retryAfterSeconds: -1,
        }),
      );

      await mintUserTrackingLink({
        apiUrl: base.apiUrl,
        deeplink: base.deeplink,
        merchantId: base.merchantId,
        offerId: base.offerId,
        onFallback: (reason, detail) => calls.push({ reason, detail }),
        requestIdentity: REQUEST_IDENTITY,
      });

      expect(calls).toEqual([
        {
          reason: "rate_limited",
          detail: { status: 429, code: "RATE_LIMITED" },
        },
      ]);
    });

    it("given the shared client classifies a status-0 failure > reports network_error", async () => {
      const reasons: string[] = [];
      sharedClientMocks.post.mockRejectedValue(
        Object.assign(new Error("Network request failed"), {
          code: "NETWORK_ERROR",
          status: 0,
        }),
      );

      await mintUserTrackingLink({
        apiUrl: base.apiUrl,
        deeplink: base.deeplink,
        merchantId: base.merchantId,
        offerId: base.offerId,
        onFallback: (reason) => reasons.push(reason),
        requestIdentity: REQUEST_IDENTITY,
      });

      expect(reasons).toEqual(["network_error"]);
    });

    it("given the shared authenticated request stalls > reports timeout", async () => {
      vi.useFakeTimers();
      try {
        const reasons: string[] = [];
        let runtimeSignal: AbortSignal | undefined;
        sharedClientMocks.post.mockImplementation(
          (
            _path: string,
            _body: unknown,
            _headers: unknown,
            requestOptions?: { signal?: AbortSignal },
          ) =>
            new Promise((_resolve, reject) => {
              runtimeSignal = requestOptions?.signal;
              runtimeSignal?.addEventListener("abort", () => {
                reject(
                  new DOMException("The operation was aborted.", "AbortError"),
                );
              });
            }),
        );

        const pending = mintUserTrackingLink({
          apiUrl: base.apiUrl,
          deeplink: base.deeplink,
          merchantId: base.merchantId,
          offerId: base.offerId,
          onFallback: (reason) => reasons.push(reason),
          requestIdentity: REQUEST_IDENTITY,
          timeoutMs: 2500,
        });
        await vi.advanceTimersByTimeAsync(2500);

        await expect(pending).resolves.toBeNull();
        expect(reasons).toEqual(["timeout"]);
        expect(runtimeSignal?.aborted).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it("given a rejected fetch > reports network_error", async () => {
      const reasons: string[] = [];
      await mintUserTrackingLink({
        ...base,
        fetchImpl: vi.fn().mockRejectedValue(new Error("offline")),
        onFallback: (reason) => reasons.push(reason),
      });
      expect(reasons).toEqual(["network_error"]);
    });

    it("given an abort > reports timeout, not network_error", async () => {
      const reasons: string[] = [];
      const abortError = new Error("aborted");
      abortError.name = "AbortError";
      await mintUserTrackingLink({
        ...base,
        fetchImpl: vi.fn().mockRejectedValue(abortError),
        onFallback: (reason) => reasons.push(reason),
      });
      expect(reasons).toEqual(["timeout"]);
    });

    it("given a minted url that fails validation > reports invalid_url", async () => {
      const reasons: string[] = [];
      await mintUserTrackingLink({
        ...base,
        fetchImpl: vi.fn().mockResolvedValue({
          ok: true,
          json: () => Promise.resolve({ deeplink: "javascript:alert(1)" }),
        }),
        onFallback: (reason) => reasons.push(reason),
      });
      expect(reasons).toEqual(["invalid_url"]);
    });

    it("given a successful mint > reports no fallback at all", async () => {
      const reasons: string[] = [];
      const result = await mintUserTrackingLink({
        ...base,
        fetchImpl: vi.fn().mockResolvedValue({
          ok: true,
          json: () => Promise.resolve({ deeplink: "https://tracking.test/x" }),
        }),
        onFallback: (reason) => reasons.push(reason),
      });
      expect(result).toBe("https://tracking.test/x");
      expect(reasons).toEqual([]);
    });

    it("given no callback supplied > still returns null without throwing", async () => {
      await expect(
        mintUserTrackingLink({
          ...base,
          fetchImpl: vi.fn().mockRejectedValue(new Error("offline")),
        }),
      ).resolves.toBeNull();
    });
  });
});

/**
 * #711 — an Xtra click-out never mints, so the API has no record that we sent
 * this user anywhere. The postback attribution gate reads a missing record as an
 * unattributable claim and quarantines the conversion, which costs the member
 * their cashback. This call is what supplies the missing evidence.
 */
const SERVER_XTRA_LINK =
  "https://invl.me/aff_m?offer_id=5031&aff_sub=user_id%3A68bf99fed9667685c1637607";

describe("registerXtraClick", () => {
  const BASE_CLICK = {
    accessToken: "backend-jwt",
    apiUrl: "https://api-staging.gogocash.co",
    offerId: 5031,
    xtraShopId: 2422275,
    requestIdentity: REQUEST_IDENTITY,
  };

  beforeEach(() => {
    sharedClientMocks.getSharedMobileApiClient.mockReset();
    sharedClientMocks.post.mockReset();
    sharedClientMocks.getSharedMobileApiClient.mockResolvedValue({
      post: sharedClientMocks.post,
    });
  });

  /*
   * #1390 — the Xtra branch was the last mint path with no `onFallback`. Its
   * bare `catch { return null }` swallowed the ApiError, so `status` never
   * reached `fallbackReasonForStatus` and the ONLY thing Shop Detail could say
   * was its hardcoded "network_error". `mintFailureKind` maps that to
   * "transient", which is retryable — so an Involve Xtra member behind a Terms
   * gate got "Trying again usually works" above a Try again button that
   * re-fired the same 428 forever, on the very screen #1402 fixed.
   *
   * Mirrors the manual-activation table above deliberately: these three mint
   * paths share Shop Detail's fingerprint emitter, so they must classify a
   * status identically or the wall's copy depends on which branch was taken.
   */
  it.each([
    [401, "unauthorized"],
    [428, "terms_required"],
    [429, "rate_limited"],
    [503, "server_error"],
  ])(
    "#1390 > given Xtra click registration HTTP %i > reports %s with the status attached",
    async (status, expectedReason) => {
      const calls: Array<{ reason: string; status?: number }> = [];
      sharedClientMocks.post.mockRejectedValue(
        Object.assign(new Error(`HTTP ${status}`), { status }),
      );

      await registerXtraClick({
        apiUrl: BASE_CLICK.apiUrl,
        offerId: BASE_CLICK.offerId,
        xtraShopId: BASE_CLICK.xtraShopId,
        onFallback: (reason, detail) =>
          calls.push({ reason, status: detail?.status }),
        requestIdentity: REQUEST_IDENTITY,
      });

      expect(calls).toEqual([{ reason: expectedReason, status }]);
    },
  );

  /*
   * #3041 — this branch classified on the status alone, so a 504 maintenance
   * refusal from /involve/xtra-click read as a plain server_error while the
   * sibling mint paths read the code. Same ladder as they use, so the wall's
   * copy never depends on which branch the shop took.
   */
  it("#3041 > given Xtra click registration refused for maintenance > reports maintenance with the retry window", async () => {
    const calls: Array<{ reason: string; detail?: MintFallbackDetail }> = [];
    sharedClientMocks.post.mockRejectedValue(
      new ApiError("x", 504, "MAINTENANCE", 60),
    );

    await expect(
      registerXtraClick({
        apiUrl: BASE_CLICK.apiUrl,
        offerId: BASE_CLICK.offerId,
        xtraShopId: BASE_CLICK.xtraShopId,
        onFallback: (reason, detail) => calls.push({ reason, detail }),
        requestIdentity: REQUEST_IDENTITY,
      }),
    ).resolves.toBeNull();

    expect(calls).toEqual([
      {
        reason: "maintenance",
        detail: { status: 504, code: "MAINTENANCE", retryAfterSeconds: 60 },
      },
    ]);
  });

  it("#1390 > given a successful Xtra click registration > reports no fallback", async () => {
    const onFallback = vi.fn();
    sharedClientMocks.post.mockResolvedValue({ deeplink: SERVER_XTRA_LINK });

    await registerXtraClick({
      apiUrl: BASE_CLICK.apiUrl,
      offerId: BASE_CLICK.offerId,
      xtraShopId: BASE_CLICK.xtraShopId,
      onFallback,
      requestIdentity: REQUEST_IDENTITY,
    });

    expect(onFallback).not.toHaveBeenCalled();
  });

  it("posts only the offer and exact Xtra shop ids — the user and URL are server-derived", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      json: async () => ({ deeplink: SERVER_XTRA_LINK }),
      ok: true,
    });

    await registerXtraClick({ ...BASE_CLICK, fetchImpl });

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api-staging.gogocash.co/involve/xtra-click");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer backend-jwt");
    // A user id in the body would be ignored by the API, but sending one at all
    // invites someone to wire it up later. Keep the payload minimal.
    expect(JSON.parse(init.body)).toEqual({
      offer_id: 5031,
      shop_id: 2422275,
    });
  });

  it("uses the shared authenticated client so a stale session snapshot cannot skip click registration", async () => {
    // Money path: Xtra opens only the member link returned by registration.
    // A frozen accessToken + raw fetch 401s after the backend JWT expires
    // while the UI still looks signed in (hasUsableMobileSessionToken only checks
    // non-empty). Missing xtra_click evidence → hasIssuedMint false → quarantine.
    // Runtime must re-read auth through the shared client, like mint does.
    sharedClientMocks.post.mockResolvedValue({ deeplink: SERVER_XTRA_LINK });

    await expect(
      registerXtraClick({
        accessToken: "expired-backend-jwt",
        apiUrl: BASE_CLICK.apiUrl,
        offerId: BASE_CLICK.offerId,
        requestIdentity: REQUEST_IDENTITY,
        xtraShopId: BASE_CLICK.xtraShopId,
      }),
    ).resolves.toBe(SERVER_XTRA_LINK);

    expect(sharedClientMocks.getSharedMobileApiClient).toHaveBeenCalledWith(
      BASE_CLICK.apiUrl,
    );
    expect(sharedClientMocks.post).toHaveBeenCalledWith(
      "/involve/xtra-click",
      { offer_id: 5031, shop_id: 2422275 },
      undefined,
      {
        expectedSessionIdentity: REQUEST_IDENTITY,
        signal: expect.any(AbortSignal),
      },
    );
  });

  it("returns the server-owned member link on success", async () => {
    await expect(
      registerXtraClick({
        ...BASE_CLICK,
        fetchImpl: vi.fn().mockResolvedValue({
          json: async () => ({ deeplink: SERVER_XTRA_LINK }),
          ok: true,
        }),
      }),
    ).resolves.toBe(SERVER_XTRA_LINK);
  });

  it("given no access token > skips the call entirely (a guest has no account to credit)", async () => {
    const fetchImpl = vi.fn();

    await expect(
      registerXtraClick({ ...BASE_CLICK, accessToken: undefined, fetchImpl }),
    ).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("given a missing offer id > skips the call (nothing to key attribution on)", async () => {
    const fetchImpl = vi.fn();

    await expect(
      registerXtraClick({ ...BASE_CLICK, offerId: undefined, fetchImpl }),
    ).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("given a missing exact Xtra shop id > skips the call rather than opening the parent offer", async () => {
    const fetchImpl = vi.fn();

    await expect(
      registerXtraClick({ ...BASE_CLICK, xtraShopId: undefined, fetchImpl }),
    ).resolves.toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("given the network fails > resolves null instead of throwing", async () => {
    await expect(
      registerXtraClick({
        ...BASE_CLICK,
        fetchImpl: vi.fn().mockRejectedValue(new Error("offline")),
      }),
    ).resolves.toBeNull();
  });

  it("given a non-2xx response > resolves null", async () => {
    await expect(
      registerXtraClick({
        ...BASE_CLICK,
        fetchImpl: vi.fn().mockResolvedValue({ ok: false, status: 429 }),
      }),
    ).resolves.toBeNull();
  });

  // The failure assertions above all run the injected fetch seam, which is not
  // the path a click-out takes. These cover the same failures on the runtime
  // shared-client path, where a wrong answer costs the member their cashback.
  it.each([
    [401, "an expired backend JWT"],
    [429, "a rate limit"],
    [502, "a server error"],
  ])(
    "given the shared client rejects HTTP %i (%s) > resolves null so the caller blocks the redirect",
    async (status) => {
      sharedClientMocks.post.mockRejectedValue(
        Object.assign(new Error(`HTTP ${status}`), { status }),
      );

      await expect(
        registerXtraClick({
          apiUrl: BASE_CLICK.apiUrl,
          offerId: BASE_CLICK.offerId,
          requestIdentity: REQUEST_IDENTITY,
          xtraShopId: BASE_CLICK.xtraShopId,
        }),
      ).resolves.toBeNull();
      expect(sharedClientMocks.post).toHaveBeenCalledTimes(1);
    },
  );

  it("given no session store on this platform > resolves null without posting", async () => {
    // getSharedMobileApiClient resolves null when the platform has no session
    // store. Registering without auth would be attributed to nobody, so the
    // only honest answer is null — never an optimistic member link.
    sharedClientMocks.getSharedMobileApiClient.mockResolvedValue(null);

    await expect(
      registerXtraClick({
        apiUrl: BASE_CLICK.apiUrl,
        offerId: BASE_CLICK.offerId,
        requestIdentity: REQUEST_IDENTITY,
        xtraShopId: BASE_CLICK.xtraShopId,
      }),
    ).resolves.toBeNull();
    expect(sharedClientMocks.post).not.toHaveBeenCalled();
  });
});

describe("registerXtraClick timeout", () => {
  const BASE_CLICK = {
    accessToken: "backend-jwt",
    apiUrl: "https://api-staging.gogocash.co",
    offerId: 5031,
    xtraShopId: 2422275,
  };

  it("given a request that never settles > aborts at timeoutMs and resolves null", async () => {
    // Fires unawaited during a navigation, so a hung request is never surfaced
    // by anything: without a bound it stays pending forever and the caller's
    // `.then` never runs, so a lost attribution is silently NOT reported. The
    // abort converts that silence into `null`, which the shop-detail screen
    // turns into a captureHandledException.
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn(
        (_url: string, init?: { signal?: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(
                new DOMException("The operation was aborted.", "AbortError"),
              );
            });
          }),
      );
      const pending = registerXtraClick({
        ...BASE_CLICK,
        fetchImpl: fetchImpl as unknown as typeof fetch,
        timeoutMs: 10_000,
      });
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(pending).resolves.toBeNull();
      expect(
        (fetchImpl.mock.calls[0][1] as { signal?: AbortSignal }).signal,
      ).toBeInstanceOf(AbortSignal);
    } finally {
      vi.useRealTimers();
    }
  });

  it("given a fast success > clears the timer and returns the member link", async () => {
    await expect(
      registerXtraClick({
        ...BASE_CLICK,
        fetchImpl: vi.fn().mockResolvedValue({
          json: async () => ({ deeplink: SERVER_XTRA_LINK }),
          ok: true,
        }),
        timeoutMs: 10_000,
      }),
    ).resolves.toBe(SERVER_XTRA_LINK);
  });

  it("given the shared client never resolves > still settles at timeoutMs", async () => {
    // The bound cannot come from the AbortController alone. On the shared-client
    // path the session-store read, the consent id and the Firebase token refresh
    // all resolve before any fetch exists to abort, so a stall there swallows the
    // abort and leaves this pending forever — the caller's `.then` never runs and
    // the lost attribution is never reported. Same silent failure the fetch-seam
    // test above exists to rule out, one layer earlier.
    vi.useFakeTimers();
    try {
      sharedClientMocks.getSharedMobileApiClient.mockReset();
      sharedClientMocks.post.mockReset();
      sharedClientMocks.getSharedMobileApiClient.mockReturnValue(
        new Promise(() => {}),
      );

      const pending = registerXtraClick({
        apiUrl: BASE_CLICK.apiUrl,
        offerId: BASE_CLICK.offerId,
        requestIdentity: REQUEST_IDENTITY,
        xtraShopId: BASE_CLICK.xtraShopId,
        timeoutMs: 10_000,
      });

      await vi.advanceTimersByTimeAsync(10_000);
      await expect(pending).resolves.toBeNull();
      expect(sharedClientMocks.post).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("mintFallbackFingerprint", () => {
  // #1243 — a 429 is the one status the bare number cannot triage: our own
  // RateLimitGuard and Involve's provider cap both return it, and the remedies
  // are opposite (widen our budget vs page about the provider).
  it.each([
    ["RATE_LIMITED", "affiliate_mint_fallback:rate_limited:self"],
    ["PROVIDER_RATE_LIMITED", "affiliate_mint_fallback:rate_limited:provider"],
  ])(
    "given a 429 with code %s > names the throttling layer",
    (code, expected) => {
      expect(
        mintFallbackFingerprint("rate_limited", { status: 429, code }),
      ).toBe(expected);
    },
  );

  it.each([[undefined], ["SOMETHING_ELSE"]])(
    "given a 429 whose code is %s > buckets as :unknown, never bare",
    (code) => {
      expect(
        mintFallbackFingerprint("rate_limited", { status: 429, code }),
      ).toBe("affiliate_mint_fallback:rate_limited:unknown");
    },
  );

  // #1262 — server_error spanned a mis-rendered upstream failure (500), a
  // provider rejection (502), and the provider_started reservation fence (503).
  // One issue for three causes with three different remedies is unactionable.
  it.each([
    [500, "affiliate_mint_fallback:server_error:500"],
    [502, "affiliate_mint_fallback:server_error:502"],
    [503, "affiliate_mint_fallback:server_error:503"],
  ])("given a %i server error > splits by status", (status, expected) => {
    expect(mintFallbackFingerprint("server_error", { status })).toBe(expected);
  });

  it("given a server error with no status > stays bare rather than inventing a bucket", () => {
    expect(mintFallbackFingerprint("server_error")).toBe(
      "affiliate_mint_fallback:server_error",
    );
  });

  // The load-bearing negative: widening the split would silently re-group every
  // other reason's existing PostHog issues, which is the exact failure the
  // per-reason fingerprint was introduced to prevent.
  it.each([
    ["timeout"],
    ["network_error"],
    ["invalid_url"],
    ["unauthorized"],
    ["http_error"],
    ["missing_auth"],
    ["missing_ids"],
  ] as const)(
    "leaves the %s fingerprint bare even when a status is present",
    (reason) => {
      expect(mintFallbackFingerprint(reason, { status: 503 })).toBe(
        `affiliate_mint_fallback:${reason}`,
      );
    },
  );
});

// #1331 — a slow provider must not wall the member at the request cap. The API
// answers `{ pending: true }` (202) and keeps minting; the client polls the
// cache-only status read and only walls at its own, far more generous deadline.
describe("mintUserTrackingLink pending + poll (#1331)", () => {
  beforeEach(() => {
    sharedClientMocks.getSharedMobileApiClient.mockReset();
    sharedClientMocks.post.mockReset();
    sharedClientMocks.getSharedMobileApiClient.mockResolvedValue({
      post: sharedClientMocks.post,
    });
  });

  it("polls the status route and resolves the link the background mint produced", async () => {
    sharedClientMocks.post
      .mockResolvedValueOnce({ pending: true })
      .mockResolvedValueOnce({ pending: true })
      .mockResolvedValueOnce({ deeplink: "https://invl.me/late-but-tracked" });
    const onFallback = vi.fn();

    await expect(
      mintUserTrackingLink({ ...BASE, onFallback, pollDeadlineMs: 5_000 }),
    ).resolves.toBe("https://invl.me/late-but-tracked");

    // The mint POST, then status reads against the poll route with the same body.
    expect(sharedClientMocks.post.mock.calls[0][0]).toBe(
      "/affiliate/tracking-link",
    );
    expect(sharedClientMocks.post.mock.calls[1][0]).toBe(
      "/affiliate/tracking-link/status",
    );
    expect(sharedClientMocks.post.mock.calls[1][1]).toEqual(
      sharedClientMocks.post.mock.calls[0][1],
    );
    // Pending is not a failure — nothing may be reported while we wait.
    expect(onFallback).not.toHaveBeenCalled();
  });

  it("reports the retryable timeout when the deadline passes with the mint still pending", async () => {
    sharedClientMocks.post.mockResolvedValue({ pending: true });
    const onFallback = vi.fn();

    await expect(
      mintUserTrackingLink({ ...BASE, onFallback, pollDeadlineMs: 60 }),
    ).resolves.toBeNull();

    // `timeout` classifies as the retryable `transient` wall, so the member's
    // "Try again" lands on the by-then-populated cache.
    expect(onFallback).toHaveBeenCalledWith("timeout");
  });

  it("surfaces a terminal status error from the poll instead of waiting it out", async () => {
    sharedClientMocks.post
      .mockResolvedValueOnce({ pending: true })
      .mockRejectedValueOnce(Object.assign(new Error("gate"), { status: 428 }));
    const onFallback = vi.fn();

    await expect(
      mintUserTrackingLink({ ...BASE, onFallback, pollDeadlineMs: 5_000 }),
    ).resolves.toBeNull();

    // A consent gate is not a slow mint: it must reach the consent wall.
    expect(onFallback).toHaveBeenCalledWith("terms_required", { status: 428 });
  });

  // #3041 — a window can open while a mint is still pending, so the status
  // read is refused too. That refusal is terminal for this attempt and must
  // reach the caller as maintenance, not be waited out as a slow mint.
  it("#3041 > given the status poll is refused for maintenance > reports maintenance with the retry window", async () => {
    sharedClientMocks.post
      .mockResolvedValueOnce({ pending: true })
      .mockRejectedValueOnce(new ApiError("x", 504, "MAINTENANCE", 60));
    const onFallback = vi.fn();

    await expect(
      mintUserTrackingLink({ ...BASE, onFallback, pollDeadlineMs: 5_000 }),
    ).resolves.toBeNull();

    expect(sharedClientMocks.post.mock.calls[1][0]).toBe(
      "/affiliate/tracking-link/status",
    );
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(onFallback).toHaveBeenCalledWith("maintenance", {
      status: 504,
      code: "MAINTENANCE",
      retryAfterSeconds: 60,
    });
  });

  it("never polls when the mint answers with a link on the first call", async () => {
    sharedClientMocks.post.mockResolvedValueOnce({
      deeplink: "https://invl.me/cached",
    });

    await expect(mintUserTrackingLink({ ...BASE })).resolves.toBe(
      "https://invl.me/cached",
    );
    expect(sharedClientMocks.post).toHaveBeenCalledTimes(1);
  });
});

describe("shouldReportMintFallbackException", () => {
  it("keeps provider/server faults on Error Tracking", () => {
    expect(shouldReportMintFallbackException("server_error", { status: 503 })).toBe(
      true,
    );
    expect(
      shouldReportMintFallbackException("rate_limited", {
        status: 429,
        code: "PROVIDER_RATE_LIMITED",
      }),
    ).toBe(true);
    expect(shouldReportMintFallbackException("offer_unavailable")).toBe(true);
    expect(shouldReportMintFallbackException("invalid_url")).toBe(true);
  });

  it("demotes member/device outcomes to analytics-only", () => {
    expect(shouldReportMintFallbackException("network_error")).toBe(false);
    expect(shouldReportMintFallbackException("timeout")).toBe(false);
    expect(shouldReportMintFallbackException("terms_required")).toBe(false);
    expect(shouldReportMintFallbackException("missing_auth")).toBe(false);
    expect(shouldReportMintFallbackException("unauthorized")).toBe(false);
    expect(
      shouldReportMintFallbackException("rate_limited", {
        status: 429,
        code: "RATE_LIMITED",
      }),
    ).toBe(false);
    expect(shouldReportMintFallbackException("quota_rationed")).toBe(false);
  });

  // #3041 — a maintenance window is planned. Paging on it would open one issue
  // per member who tapped Shop Now during the window, with no stack to fix.
  it("keeps a maintenance refusal off Error Tracking", () => {
    expect(
      shouldReportMintFallbackException("maintenance", {
        status: 504,
        code: "MAINTENANCE",
      }),
    ).toBe(false);
  });
});
