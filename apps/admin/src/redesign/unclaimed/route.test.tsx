import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import UnclaimedRoute from "@/app/(admin)/(others-pages)/conversion/unclaimed/page";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import UnclaimedOrdersPanel from "@/components/money-operations/UnclaimedOrdersPanel";

import UnclaimedPage from "./UnclaimedPage";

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

describe("/conversion/unclaimed: the design-mix switch", () => {
  it("given the piece on > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,unclaimed");
    const page = await UnclaimedRoute(props);
    expect(isValidElement(page) && page.type).toBe(UnclaimedPage);
  });

  it("given all > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = await UnclaimedRoute(props);
    expect(isValidElement(page) && page.type).toBe(UnclaimedPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,held");
    const page = await UnclaimedRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(UnclaimedPage);
    expect(findElement(page, PageBreadcrumb)).not.toBeNull();
    expect(findElement(page, UnclaimedOrdersPanel)).not.toBeNull();
  });

  it("given the mix unset > then the classic page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const page = await UnclaimedRoute(props);
    expect(findElement(page, UnclaimedOrdersPanel)).not.toBeNull();
  });
});
