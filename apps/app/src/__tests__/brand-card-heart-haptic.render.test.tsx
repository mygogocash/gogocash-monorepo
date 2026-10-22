import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The older brand cards' heart (haptic language, owner 2026-10-22): a heart
 * flipped is a value changed, the same tick the v2 cards' heart already gives
 * (SpringPressable haptic="toggle"). Only the policy moment is observed here.
 */
const playHaptic = vi.hoisted(() => vi.fn());
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic }));

const favorites = vi.hoisted(() => ({
  ids: new Set<string>(),
  toggleFavorite: vi.fn(async () => "added" as const),
}));
vi.mock("@mobile/account/FavoriteBrandsProvider", () => ({
  useFavoriteBrands: () => ({
    favoriteBrands: [],
    favoriteIds: [...favorites.ids],
    isFavorite: (id: string) => favorites.ids.has(id),
    toggleFavorite: favorites.toggleFavorite,
  }),
}));

import { BrandCard } from "@mobile/components/BrandCard";

beforeEach(() => {
  playHaptic.mockClear();
  favorites.toggleFavorite.mockClear();
  favorites.ids.clear();
});

describe("BrandCard heart", () => {
  it("given a tap on the heart > then one valueChanged tick and the toggle", () => {
    render(
      createElement(BrandCard, {
        brand: "Heart Shop",
        cardHeight: 240,
        cardWidth: 160,
        cashback: "5%",
        id: "68345f00aa11bb22cc33dd09",
        size: "L",
      } as never),
    );

    fireEvent.click(screen.getByRole("button", { name: "Save brand: Heart Shop" }));

    expect(playHaptic.mock.calls).toEqual([["toggle"]]);
    expect(favorites.toggleFavorite).toHaveBeenCalledTimes(1);
  });
});
