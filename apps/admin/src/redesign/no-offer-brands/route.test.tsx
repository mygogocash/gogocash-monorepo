/**
 * Page 30 (#4217) behind NEXT_PUBLIC_ADMIN_DESIGN_MIX piece `no-offer-brands`.
 */
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import BrandParentsPage from "@/app/(admin)/(others-pages)/brands/parents/page";
import BrandParentDetailPage from "@/app/(admin)/(others-pages)/brands/parent/[id]/page";
import BrandParentsListClient from "@/components/brand/BrandParentsListClient";
import BrandParentDetailClient from "@/components/brand/BrandParentDetailClient";

import NoOfferBrandsPage from "./NoOfferBrandsPage";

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

const listProps = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/brands/parents: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=no-offer-brands > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,no-offer-brands");
    const page = await BrandParentsPage(listProps);
    expect(isValidElement(page) && page.type).toBe(NoOfferBrandsPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,rewards");
    const page = await BrandParentsPage(listProps);
    expect(isValidElement(page) && page.type).toBe(BrandParentsListClient);
    expect(findElement(page, NoOfferBrandsPage)).toBeNull();
  });
});

describe("/brands/parent/[id]: the design-mix switch", () => {
  it("given the piece on > then Link a program opens for that parent", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,no-offer-brands");
    const page = await BrandParentDetailPage({
      params: Promise.resolve({ id: "brand-aisle" }),
      searchParams: Promise.resolve({}),
    });
    expect(isValidElement(page) && page.type).toBe(NoOfferBrandsPage);
    expect(
      (page as ReactElement<{ initialLinkBrandId?: string }>).props
        .initialLinkBrandId,
    ).toBe("brand-aisle");
  });

  it("given the piece off > then the classic detail page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    const page = await BrandParentDetailPage({
      params: Promise.resolve({ id: "brand-aisle" }),
      searchParams: Promise.resolve({}),
    });
    expect(isValidElement(page) && page.type).toBe(BrandParentDetailClient);
  });
});
