import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ProductAccessRoutePage from "@/app/(admin)/(others-pages)/product-access/page";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import ProductAccessPanel from "@/components/product-access/ProductAccessPanel";

import ProductAccessPage from "./ProductAccessPage";

// Walks a server page's element tree through `children` (arrays too).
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

describe("/product-access: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=product-access > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,product-access");
    const page = await ProductAccessRoutePage(props);
    expect(isValidElement(page) && page.type).toBe(ProductAccessPage);
  });

  it("given all > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = await ProductAccessRoutePage(props);
    expect(isValidElement(page) && page.type).toBe(ProductAccessPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,fee");
    const page = await ProductAccessRoutePage(props);
    expect(isValidElement(page) && page.type).not.toBe(ProductAccessPage);
    expect(findElement(page, ProductAccessPanel)).not.toBeNull();
    const crumb = findElement(page, PageBreadcrumb);
    expect(crumb?.props).toMatchObject({ pageTitle: "Product access" });
  });

  it("given the flag unset > then the classic page (fails closed)", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const page = await ProductAccessRoutePage(props);
    expect(isValidElement(page) && page.type).not.toBe(ProductAccessPage);
    expect(findElement(page, ProductAccessPanel)).not.toBeNull();
  });
});
