import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import FeatureStatusRoute from "@/app/(admin)/(others-pages)/feature-status/page";
import FeatureStatusPanel from "@/components/feature-status/FeatureStatusPanel";

import FeatureStatusPage from "./FeatureStatusPage";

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

describe("/feature-status: the design-mix switch (#4266)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=feature-status > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,feature-status");
    const page = await FeatureStatusRoute(props);
    expect(isValidElement(page) && page.type).toBe(FeatureStatusPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,rewards");
    const page = await FeatureStatusRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(FeatureStatusPage);
    expect(findElement(page, FeatureStatusPanel)).not.toBeNull();
  });

  it("given all > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = await FeatureStatusRoute(props);
    expect(isValidElement(page) && page.type).toBe(FeatureStatusPage);
  });
});
