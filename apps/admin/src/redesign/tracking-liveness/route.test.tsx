import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import TrackingLivenessRoute from "@/app/(admin)/(others-pages)/brands/tracking-liveness/page";
import TrackingLivenessClient from "@/components/offer/TrackingLivenessClient";

import TrackingLivenessPage from "./TrackingLivenessPage";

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

describe("/brands/tracking-liveness: the design-mix switch (#4230)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=tracking-liveness > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,tracking-liveness");
    const page = await TrackingLivenessRoute(props);
    expect(isValidElement(page) && page.type).toBe(TrackingLivenessPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,rewards");
    const page = await TrackingLivenessRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(TrackingLivenessPage);
    expect(findElement(page, TrackingLivenessClient)).not.toBeNull();
  });

  it("given all > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = await TrackingLivenessRoute(props);
    expect(isValidElement(page) && page.type).toBe(TrackingLivenessPage);
  });
});
