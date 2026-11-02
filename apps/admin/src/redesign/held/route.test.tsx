import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import HeldConversionsRoute from "@/app/(admin)/(others-pages)/conversion/held/page";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import ConversionSubNav from "@/components/conversion/ConversionSubNav";
import HeldConversionsPanel from "@/components/money-operations/HeldConversionsPanel";

import HeldConversionsPage from "./HeldConversionsPage";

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

const props = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/conversion/held: the design-mix switch (#4202)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=held > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,held");
    const page = await HeldConversionsRoute(props);
    expect(isValidElement(page) && page.type).toBe(HeldConversionsPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,fee");
    const page = await HeldConversionsRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(HeldConversionsPage);
    expect(findElement(page, PageBreadcrumb)).not.toBeNull();
    expect(findElement(page, ConversionSubNav)).not.toBeNull();
    expect(findElement(page, HeldConversionsPanel)).not.toBeNull();
  });

  it("given the mix unset > then the classic page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const page = await HeldConversionsRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(HeldConversionsPage);
    expect(findElement(page, PageBreadcrumb)).not.toBeNull();
    expect(findElement(page, ConversionSubNav)).not.toBeNull();
    expect(findElement(page, HeldConversionsPanel)).not.toBeNull();
  });
});
