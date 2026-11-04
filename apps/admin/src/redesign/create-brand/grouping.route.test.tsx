/**
 * `/brands/grouping` behind the `create-brand` design-mix piece (#3513 slice
 * 2). `brands` alone never turns it on, so the Brands production switch keeps
 * this route classic.
 */
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import BrandGroupingPage from "@/app/(admin)/(others-pages)/brands/grouping/page";
import BrandGroupingClient from "@/components/brand/BrandGroupingClient";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";

import GroupLinksPage from "./GroupLinksPage";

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

describe("/brands/grouping: the design-mix switch", () => {
  it.each([
    ["unset", undefined],
    ["frame only", "frame"],
    ["brands on, create-brand not", "frame,brands"],
  ])(
    "given the piece off (%s) > then the classic page, untouched",
    async (_label, mix) => {
      if (mix === undefined) vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
      else vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      const page = await BrandGroupingPage(props);
      expect(findElement(page, BrandGroupingClient)).not.toBeNull();
      expect(findElement(page, PageBreadcrumb)?.props).toMatchObject({
        pageTitle: "Group links into a brand",
      });
      expect(findElement(page, GroupLinksPage)).toBeNull();
    },
  );

  it.each([["frame,create-brand"], ["all"]])(
    "given NEXT_PUBLIC_ADMIN_DESIGN_MIX=%s > then the redesigned page",
    async (mix) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      const page = await BrandGroupingPage(props);
      expect(findElement(page, GroupLinksPage)).not.toBeNull();
      expect(findElement(page, BrandGroupingClient)).toBeNull();
      expect(findElement(page, PageBreadcrumb)).toBeNull();
    },
  );
});
