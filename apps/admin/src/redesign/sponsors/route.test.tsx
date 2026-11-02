import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import SponsorsRoutePage from "@/app/(admin)/(others-pages)/sponsors/page";
import SponsorsConsole from "@/components/sponsors/SponsorsConsole";

import SponsorsPage from "./SponsorsPage";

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

describe("/sponsors: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=sponsors > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,sponsors");
    const page = await SponsorsRoutePage(props);
    expect(isValidElement(page) && page.type).toBe(SponsorsPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,home-banner");
    const page = await SponsorsRoutePage(props);
    expect(isValidElement(page) && page.type).not.toBe(SponsorsPage);
    expect(findElement(page, SponsorsConsole)).not.toBeNull();
  });
});
