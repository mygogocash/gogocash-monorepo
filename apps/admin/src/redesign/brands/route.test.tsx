import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import BrandsIndexPage from "@/app/(admin)/(others-pages)/brands/page";
import BrandDetailPage from "@/app/(admin)/(others-pages)/brands/[id]/page";
import BrandCountryPage from "@/app/(admin)/(others-pages)/brands/brand/[brandId]/[country]/page";
import BrandCountryPageClient from "@/components/brand/BrandCountryPageClient";
import BrandDetailRouteClient from "@/components/offer/BrandDetailRouteClient";
import OffersManagementPageContent from "@/components/offer/OffersManagementPageContent";

import BrandPage from "./brandPage/BrandPage";
import ProgramPage from "./programPage/ProgramPage";
import BrandsRoute from "./BrandsRoute";

// Walks a server page's element tree through `children` (arrays too) and `legacy`.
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

const listProps = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};
const programProps = {
  params: Promise.resolve({ id: "o1" }),
  searchParams: Promise.resolve({}),
};
const brandProps = {
  params: Promise.resolve({ brandId: "b1", country: "th" }),
  searchParams: Promise.resolve({}),
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/brands: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=brands > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,brands");
    const page = await BrandsIndexPage(listProps);
    expect(findElement(page, BrandsRoute)).not.toBeNull();
  });

  it("given the piece off > then the old page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,rewards");
    const page = await BrandsIndexPage(listProps);
    expect(findElement(page, BrandsRoute)).toBeNull();
    expect(findElement(page, OffersManagementPageContent)).not.toBeNull();
  });
});

describe("/brands/[id]: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=brands > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,brands");
    const page = await BrandDetailPage(programProps);
    expect(findElement(page, ProgramPage)?.props).toMatchObject({
      offerId: "o1",
    });
  });

  it("given the piece off > then the old page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,rewards");
    const page = await BrandDetailPage(programProps);
    expect(findElement(page, ProgramPage)).toBeNull();
    expect(findElement(page, BrandDetailRouteClient)).not.toBeNull();
  });
});

describe("/brands/brand/[brandId]/[country]: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=brands > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,brands");
    const page = await BrandCountryPage(brandProps);
    expect(findElement(page, BrandPage)?.props).toMatchObject({
      brandId: "b1",
      country: "TH",
    });
  });

  it("given the piece off > then the old page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,rewards");
    const page = await BrandCountryPage(brandProps);
    expect(findElement(page, BrandPage)).toBeNull();
    expect(findElement(page, BrandCountryPageClient)).not.toBeNull();
  });
});
