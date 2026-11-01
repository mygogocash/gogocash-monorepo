import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import PlatformActivityPageRoute from "@/app/(admin)/(others-pages)/activity/page";
import PlatformActivityTable from "@/components/activity/PlatformActivityTable";

import PlatformActivityPage from "./PlatformActivityPage";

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

describe("/activity: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=platform-activity > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,platform-activity");
    const page = await PlatformActivityPageRoute(props);
    expect(isValidElement(page) && page.type).toBe(PlatformActivityPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,rewards");
    const page = await PlatformActivityPageRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(PlatformActivityPage);
    expect(findElement(page, PlatformActivityTable)).not.toBeNull();
  });
});
