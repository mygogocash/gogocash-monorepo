import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import OpsSearchPage from "@/app/(admin)/(others-pages)/ops-search/page";
import OpsSearchClient from "@/components/search/OpsSearchClient";

import LinkedRecordsRoute from "./LinkedRecordsPage";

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

describe("/ops-search: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=linked-records > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,linked-records");
    const page = await OpsSearchPage(props);
    expect(isValidElement(page) && page.type).toBe(LinkedRecordsRoute);
  });

  it("given the piece off > then the old page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,withdraw");
    const page = await OpsSearchPage(props);
    expect(isValidElement(page) && page.type).not.toBe(LinkedRecordsRoute);
    expect(findElement(page, OpsSearchClient)).not.toBeNull();
  });

  it("given the mix unset > then the old page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const page = await OpsSearchPage(props);
    expect(isValidElement(page) && page.type).not.toBe(LinkedRecordsRoute);
    expect(findElement(page, OpsSearchClient)).not.toBeNull();
  });
});
