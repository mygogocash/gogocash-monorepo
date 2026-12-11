/**
 * Page 48 (#4237) behind NEXT_PUBLIC_ADMIN_DESIGN_MIX piece `coupons`.
 * Unset, the classic CouponTable page renders. Set, the redesigned page.
 */
import {
  isValidElement,
  Suspense,
  type ReactElement,
  type ReactNode,
} from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import CouponPage from "@/app/(admin)/(others-pages)/coupon/page";
import CouponTable from "@/components/coupon/CouponTable";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";

import CouponsPage from "./CouponsPage";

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

describe("/coupon: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=coupons > then the redesigned page, inside a Suspense boundary", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,coupons");
    const page = (await CouponPage(props)) as ReactElement<{
      children: ReactElement;
    }>;
    // The page reads the address (useSearchParams), so it needs a boundary.
    expect(page.type).toBe(Suspense);
    expect(page.props.children.type).toBe(CouponsPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,rewards");
    const page = await CouponPage(props);
    expect(isValidElement(page) && page.type).not.toBe(CouponsPage);
    expect(findElement(page, PageBreadcrumb)).not.toBeNull();
    expect(findElement(page, CouponTable)).not.toBeNull();
  });
});
