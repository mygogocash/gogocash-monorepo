// @vitest-environment happy-dom

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const navigation = vi.hoisted(() => ({
  pathname: "/brands",
  searchParams: new URLSearchParams(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useSearchParams: () => navigation.searchParams,
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

import OffersManagementTabs, {
  offersManagementTabHref,
} from "./OffersManagementTabs";

describe("issue #611 Brands Management navigation", () => {
  beforeEach(() => {
    navigation.pathname = "/brands";
    navigation.searchParams = new URLSearchParams("tab=top-brands");
  });

  // Each test renders <OffersManagementTabs /> fresh; without cleanup the DOM
  // accumulates across tests and the shared "Brands management sections"
  // tablist matches multiple elements (getMultipleElementsFoundError).
  afterEach(() => {
    cleanup();
  });

  it("builds canonical URLs that clear stale tab state for the Brands list", () => {
    expect(offersManagementTabHref("brands")).toBe("/brands");
    expect(offersManagementTabHref("top-brands")).toBe(
      "/brands?tab=top-brands",
    );
  });

  it("exposes a direct Brands link while Top brands is selected", () => {
    render(<OffersManagementTabs />);

    const tablist = screen.getByRole("tablist", {
      name: "Brands management sections",
    });
    const brandsTab = within(tablist).getByRole("tab", {
      name: /^Brands$/,
    });
    const topBrandsTab = within(tablist).getByRole("tab", {
      name: /^Top brands$/,
    });

    expect(brandsTab.getAttribute("href")).toBe("/brands");
    expect(brandsTab.getAttribute("aria-selected")).toBe("false");
    expect(topBrandsTab.getAttribute("aria-selected")).toBe("true");
  });

  it("exposes Create shop and Create Product links into the catalog (issue #504)", () => {
    render(<OffersManagementTabs />);

    const tablist = screen.getByRole("tablist", {
      name: "Brands management sections",
    });
    const createShopTab = within(tablist).getByRole("tab", {
      name: /^Create shop$/,
    });
    const createProductTab = within(tablist).getByRole("tab", {
      name: /^Create Product$/,
    });

    expect(createShopTab.getAttribute("href")).toBe("/catalog/shops");
    expect(createProductTab.getAttribute("href")).toBe("/catalog/products");
  });

  it("exposes Category and Discover links in Brands Management", () => {
    render(<OffersManagementTabs />);

    const tablist = screen.getByRole("tablist", {
      name: "Brands management sections",
    });
    const categoryTab = within(tablist).getByRole("tab", {
      name: /^Category$/,
    });
    const discoverTab = within(tablist).getByRole("tab", {
      name: /^Discover$/,
    });

    expect(categoryTab.getAttribute("href")).toBe("/category");
    expect(discoverTab.getAttribute("href")).toBe("/discover");
  });

  it("marks the Create shop tab selected on the catalog shops route", () => {
    navigation.pathname = "/catalog/shops";
    navigation.searchParams = new URLSearchParams();
    render(<OffersManagementTabs />);

    const tablist = screen.getByRole("tablist", {
      name: "Brands management sections",
    });
    const createShopTab = within(tablist).getByRole("tab", {
      name: /^Create shop$/,
    });

    expect(createShopTab.getAttribute("aria-selected")).toBe("true");
  });

  it("given a brand page > then the Brands tab stays selected", () => {
    navigation.pathname = "/brands/brand/b-shopee/TH";
    navigation.searchParams = new URLSearchParams();
    render(<OffersManagementTabs />);

    const tablist = screen.getByRole("tablist", {
      name: "Brands management sections",
    });
    expect(
      within(tablist).getByRole("tab", { name: /^Brands$/ }),
    ).toHaveAttribute("aria-selected", "true");
  });

  it("given a brand's own page (one link) > then the Brands tab stays selected", () => {
    navigation.pathname = "/brands/68e360bad1a55e0e7f455bbc";
    navigation.searchParams = new URLSearchParams();
    render(<OffersManagementTabs />);

    const tablist = screen.getByRole("tablist", {
      name: "Brands management sections",
    });
    expect(
      within(tablist).getByRole("tab", { name: /^Brands$/ }),
    ).toHaveAttribute("aria-selected", "true");
  });

  it.each([
    "/brands/parents",
    "/brands/parent/68e360bad1a55e0e7f455bbc",
    "/brands/bulk-attach-tracking",
  ])(
    "given the Brand parents page %s > then the Brands tab is not selected",
    (pathname) => {
      navigation.pathname = pathname;
      navigation.searchParams = new URLSearchParams();
      render(<OffersManagementTabs />);

      const tablist = screen.getByRole("tablist", {
        name: "Brands management sections",
      });
      expect(
        within(tablist).getByRole("tab", { name: /^Brands$/ }),
      ).toHaveAttribute("aria-selected", "false");
    },
  );

  it("given the tracking liveness page > then the Brands tab is not selected", () => {
    navigation.pathname = "/brands/tracking-liveness";
    navigation.searchParams = new URLSearchParams();
    render(<OffersManagementTabs />);

    const tablist = screen.getByRole("tablist", {
      name: "Brands management sections",
    });
    expect(
      within(tablist).getByRole("tab", { name: /^Brands$/ }),
    ).toHaveAttribute("aria-selected", "false");
  });
});
