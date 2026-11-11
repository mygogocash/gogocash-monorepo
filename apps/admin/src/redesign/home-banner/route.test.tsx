import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import BannerPage from "@/app/(admin)/(others-pages)/banner/page";
import BannerSubNav from "@/components/banner/BannerSubNav";
import BannerTable from "@/components/banner/BannerTable";

import ErrorLine from "../ui/ErrorLine";
import HomeBannerPage from "./HomeBannerPage";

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

describe("/banner: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=home-banner > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,home-banner");
    const page = await BannerPage(props);
    expect(isValidElement(page) && page.type).toBe(HomeBannerPage);
  });

  it("given the piece off > then the old page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,rewards");
    const page = await BannerPage(props);
    expect(isValidElement(page) && page.type).not.toBe(HomeBannerPage);
    expect(findElement(page, HomeBannerPage)).toBeNull();
    expect(findElement(page, ErrorLine)).toBeNull();
    expect(findElement(page, BannerSubNav)).not.toBeNull();
    expect(findElement(page, BannerTable)).not.toBeNull();
  });
});
