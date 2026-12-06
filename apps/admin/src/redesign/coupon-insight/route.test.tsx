import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import CouponInsightRoute from "@/app/(admin)/(others-pages)/coupon/[couponId]/insight/page";
import CouponHistoryTable from "@/components/coupon/CouponHistoryTable";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";

import CouponInsightPage from "./CouponInsightPage";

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
  params: Promise.resolve({ couponId: "cp1" }),
  searchParams: Promise.resolve({}),
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/coupon/[couponId]/insight: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=coupon-insight > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,coupon-insight");
    const page = await CouponInsightRoute(props);
    expect(isValidElement(page) && page.type).toBe(CouponInsightPage);
    expect((page as ReactElement<{ couponId: string }>).props.couponId).toBe(
      "cp1",
    );
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,untagged");
    const page = await CouponInsightRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(CouponInsightPage);
    expect(findElement(page, PageBreadcrumb)).not.toBeNull();
    expect(findElement(page, CouponHistoryTable)).not.toBeNull();
  });
});
