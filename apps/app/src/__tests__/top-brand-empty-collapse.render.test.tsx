import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/observability/client", () => ({
  resetObservabilityIdentity: vi.fn(),
}));

// Reproduce the P1 homepage defect: when the `topBrand` resource resolves EMPTY
// from the backend (admin content unpublished, API returns empty, or the region
// filter removes everything), the desktop pager path used to reserve the full
// `topBrandGridHeight` — a large blank dark block between the hero and the
// category buttons. The fix collapses the section (like BrandCategorySection).
//
// We drive the state by mocking useCustomerAccountResource: `topBrand` is forced
// into whatever backend state the test needs, while every OTHER resource keeps
// the normal fixtures-ready behavior so the rest of the home screen still mounts.
type ResourceState = {
  data: unknown;
  source: "backend" | "fixtures";
  status: "empty" | "loading" | "ready";
};

const topBrandState: { current: ResourceState } = {
  current: { data: null, source: "backend", status: "empty" },
};

vi.mock("@mobile/account/customerAccountResource", async () => {
  const actual = await vi.importActual<
    typeof import("@mobile/account/customerAccountResource")
  >("@mobile/account/customerAccountResource");
  return {
    ...actual,
    useCustomerAccountResource: ({
      fixtureData,
      resourceId,
    }: {
      fixtureData: unknown;
      resourceId: string;
    }) => {
      const base = { endpoint: "", error: null, retry: () => {} };
      if (resourceId === "topBrand") {
        return { ...base, ...topBrandState.current };
      }
      // Everything else behaves like the default fixtures data source so the
      // surrounding home screen renders exactly as it does today.
      return { ...base, data: fixtureData, source: "fixtures", status: "ready" };
    },
  };
});

import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { ToastProvider } from "@mobile/components/Toast";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { CustomerHomeScreen } from "@mobile/screens/CustomerHomeScreen";

const DEFAULT_WINDOW_WIDTH = window.innerWidth;

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
    writable: true,
  });
}

function renderHome() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      LocaleProvider,
      {},
      createElement(
        ToastProvider,
        {},
        createElement(
          FavoriteBrandsProvider,
          {},
          createElement(QueryClientProvider, { client: queryClient }, createElement(CustomerHomeScreen)),
        ),
      ),
    ),
  );
}

beforeEach(() => {
  topBrandState.current = { data: null, source: "backend", status: "empty" };
});

afterEach(() => {
  setViewportWidth(DEFAULT_WINDOW_WIDTH);
});

describe("Top Brands empty-state collapse (#homepage blank block)", () => {
  it("collapses the section on desktop when the backend resolves empty (was a blank block)", () => {
    // Desktop => pager layout, the exact path that reserved topBrandGridHeight.
    setViewportWidth(1440);
    renderHome();
    expect(screen.queryByTestId("home-top-brands")).toBeNull();
  });

  it("collapses the section on mobile when the backend resolves empty", () => {
    setViewportWidth(390);
    renderHome();
    expect(screen.queryByTestId("home-top-brands")).toBeNull();
  });

  it("keeps the section mounted while the backend request is still loading (no CLS pop-in)", () => {
    // During load resolveTopBrands reports [] with source "backend"; collapsing
    // then popping back in would shift the page, so the section stays reserved.
    topBrandState.current = { data: null, source: "backend", status: "loading" };
    setViewportWidth(1440);
    renderHome();
    expect(screen.queryByTestId("home-top-brands")).not.toBeNull();
  });

  it("renders the rail normally when the backend returns brands", () => {
    topBrandState.current = {
      data: {
        data: [
          {
            _id: "offer-1",
            offer_id: 1,
            brand: "Acme",
            cashback: "up to 10%",
            logo: "https://cdn.example.com/acme.png",
            is_global: true,
          },
        ],
      },
      source: "backend",
      status: "ready",
    };
    setViewportWidth(1440);
    renderHome();
    expect(screen.queryByTestId("home-top-brands")).not.toBeNull();
  });
});
