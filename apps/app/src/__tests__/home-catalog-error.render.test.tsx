import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/observability/client", () => ({
  resetObservabilityIdentity: vi.fn(),
}));

type ResourceState = {
  data: unknown;
  error: Error | null;
  source: "backend" | "fixtures";
  status: "empty" | "error" | "loading" | "offline" | "ready";
  retry: () => void;
};

const brandCatalogState: { current: ResourceState } = {
  current: {
    data: null,
    error: new Error("catalog unavailable"),
    source: "backend",
    status: "error",
    retry: () => undefined,
  },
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
      const base = { endpoint: "", error: null, retry: () => undefined };
      if (resourceId === "brandCatalog") {
        return { ...base, ...brandCatalogState.current };
      }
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
  brandCatalogState.current = {
    data: null,
    error: new Error("catalog unavailable"),
    source: "backend",
    status: "error",
    retry: vi.fn(),
  };
});

afterEach(() => {
  setViewportWidth(DEFAULT_WINDOW_WIDTH);
});

describe("Home brand catalog error (#1148 phase 4)", () => {
  it("CustomerHomeScreen > given brandCatalog error > then shows Try again, not empty rails", () => {
    setViewportWidth(390);
    renderHome();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByTestId("home-top-brands")).toBeNull();
  });

  it("CustomerHomeScreen > given brandCatalog error > then retry invokes resource.retry", () => {
    const retry = vi.fn();
    brandCatalogState.current = {
      ...brandCatalogState.current,
      retry,
    };
    setViewportWidth(390);
    renderHome();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
