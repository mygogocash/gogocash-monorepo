import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import TestOrdersRoute from "@/app/(admin)/(others-pages)/conversion/test-orders/page";
import TrackingTestOrdersPanel from "@/components/conversion/TrackingTestOrdersPanel";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";

import TestOrdersPage from "./TestOrdersPage";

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

describe("/conversion/test-orders: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=test-orders > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,test-orders");
    const page = await TestOrdersRoute(props);
    expect(isValidElement(page) && page.type).toBe(TestOrdersPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,untagged");
    const page = await TestOrdersRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(TestOrdersPage);
    expect(findElement(page, PageBreadcrumb)).not.toBeNull();
    expect(findElement(page, TrackingTestOrdersPanel)).not.toBeNull();
  });
});
