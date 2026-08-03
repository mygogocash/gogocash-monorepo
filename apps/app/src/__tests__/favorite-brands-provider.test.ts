import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const favoriteProviderSource = readFileSync(
  resolve(__dirname, "../account/FavoriteBrandsProvider.tsx"),
  "utf8",
);

const favoriteResourceSource = readFileSync(
  resolve(__dirname, "../account/favoriteResource.ts"),
  "utf8",
);

describe("FavoriteBrandsProvider auth gating", () => {
  it("FavoriteBrandsProvider > given backend mode > then waits for a usable session before fetching favorites", () => {
    expect(favoriteProviderSource).toContain("useMobileSessionSnapshot");
    expect(favoriteProviderSource).toContain("hasUsableMobileSessionToken");
    expect(favoriteProviderSource).toContain("if (!isAuthed)");
    expect(favoriteProviderSource).toContain("env.accountDataSource === \"backend\" && env.apiUrl && isAuthed");
  });

  it("FavoriteBrandsProvider > given an in-flight favorites fetch > then ignores superseded resolutions and merges optimistic toggles", () => {
    expect(favoriteProviderSource).toContain("let cancelled = false");
    expect(favoriteProviderSource).toContain("if (cancelled || fetchEpoch !== favoritesFetchEpochRef.current)");
    // A toggle during the initial fetch is merged onto the resolved server favorites
    // instead of dropping them by bumping the fetch epoch (the previous regression).
    expect(favoriteProviderSource).toContain("mergePendingFavoriteToggles");
    expect(favoriteProviderSource).toContain("initialFetchInFlightRef");
    expect(favoriteProviderSource).not.toContain("favoritesFetchEpochRef.current += 1");
  });
});

describe("fetchFavoriteOffers auth gating", () => {
  /*
   * #1414 widened the fetch to return brand rows alongside the ids, so the
   * no-session bail now returns `empty` ({ ids: [], brands: [] }) rather than
   * the bare `[]` this used to grep for. The literal was never the contract —
   * the contract is that the session check happens BEFORE the request and
   * short-circuits it, which is what is asserted now.
   */
  it("fetchFavoriteOffers > given no usable session > then returns an empty list without calling the API", () => {
    expect(favoriteResourceSource).toContain("hasUsableMobileSessionToken");

    const guardIndex = favoriteResourceSource.indexOf(
      "if (!hasUsableMobileSessionToken(",
    );
    // Anchor on the GET specifically — a bare "/offer/favorite/" also matches
    // the doc comment and the toggle POST, both of which precede the guard.
    const requestIndex = favoriteResourceSource.indexOf(
      "`/offer/favorite/${page}/${limit}`",
    );
    expect(guardIndex).toBeGreaterThan(-1);
    // The guard must precede the request, or the bail is decorative.
    expect(guardIndex).toBeLessThan(requestIndex);

    const guardBody = favoriteResourceSource.slice(guardIndex, requestIndex);
    expect(guardBody).toContain("return empty;");
  });

  it("fetchFavoriteOffers > given a settled fetch > then ids and brands come from ONE request (#1414)", () => {
    // The heart state and the favorites list disagreeing is the whole bug; a
    // second endpoint for the list would let them drift again.
    expect(favoriteResourceSource.match(/\/offer\/favorite\/\$\{page\}/g) ?? [])
      .toHaveLength(1);
    expect(favoriteResourceSource).toContain("mapFavoriteOffersToBrands(response)");
  });
});
