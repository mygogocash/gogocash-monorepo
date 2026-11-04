import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import LegalPageRoute from "@/app/(admin)/(others-pages)/legal/page";
import LegalManagement from "@/components/legal/LegalManagement";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";

import LegalPage from "./LegalPage";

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

describe("/legal: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=legal > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,legal");
    const page = await LegalPageRoute(props);
    expect(isValidElement(page) && page.type).toBe(LegalPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,fee");
    const page = await LegalPageRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(LegalPage);
    expect(findElement(page, PageBreadcrumb)).not.toBeNull();
    expect(findElement(page, LegalManagement)).not.toBeNull();
  });
});
