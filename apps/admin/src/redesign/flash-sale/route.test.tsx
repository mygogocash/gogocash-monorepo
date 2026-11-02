import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import BannerFlashSalePage from "@/app/(admin)/(others-pages)/banner/flash-sale/page";
import BannerSubNav from "@/components/banner/BannerSubNav";
import FlashSaleManager from "@/components/flash-sale/FlashSaleManager";

import FlashSalePage from "./FlashSalePage";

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

describe("/banner/flash-sale: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=flash-sale > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,flash-sale");
    const page = await BannerFlashSalePage(props);
    expect(isValidElement(page) && page.type).toBe(FlashSalePage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,home-banner");
    const page = await BannerFlashSalePage(props);
    expect(isValidElement(page) && page.type).not.toBe(FlashSalePage);
    expect(findElement(page, BannerSubNav)).not.toBeNull();
    expect(findElement(page, FlashSaleManager)).not.toBeNull();
  });
});
