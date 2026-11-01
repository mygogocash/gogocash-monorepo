import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import SearchConfigPage from "@/app/(admin)/(others-pages)/search-config/page";
import OffersManagementTabs from "@/components/offer/OffersManagementTabs";
import SearchConfigManagement from "@/components/search-config/SearchConfigManagement";

import SearchRulesPage from "./SearchRulesPage";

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

describe("/search-config: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=search-rules > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,search-rules");
    const page = await SearchConfigPage(props);
    expect(isValidElement(page) && page.type).toBe(SearchRulesPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,home-banner");
    const page = await SearchConfigPage(props);
    expect(isValidElement(page) && page.type).not.toBe(SearchRulesPage);
    expect(findElement(page, OffersManagementTabs)).not.toBeNull();
    expect(findElement(page, SearchConfigManagement)).not.toBeNull();
  });
});
