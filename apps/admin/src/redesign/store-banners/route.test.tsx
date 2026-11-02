import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import CatalogBannersPage from "@/app/(admin)/(others-pages)/catalog/banners/page";
import CatalogManagementClient from "@/components/catalog/CatalogManagementClient";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";

import StoreBannersPage from "./StoreBannersPage";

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

describe("/catalog/banners: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=store-banners > then the redesigned page", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,store-banners");
    const page = CatalogBannersPage();
    expect(isValidElement(page) && page.type).toBe(StoreBannersPage);
  });

  it("given the piece off > then the classic page, untouched", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,rewards");
    const page = CatalogBannersPage();
    expect(isValidElement(page) && page.type).not.toBe(StoreBannersPage);
    expect(findElement(page, PageBreadcrumb)).not.toBeNull();
    expect(findElement(page, CatalogManagementClient)).not.toBeNull();
  });
});
