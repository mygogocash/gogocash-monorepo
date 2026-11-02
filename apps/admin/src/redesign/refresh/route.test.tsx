import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import PartnerRefreshRoute from "@/app/(admin)/(others-pages)/conversion/refresh/page";
import PartnerRefreshPanel from "@/components/money-operations/PartnerRefreshPanel";

import RefreshFromPartnerPage from "./RefreshFromPartnerPage";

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

describe("/conversion/refresh: the design-mix switch (#4207)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=refresh > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,refresh");
    const page = await PartnerRefreshRoute(props);
    expect(isValidElement(page) && page.type).toBe(RefreshFromPartnerPage);
  });

  it("given the piece unset > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const page = await PartnerRefreshRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(RefreshFromPartnerPage);
    expect(findElement(page, PartnerRefreshPanel)).not.toBeNull();
  });

  it("given other pieces only > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,rewards,stuck-links");
    const page = await PartnerRefreshRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(RefreshFromPartnerPage);
    expect(findElement(page, PartnerRefreshPanel)).not.toBeNull();
  });

  it("given all > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = await PartnerRefreshRoute(props);
    expect(isValidElement(page) && page.type).toBe(RefreshFromPartnerPage);
  });
});
