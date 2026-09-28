import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useGoLinkResolution } from "@mobile/features/useGoLinkResolution";

/*
 * #2587 slice 0 — measure the GoGoLink funnel.
 *
 * Nobody could say what share of pastes earn: the hook settled on a status
 * and told no one. Each settled resolution must now emit exactly one
 * `golink_paste_resolved` event carrying the status and the brand token, so the
 * unmatched share (coverage work) can be weighed against the unresolved share
 * (link walking) before either is funded. No URL ever rides on the event.
 */

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api-staging.gogocash.co",
  }),
}));

vi.mock("@mobile/i18n/LocaleProvider", () => ({
  useLocale: () => ({ region: "TH" }),
  useRegion: () => ({ region: "TH" }),
}));

const { fetchGoLinkPreview, trackGoLinkPasteResolved } = vi.hoisted(() => ({
  fetchGoLinkPreview: vi.fn(async () => ({
    title: null as string | null,
    imageUrl: null as string | null,
    description: null as string | null,
    price: null as string | null,
    resolvedUrl: null as string | null,
  })),
  trackGoLinkPasteResolved: vi.fn(),
}));

vi.mock("@mobile/api/golinkPreview", () => ({ fetchGoLinkPreview }));

vi.mock("@mobile/analytics/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/analytics/events")>()),
  trackGoLinkPasteResolved,
}));

const PARENT_OFFER = {
  _id: "parent-shopee",
  offer_name: "Shopee",
  offer_name_display: "Shopee",
  merchant_domains: ["shopee.co.th"],
  commission_rate: "0.29",
};

function stubCatalog(options: { offers?: unknown[]; fail?: boolean } = {}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL) => {
      if (options.fail) {
        throw new Error("network down");
      }
      if (String(url).includes("/explore/shops")) {
        return {
          json: async () => ({ data: [] }),
          ok: true,
          status: 200,
        } as unknown as Response;
      }
      return {
        json: async () => ({ data: options.offers ?? [PARENT_OFFER] }),
        ok: true,
        status: 200,
      } as unknown as Response;
    }),
  );
}

async function settle(href: string) {
  const hook = renderHook(() => useGoLinkResolution(true, href));
  await waitFor(() =>
    expect(hook.result.current.match.status).not.toBe("loading"),
  );
  await waitFor(() => expect(trackGoLinkPasteResolved).toHaveBeenCalled());
  return hook;
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe("useGoLinkResolution — golink_paste_resolved (#2587 slice 0)", () => {
  it("given a matched shop link > then emits one matched event with the brand token", async () => {
    stubCatalog();

    const hook = await settle("https://shopee.co.th/shop/123456");

    expect(hook.result.current.match.status).toBe("matched");
    expect(trackGoLinkPasteResolved).toHaveBeenCalledTimes(1);
    expect(trackGoLinkPasteResolved).toHaveBeenCalledWith({
      status: "matched",
      brandToken: "shopee",
      isXtra: false,
      wasShortLink: false,
    });
  });

  it("given a host with no catalog offer > then reports unmatched / no_catalog_match", async () => {
    stubCatalog({ offers: [] });

    await settle("https://www.konvy.com/product/123");

    expect(trackGoLinkPasteResolved).toHaveBeenCalledWith({
      status: "unmatched",
      brandToken: "konvy",
      unmatchedReason: "no_catalog_match",
      wasShortLink: false,
    });
  });

  it("given a host with no brand token > then reports unmatched / no_brand_token", async () => {
    stubCatalog();

    await settle("https://ab.co/x");

    expect(trackGoLinkPasteResolved).toHaveBeenCalledWith({
      status: "unmatched",
      brandToken: null,
      unmatchedReason: "no_brand_token",
      wasShortLink: false,
    });
  });

  it("given the catalog request throws > then reports unmatched / resolution_error, not no_catalog_match", async () => {
    stubCatalog({ fail: true });

    await settle("https://shopee.co.th/shop/123456");

    expect(trackGoLinkPasteResolved).toHaveBeenCalledWith({
      status: "unmatched",
      brandToken: "shopee",
      unmatchedReason: "resolution_error",
      wasShortLink: false,
    });
  });

  it("given a short link the walk cannot expand > then reports link_unresolved as a short link", async () => {
    stubCatalog();

    await settle("https://s.shopee.co.th/3LPkLZg1iP");

    expect(trackGoLinkPasteResolved).toHaveBeenCalledWith({
      status: "link_unresolved",
      brandToken: "shopee",
      wasShortLink: true,
    });
  });

  it("given the tracker throws > then the resolution still settles on matched", async () => {
    stubCatalog();
    trackGoLinkPasteResolved.mockImplementationOnce(() => {
      throw new Error("analytics down");
    });

    const hook = await settle("https://shopee.co.th/shop/123456");

    // Telemetry is best-effort: a throw must not fall into the resolver's
    // catch and turn an earning paste into "not supported".
    expect(hook.result.current.match.status).toBe("matched");
    expect(hook.result.current.match.offer).not.toBeNull();
  });

  it("given the same href re-renders > then does not emit a second event", async () => {
    stubCatalog();

    const hook = await settle("https://shopee.co.th/shop/123456");
    hook.rerender();
    hook.rerender();

    expect(trackGoLinkPasteResolved).toHaveBeenCalledTimes(1);
  });
});
