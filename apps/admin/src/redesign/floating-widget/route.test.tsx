import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import BannerFloatingWidgetPage from "@/app/(admin)/(others-pages)/banner/floating-widget/page";
import BannerSubNav from "@/components/banner/BannerSubNav";
import FloatingWidgetSetForm from "@/components/floating-widget/FloatingWidgetSetForm";

import FloatingWidgetPage from "./FloatingWidgetPage";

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

describe("/banner/floating-widget: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=floating-widget > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,floating-widget");
    const page = await BannerFloatingWidgetPage(props);
    expect(isValidElement(page) && page.type).toBe(FloatingWidgetPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,store-banners");
    const page = await BannerFloatingWidgetPage(props);
    expect(isValidElement(page) && page.type).not.toBe(FloatingWidgetPage);
    expect(findElement(page, BannerSubNav)).not.toBeNull();
    expect(findElement(page, FloatingWidgetSetForm)).not.toBeNull();
  });
});
