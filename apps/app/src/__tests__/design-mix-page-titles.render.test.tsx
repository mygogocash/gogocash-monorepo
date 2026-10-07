import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules";
});

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { CustomerPrivacyCenterScreen } from "@mobile/screens/CustomerPrivacyCenterScreen";
import { AuthCardIntro } from "@mobile/screens/customerAuth/AuthCardIntro";
import { BrandDirectoryCategoryAside } from "@mobile/screens/discovery/BrandDirectoryCategoryAside";
import { CustomerShopDirectoryScreen } from "@mobile/screens/discovery/CustomerShopDirectoryScreen";
import { typography } from "@mobile/theme/tokens";

const weightAndSize = (el: Element) => [getComputedStyle(el).fontSize, getComputedStyle(el).fontWeight];

describe("page titles in the local design mix: 16 Bold, like section titles (owner, 2026-10-07)", () => {
  it("page title size setting > given the app text rules > then it is 16", () => {
    expect(typography.pageTitle).toBe(16);
    expect(typography.pageTitleLineHeight).toBe(22);
  });

  it("profile sub-page title bar > given the app text rules > then the page name is 16 Bold", () => {
    render(createElement(CustomerPrivacyCenterScreen));
    expect(weightAndSize(screen.getByTestId("profile-subpage-top-bar-title"))).toEqual(["16px", "700"]);
  });

  it("Shops page title > given the app text rules > then it is 16 Bold", () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(createElement(QueryClientProvider, { client: queryClient }, createElement(CustomerShopDirectoryScreen)));
    expect(weightAndSize(screen.getByTestId("shop-directory-title"))).toEqual(["16px", "700"]);
  });

  it("sign-in page title > given the app text rules > then it is 16 Bold", () => {
    render(
      createElement(AuthCardIntro, {
        handleMockSignIn: () => undefined,
        mockSignInAvailable: false,
        mockSignInBusy: false,
        mode: "login",
        providerError: null,
        setProviderError: () => undefined,
        title: "Sign in",
        usesMobileFormLayout: true,
      }),
    );
    expect(weightAndSize(screen.getByTestId("auth-form-title"))).toEqual(["16px", "700"]);
  });

  it("Brands categories title > given the app text rules > then it is 16 Bold, like the Shops one", () => {
    render(
      createElement(BrandDirectoryCategoryAside, {
        activeCategory: "All",
        isDesktop: false,
        onSelectCategory: () => undefined,
        width: 390,
      }),
    );
    expect(weightAndSize(screen.getByTestId("brand-directory-category-title"))).toEqual(["16px", "700"]);
  });
});
