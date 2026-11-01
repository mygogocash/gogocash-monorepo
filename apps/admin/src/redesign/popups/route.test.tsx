import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import BannerModalPopupsPage from "@/app/(admin)/(others-pages)/banner/modal-popups/page";
import AppOpenPopupSettingsForm from "@/components/banner/AppOpenPopupSettingsForm";
import BannerSubNav from "@/components/banner/BannerSubNav";

import PopupsPage from "./PopupsPage";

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

describe("/banner/modal-popups: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=popups > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,popups");
    const page = await BannerModalPopupsPage(props);
    expect(isValidElement(page) && page.type).toBe(PopupsPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,home-banner");
    const page = await BannerModalPopupsPage(props);
    expect(isValidElement(page) && page.type).not.toBe(PopupsPage);
    expect(findElement(page, BannerSubNav)).not.toBeNull();
    expect(findElement(page, AppOpenPopupSettingsForm)).not.toBeNull();
  });
});
