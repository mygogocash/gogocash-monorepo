import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #2587 — founder decision 2026-10-03: POST /golink/preview requires sign-in
 * (enforced by the API while GOLINK_PREVIEW_REQUIRE_SIGNIN=1). The preview
 * used to go out on a bare fetch with no Authorization header, so with the
 * flag on every member paste would come back 401 and quietly degrade. Production callers (no injected fetch) now post through the shared
 * authenticated client: the member's session token, one refresh retry on a
 * 401, and the same session handling as every other member API.
 */

const { getSharedMobileApiClient, post } = vi.hoisted(() => {
  const post = vi.fn();
  return {
    post,
    getSharedMobileApiClient: vi.fn(async () => ({ post })),
  };
});

vi.mock("@mobile/api/sharedClient", () => ({ getSharedMobileApiClient }));

import {
  fetchGoLinkPreview,
  fetchGoLinkServerResolution,
} from "@mobile/api/golinkPreview";

const EMPTY = {
  title: null,
  imageUrl: null,
  description: null,
  price: null,
  resolvedUrl: null,
};

const DECISION = {
  status: "unmatched",
  reason: "no_catalog_match",
  brand_token: "example",
  was_short_link: false,
  destination_url: "https://example.co.th/",
  offer: null,
};

const bareFetch = vi.fn();

beforeEach(() => {
  post.mockReset();
  getSharedMobileApiClient.mockClear();
  bareFetch.mockReset();
  vi.stubGlobal("fetch", bareFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchGoLinkPreview > authenticated transport", () => {
  it("posts through the shared authenticated client, never a bare fetch", async () => {
    post.mockResolvedValueOnce({
      title: "Serum",
      price: "199 THB",
      resolvedUrl: "https://shopee.co.th/opaanlp/1/2",
    });

    await expect(
      fetchGoLinkPreview({
        apiUrl: "https://api.example",
        url: " https://s.shopee.co.th/abc ",
      }),
    ).resolves.toEqual({
      ...EMPTY,
      title: "Serum",
      price: "199 THB",
      resolvedUrl: "https://shopee.co.th/opaanlp/1/2",
    });
    expect(getSharedMobileApiClient).toHaveBeenCalledWith("https://api.example");
    expect(post).toHaveBeenCalledWith("/golink/preview", {
      url: "https://s.shopee.co.th/abc",
    });
    expect(bareFetch).not.toHaveBeenCalled();
  });

  it("degrades to empty fields when the API refuses the request", async () => {
    post.mockRejectedValueOnce(
      Object.assign(new Error("Sign-in required"), { status: 401 }),
    );

    await expect(
      fetchGoLinkPreview({ apiUrl: "https://api.example", url: "https://shopee.co.th/" }),
    ).resolves.toEqual(EMPTY);
  });

  it("degrades to empty fields when no session store exists on this platform", async () => {
    getSharedMobileApiClient.mockResolvedValueOnce(null as never);

    await expect(
      fetchGoLinkPreview({ apiUrl: "https://api.example", url: "https://shopee.co.th/" }),
    ).resolves.toEqual(EMPTY);
    expect(bareFetch).not.toHaveBeenCalled();
  });
});

describe("fetchGoLinkServerResolution > authenticated transport", () => {
  it("posts resolve + country through the shared authenticated client", async () => {
    post.mockResolvedValueOnce({ ...EMPTY, decision: DECISION });

    const result = await fetchGoLinkServerResolution({
      apiUrl: "https://api.example",
      country: "th",
      url: "https://example.co.th/",
    });

    expect(post).toHaveBeenCalledWith("/golink/preview", {
      url: "https://example.co.th/",
      resolve: true,
      country: "TH",
    });
    expect(result?.decision).toEqual(
      expect.objectContaining({ status: "unmatched", reason: "no_catalog_match" }),
    );
    expect(bareFetch).not.toHaveBeenCalled();
  });

  it("returns null when the API refuses the request, so the client resolver takes over", async () => {
    post.mockRejectedValueOnce(
      Object.assign(new Error("Sign-in required"), { status: 401 }),
    );

    await expect(
      fetchGoLinkServerResolution({
        apiUrl: "https://api.example",
        url: "https://example.co.th/",
      }),
    ).resolves.toBeNull();
  });
});
