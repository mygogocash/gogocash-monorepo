import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ShopsRoutePage from "@/app/(admin)/(others-pages)/shops/page";
import ShopLinksPage from "@/components/shop-links/ShopLinksPage";

import MarketplaceShopsPage from "./MarketplaceShopsPage";

function findElement(node: ReactNode, type: unknown): ReactElement | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, type);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  if (node.type === type) return node;
  const p = node.props as { children?: ReactNode; legacy?: ReactNode };
  return findElement(p.legacy, type) ?? findElement(p.children, type);
}

const props = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/shops: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=marketplace-shops > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,marketplace-shops");
    const page = await ShopsRoutePage(props);
    expect(isValidElement(page) && page.type).toBe(MarketplaceShopsPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,home-banner");
    const page = await ShopsRoutePage(props);
    expect(isValidElement(page) && page.type).not.toBe(MarketplaceShopsPage);
    expect(findElement(page, ShopLinksPage)).not.toBeNull();
  });
});
