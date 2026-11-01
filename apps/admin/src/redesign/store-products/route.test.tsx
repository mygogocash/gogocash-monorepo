import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import CatalogProductsPage from "@/app/(admin)/(others-pages)/catalog/products/page";
import CatalogManagementClient from "@/components/catalog/CatalogManagementClient";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";

import StoreProductsPage from "./StoreProductsPage";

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

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/catalog/products: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=store-products > then the redesigned page", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,store-products");
    const page = CatalogProductsPage();
    expect(isValidElement(page) && page.type).toBe(StoreProductsPage);
  });

  it("given the piece off > then the classic page, untouched", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,store-banners");
    const page = CatalogProductsPage();
    expect(isValidElement(page) && page.type).not.toBe(StoreProductsPage);
    expect(findElement(page, PageBreadcrumb)).not.toBeNull();
    expect(findElement(page, CatalogManagementClient)).not.toBeNull();
  });
});
