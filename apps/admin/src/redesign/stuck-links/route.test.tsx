import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import StuckReservationsRoute from "@/app/(admin)/(others-pages)/stuck-reservations/page";
import StuckReservationsManagement from "@/components/ops/StuckReservationsManagement";

import StuckLinksPage from "./StuckLinksPage";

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

describe("/stuck-reservations: the design-mix switch (#4229)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=stuck-links > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,stuck-links");
    const page = await StuckReservationsRoute(props);
    expect(isValidElement(page) && page.type).toBe(StuckLinksPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,rewards");
    const page = await StuckReservationsRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(StuckLinksPage);
    expect(findElement(page, StuckReservationsManagement)).not.toBeNull();
  });

  it("given all > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = await StuckReservationsRoute(props);
    expect(isValidElement(page) && page.type).toBe(StuckLinksPage);
  });
});
