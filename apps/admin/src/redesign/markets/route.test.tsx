import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import MarketCountryRoute from "@/app/(admin)/(others-pages)/markets/[iso2]/page";
import MarketsRoute from "@/app/(admin)/(others-pages)/markets/page";
import MarketCountryWorkspace from "@/components/market/MarketCountryWorkspace";
import MarketsIndex from "@/components/market/MarketsIndex";

import MarketCountryPage from "./MarketCountryPage";
import MarketsPage from "./MarketsPage";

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
  const p = node.props as { children?: ReactNode; legacy?: ReactNode };
  return findElement(p.legacy, type) ?? findElement(p.children, type);
}

function props(params: Record<string, string> = {}) {
  return {
    params: Promise.resolve(params),
    searchParams: Promise.resolve({}),
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/markets: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=markets > then the redesigned list", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,markets");
    const page = await MarketsRoute(props());
    expect(isValidElement(page) && page.type).toBe(MarketsPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,legal");
    const page = await MarketsRoute(props());
    expect(isValidElement(page) && page.type).not.toBe(MarketsPage);
    expect(findElement(page, MarketsIndex)).not.toBeNull();
  });

  it("given the flag unset > then the classic page (fails closed)", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const page = await MarketsRoute(props());
    expect(findElement(page, MarketsIndex)).not.toBeNull();
  });
});

describe("/markets/[iso2]: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=markets > then the redesigned country page for that code", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,markets");
    const page = await MarketCountryRoute(props({ iso2: "vn" }));
    expect(isValidElement(page) && page.type).toBe(MarketCountryPage);
    expect(
      isValidElement(page) && (page.props as { market: string }).market,
    ).toBe("VN");
  });

  it("given the piece off > then the classic country workspace, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,legal");
    const page = await MarketCountryRoute(props({ iso2: "VN" }));
    expect(isValidElement(page) && page.type).not.toBe(MarketCountryPage);
    expect(findElement(page, MarketCountryWorkspace)).not.toBeNull();
  });
});
