import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ShopOrdersWatchRoute from "@/app/(admin)/(others-pages)/conversion/shop-orders-watch/page";
import ShopOrdersWatchPanel from "@/components/conversion/ShopOrdersWatchPanel";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";

import ShopOrdersWatchPage from "./ShopOrdersWatchPage";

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
  const p = node.props as { children?: ReactNode };
  return findElement(p.children, type);
}

const props = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/conversion/shop-orders-watch: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=shop-orders-watch > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,shop-orders-watch");
    const page = await ShopOrdersWatchRoute(props);
    expect(isValidElement(page) && page.type).toBe(ShopOrdersWatchPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,untagged");
    const page = await ShopOrdersWatchRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(ShopOrdersWatchPage);
    expect(findElement(page, PageBreadcrumb)).not.toBeNull();
    expect(findElement(page, ShopOrdersWatchPanel)).not.toBeNull();
  });
});
