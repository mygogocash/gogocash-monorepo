/**
 * Page 53 (#4242) behind NEXT_PUBLIC_ADMIN_DESIGN_MIX piece `page-banners`.
 * Unset, the classic SpecificPageBannerManager page renders. Set, the
 * redesigned page renders.
 */
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import BannerAllBrandPage from "@/app/(admin)/(others-pages)/banner/all-brand-page/page";
import SpecificPageBannerManager from "@/components/banner/SpecificPageBannerManager";

import PageBannersPage from "./PageBannersPage";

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

describe("/banner/all-brand-page: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=page-banners > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,page-banners");
    const page = await BannerAllBrandPage(props);
    expect(isValidElement(page) && page.type).toBe(PageBannersPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,home-banner");
    const page = await BannerAllBrandPage(props);
    expect(isValidElement(page) && page.type).not.toBe(PageBannersPage);
    expect(findElement(page, SpecificPageBannerManager)).not.toBeNull();
  });
});
