import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  buildOfferSearchPath,
  CATEGORY_OFFER_BROWSE_LIMIT,
} from "../account/searchResource";
import {
  DIRECTORY_OFFER_BROWSE_MAX_PAGES,
  fetchAllDirectoryOfferPages,
} from "../account/useDirectoryOfferBrowse";
import type { OfferListResponse } from "../api/catalogTypes";

const mobileRoot = path.resolve(__dirname, "..");

describe("directory offer browse (#462)", () => {
  it("buildOfferSearchPath > given no search > then requests the 80-offer browse page", () => {
    expect(
      buildOfferSearchPath({
        limit: CATEGORY_OFFER_BROWSE_LIMIT,
        page: 1,
      }),
    ).toContain(`limit=${CATEGORY_OFFER_BROWSE_LIMIT}`);
  });

  it("useDirectoryOfferBrowse > source pins browse limit and brand directory uses it", () => {
    const hookFile = readFileSync(
      path.join(mobileRoot, "account/useDirectoryOfferBrowse.ts"),
      "utf8",
    );
    const screenFile = readFileSync(
      path.join(mobileRoot, "screens/discovery/CustomerBrandDirectoryScreen.tsx"),
      "utf8",
    );

    expect(hookFile).toContain("CATEGORY_OFFER_BROWSE_LIMIT");
    expect(hookFile).toContain("buildOfferSearchPath");
    expect(screenFile).toContain("useDirectoryOfferBrowse");
    expect(screenFile).toContain('useState<WebBrandDirectorySort>("all")');
  });
});

function offerPage(
  page: number,
  totalPages: number,
  ids: string[],
): OfferListResponse {
  return {
    data: ids.map(
      (_id) =>
        ({
          _id,
          offer_name: `Shop ${_id}`,
        }) as OfferListResponse["data"][number],
    ),
    limit: CATEGORY_OFFER_BROWSE_LIMIT,
    page,
    total: totalPages * CATEGORY_OFFER_BROWSE_LIMIT,
    totalPages,
  };
}

describe("fetchAllDirectoryOfferPages (#2841)", () => {
  it("given a catalogue with more than one page > then it merges every page in order", async () => {
    const pages: Record<number, OfferListResponse> = {
      1: offerPage(1, 3, ["a", "b"]),
      2: offerPage(2, 3, ["c", "d"]),
      3: offerPage(3, 3, ["shopee"]),
    };
    const fetchPage = vi.fn(async (page: number) => pages[page]);

    const result = await fetchAllDirectoryOfferPages(fetchPage);

    expect(fetchPage.mock.calls.map(([page]) => page)).toEqual([1, 2, 3]);
    expect(result.data.map((offer) => offer._id)).toEqual([
      "a",
      "b",
      "c",
      "d",
      "shopee",
    ]);
  });

  it("given one page > then it makes one request", async () => {
    const fetchPage = vi.fn(async () => offerPage(1, 1, ["a"]));

    const result = await fetchAllDirectoryOfferPages(fetchPage);

    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(result.data).toHaveLength(1);
  });

  it("given an offer on two pages > then it keeps one copy", async () => {
    const pages: Record<number, OfferListResponse> = {
      1: offerPage(1, 2, ["a", "b"]),
      2: offerPage(2, 2, ["b", "c"]),
    };

    const result = await fetchAllDirectoryOfferPages(
      async (page) => pages[page],
    );

    expect(result.data.map((offer) => offer._id)).toEqual(["a", "b", "c"]);
  });

  it("given a very large totalPages > then it stops at the page cap", async () => {
    const fetchPage = vi.fn(async (page: number) =>
      offerPage(page, 5000, [`id-${page}`]),
    );

    await fetchAllDirectoryOfferPages(fetchPage);

    expect(fetchPage).toHaveBeenCalledTimes(DIRECTORY_OFFER_BROWSE_MAX_PAGES);
  });

  it("given a later page fails > then the whole load fails", async () => {
    const fetchPage = vi.fn(async (page: number) => {
      if (page === 2) {
        throw new Error("network");
      }
      return offerPage(page, 2, [`id-${page}`]);
    });

    await expect(fetchAllDirectoryOfferPages(fetchPage)).rejects.toThrow(
      "network",
    );
  });
});
