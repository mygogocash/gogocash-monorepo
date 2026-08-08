import { afterEach, describe, expect, it, vi } from "vitest";

import {
  fetchGoLinkPreview,
  hasGoLinkProductPreview,
} from "@mobile/api/golinkPreview";

describe("fetchGoLinkPreview", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("given a successful preview response > then returns OG fields", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        title: "LA GLACE Pads",
        imageUrl: "https://cdn.example/p.jpg",
        description: "toner",
        price: "290 THB",
      }),
    });

    await expect(
      fetchGoLinkPreview({
        apiUrl: "https://api.example",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        url: "https://s.shopee.co.th/abc",
      }),
    ).resolves.toEqual({
      title: "LA GLACE Pads",
      imageUrl: "https://cdn.example/p.jpg",
      description: "toner",
      price: "290 THB",
      // #1410 — absent from this fixture's payload, so null. The client must
      // not invent a destination when the server did not report one.
      resolvedUrl: null,
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.example/golink/preview",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ url: "https://s.shopee.co.th/abc" }),
      }),
    );
  });

  it("given a network or HTTP failure > then returns empty fields (merchant fallback)", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("network"));
    await expect(
      fetchGoLinkPreview({
        apiUrl: "https://api.example",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        url: "https://s.shopee.co.th/abc",
      }),
    ).resolves.toEqual({
      title: null,
      imageUrl: null,
      description: null,
      price: null,
      resolvedUrl: null,
    });
  });

  /**
   * #1410 — the field the mint depends on. Pinned here because a silent drop in
   * this parser would put the short link back on the wire with every test above
   * still green, which is exactly how the original defect stayed invisible.
   */
  it("given a resolvedUrl in the payload > then surfaces it for the mint", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          title: "Product",
          resolvedUrl: "https://shopee.co.th/opaanlp/33910323/46611519741",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    ) as unknown as typeof fetch;

    await expect(
      fetchGoLinkPreview({
        apiUrl: "https://api.example",
        fetchImpl,
        url: "https://s.shopee.co.th/3LPkLZg1iP",
      }),
    ).resolves.toEqual(
      expect.objectContaining({
        resolvedUrl: "https://shopee.co.th/opaanlp/33910323/46611519741",
      }),
    );
  });

  it("given a non-string resolvedUrl > then drops it rather than passing it on", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ title: "Product", resolvedUrl: 42 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ) as unknown as typeof fetch;

    await expect(
      fetchGoLinkPreview({
        apiUrl: "https://api.example",
        fetchImpl,
        url: "https://s.shopee.co.th/3LPkLZg1iP",
      }),
    ).resolves.toEqual(expect.objectContaining({ resolvedUrl: null }));
  });

  it("hasGoLinkProductPreview > given any product field > then true", () => {
    expect(hasGoLinkProductPreview({ title: "x", imageUrl: null, description: null, price: null, resolvedUrl: null })).toBe(
      true,
    );
    expect(
      hasGoLinkProductPreview({ title: null, imageUrl: null, description: null, price: null, resolvedUrl: null }),
    ).toBe(false);
  });
});
