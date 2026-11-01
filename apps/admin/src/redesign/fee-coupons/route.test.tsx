/**
 * Page 49 (#4238) behind NEXT_PUBLIC_ADMIN_DESIGN_MIX piece `fee-coupons`.
 * Unset, the classic WithdrawFeeCouponTable page renders. Set, redesign.
 */
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import WithdrawFeeCouponPage from "@/app/(admin)/(others-pages)/coupon/withdraw-fee/page";
import WithdrawFeeCouponTable from "@/components/coupon/WithdrawFeeCouponTable";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";

import FeeCouponsPage from "./FeeCouponsPage";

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

describe("/coupon/withdraw-fee: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=fee-coupons > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,fee-coupons");
    const page = await WithdrawFeeCouponPage(props);
    expect(isValidElement(page) && page.type).toBe(FeeCouponsPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,coupons");
    const page = await WithdrawFeeCouponPage(props);
    expect(isValidElement(page) && page.type).not.toBe(FeeCouponsPage);
    expect(findElement(page, PageBreadcrumb)).not.toBeNull();
    expect(findElement(page, WithdrawFeeCouponTable)).not.toBeNull();
  });
});
