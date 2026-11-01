import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import CatalogPage from "@/app/(admin)/(others-pages)/catalog/page";
import CatalogManagementClient from "@/components/catalog/CatalogManagementClient";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";

import StoreOverviewPage from "./StoreOverviewPage";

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

describe("/catalog: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=store-overview > then the redesigned page", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,store-overview");
    const page = CatalogPage();
    expect(isValidElement(page) && page.type).toBe(StoreOverviewPage);
  });

  it("given the piece off > then the classic page, untouched", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,store-banners");
    const page = CatalogPage();
    expect(isValidElement(page) && page.type).not.toBe(StoreOverviewPage);
    expect(findElement(page, PageBreadcrumb)).not.toBeNull();
    expect(findElement(page, CatalogManagementClient)).not.toBeNull();
  });
});
