// @vitest-environment happy-dom
/**
 * #3133 F2 — Conversion management has a Shop orders watch tab, gated like the
 * other conversion pages (conversion:view). The tab is the only entry point:
 * the sidebar is unchanged.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { permissionForRoute } from "@/lib/rbac";

const navState = { pathname: "/conversion" };

vi.mock("next/navigation", () => ({
  usePathname: () => navState.pathname,
  useSearchParams: () => new URLSearchParams(),
}));

import ConversionSubNav from "./ConversionSubNav";

describe("ConversionSubNav > Shop orders watch (#3133 F2)", () => {
  afterEach(() => {
    cleanup();
    navState.pathname = "/conversion";
  });

  it("is gated by conversion:view, like the route guard", () => {
    expect(permissionForRoute("/conversion/shop-orders-watch")).toBe(
      "conversion:view",
    );
  });

  it("is a tab that links to the page and is selected there, while the lists and test-order tabs are not", () => {
    navState.pathname = "/conversion/shop-orders-watch";
    render(<ConversionSubNav />);

    const tab = screen.getByRole("tab", { name: "Shop orders watch" });
    expect(tab.getAttribute("href")).toBe("/conversion/shop-orders-watch");
    expect(tab.getAttribute("aria-selected")).toBe("true");
    expect(
      screen
        .getByRole("tab", { name: "Conversion Lists" })
        .getAttribute("aria-selected"),
    ).toBe("false");
    expect(
      screen
        .getByRole("tab", { name: "Test orders" })
        .getAttribute("aria-selected"),
    ).toBe("false");
  });
});
