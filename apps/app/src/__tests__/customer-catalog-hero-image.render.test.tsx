import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CustomerCatalogHome } from "@mobile/catalog/types";

/*
 * The API drops a catalogue banner's `image_url` when it is not on a GoGo
 * media origin (follow-up to #2842). The home hero must then show its
 * placeholder rather than an <Image> with no source.
 */

const getCatalogHome = vi.fn<() => Promise<CustomerCatalogHome>>();

vi.mock("expo-router", () => ({
  router: { push: vi.fn(), replace: vi.fn() },
  useLocalSearchParams: () => ({}),
}));

vi.mock("@mobile/catalog/api", () => ({
  getCatalogHome: () => getCatalogHome(),
  getCatalogProduct: vi.fn(),
  getCommerceCart: vi.fn(),
  addCommerceCartItem: vi.fn(),
  createCommerceCheckoutSession: vi.fn(),
  getCommerceOrders: vi.fn(),
}));

import { CustomerCatalogHomeScreen } from "@mobile/screens/CustomerCatalogScreens";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

function homeWithBanner(imageUrl?: string): CustomerCatalogHome {
  return {
    banners: [
      {
        _id: "banner-1",
        title: "Flash sale",
        placement: "home_hero",
        ...(imageUrl ? { image_url: imageUrl } : {}),
      },
    ],
    shops: [],
    products: [],
  };
}

function renderHome() {
  render(
    createElement(ThemeProvider, {}, createElement(CustomerCatalogHomeScreen)),
  );
}

describe("CustomerCatalogHomeScreen hero image", () => {
  beforeEach(() => {
    getCatalogHome.mockReset();
  });

  it("given a banner without image_url > then the hero shows its placeholder", async () => {
    getCatalogHome.mockResolvedValue(homeWithBanner());

    renderHome();

    expect(await screen.findByText("Flash sale")).toBeTruthy();
    expect(screen.getByTestId("catalog-hero-image-placeholder")).toBeTruthy();
  });

  it("given a banner with a GoGo media image > then the hero shows the image, not the placeholder", async () => {
    getCatalogHome.mockResolvedValue(
      homeWithBanner("https://media.gogocash.co/catalog/banners/hero.webp"),
    );

    renderHome();

    expect(await screen.findByText("Flash sale")).toBeTruthy();
    expect(screen.queryByTestId("catalog-hero-image-placeholder")).toBeNull();
  });
});
