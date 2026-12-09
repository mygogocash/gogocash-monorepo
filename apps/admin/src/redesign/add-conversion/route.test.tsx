import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import AddConversionRoute from "@/app/(admin)/(others-pages)/conversion/add/page";
import ConversionSubNav from "@/components/conversion/ConversionSubNav";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";

import AddConversionPage from "./AddConversionPage";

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

describe("/conversion/add: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=add-conversion > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,add-conversion");
    const page = await AddConversionRoute(props);
    expect(isValidElement(page) && page.type).toBe(AddConversionPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,untagged");
    const page = await AddConversionRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(AddConversionPage);
    expect(findElement(page, PageBreadcrumb)).not.toBeNull();
    expect(findElement(page, ConversionSubNav)).not.toBeNull();
  });
});
