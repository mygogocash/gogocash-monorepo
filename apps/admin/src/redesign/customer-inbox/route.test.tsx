import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import CustomerInboxRoute from "@/app/(admin)/(others-pages)/customer-inbox/page";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import CustomerInboxPanel from "@/components/customer-inbox/CustomerInboxPanel";

import CustomerInboxPage from "./CustomerInboxPage";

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

describe("/customer-inbox: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=customer-inbox > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,customer-inbox");
    const page = await CustomerInboxRoute(props);
    expect(isValidElement(page) && page.type).toBe(CustomerInboxPage);
  });

  it("given every piece on (all) > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = await CustomerInboxRoute(props);
    expect(isValidElement(page) && page.type).toBe(CustomerInboxPage);
  });

  it("given the piece off > then the old page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,withdraw");
    const page = await CustomerInboxRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(CustomerInboxPage);
    expect(findElement(page, PageBreadcrumb)).not.toBeNull();
    expect(findElement(page, CustomerInboxPanel)).not.toBeNull();
  });

  it("given the mix unset > then the old page (fails closed)", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const page = await CustomerInboxRoute(props);
    expect(findElement(page, CustomerInboxPage)).toBeNull();
    expect(findElement(page, CustomerInboxPanel)).not.toBeNull();
  });
});
