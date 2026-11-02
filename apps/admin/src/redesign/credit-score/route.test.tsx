import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import CreditScoreRoute from "@/app/(admin)/(others-pages)/credit-score/page";
import CreditScoreManagement from "@/components/credit-score/CreditScoreManagement";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";

import CreditScorePage from "./CreditScorePage";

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

const ROUTE_SOURCE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../app/(admin)/(others-pages)/credit-score/page.tsx",
);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/credit-score: the design-mix switch (#4211)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=credit-score > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,credit-score");
    const page = await CreditScoreRoute(props);
    expect(isValidElement(page) && page.type).toBe(CreditScorePage);
  });

  it("given all > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = await CreditScoreRoute(props);
    expect(isValidElement(page) && page.type).toBe(CreditScorePage);
  });

  it("given the piece unset > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const page = await CreditScoreRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(CreditScorePage);
    expect(findElement(page, PageBreadcrumb)).not.toBeNull();
    expect(findElement(page, CreditScoreManagement)).not.toBeNull();
  });

  it("given another piece only > then the classic page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,gogopass");
    const page = await CreditScoreRoute(props);
    expect(findElement(page, CreditScoreManagement)).not.toBeNull();
  });

  it("given NEXT_PUBLIC_ENABLE_CREDIT_SCORE=0 and the piece on > then not found", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "credit-score");
    vi.stubEnv("NEXT_PUBLIC_ENABLE_CREDIT_SCORE", "0");
    await expect(CreditScoreRoute(props)).rejects.toThrow(
      "NEXT_HTTP_ERROR_FALLBACK;404",
    );
  });

  it("the switch line sits after the credit score feature check", () => {
    const src = readFileSync(ROUTE_SOURCE, "utf8");
    const guard = src.indexOf("if (!isCreditScoreEnabled()) notFound();");
    const swap = src.indexOf(
      'if (isAdminDesignMixOn("credit-score")) return <CreditScoreRedesignPage />;',
    );
    expect(guard).toBeGreaterThan(-1);
    expect(swap).toBeGreaterThan(guard);
  });
});
