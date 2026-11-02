import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import CatalogInventoryPage from "@/app/(admin)/(others-pages)/catalog/inventory/page";
import CatalogManagementClient from "@/components/catalog/CatalogManagementClient";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";

import InventoryPage from "./InventoryPage";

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

describe("/catalog/inventory: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=store-inventory > then the redesigned page", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,store-inventory");
    const page = CatalogInventoryPage();
    expect(isValidElement(page) && page.type).toBe(InventoryPage);
  });

  it("given the piece off > then the classic page, untouched", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,store-banners");
    const page = CatalogInventoryPage();
    expect(isValidElement(page) && page.type).not.toBe(InventoryPage);
    expect(findElement(page, PageBreadcrumb)).not.toBeNull();
    expect(findElement(page, CatalogManagementClient)).not.toBeNull();
  });

  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=all > then the redesigned page", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = CatalogInventoryPage();
    expect(isValidElement(page) && page.type).toBe(InventoryPage);
  });
});
