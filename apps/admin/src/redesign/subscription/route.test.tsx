import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import SubscriptionRoute from "@/app/(admin)/(others-pages)/subscription/page";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import SubscriptionManagement from "@/components/subscription/SubscriptionManagement";
import UsersManagementTabs from "@/components/user/UsersManagementTabs";

import SubscriptionPage from "./SubscriptionPage";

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
  "../../app/(admin)/(others-pages)/subscription/page.tsx",
);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/subscription: the design-mix switch (#4213)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=subscription > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,subscription");
    const page = await SubscriptionRoute(props);
    expect(isValidElement(page) && page.type).toBe(SubscriptionPage);
  });

  it("given all > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = await SubscriptionRoute(props);
    expect(isValidElement(page) && page.type).toBe(SubscriptionPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,gogopass");
    const page = await SubscriptionRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(SubscriptionPage);
    const crumb = findElement(page, PageBreadcrumb);
    expect(crumb).not.toBeNull();
    expect(
      (crumb?.props as { pageTitle?: string } | undefined)?.pageTitle,
    ).toBe("Subscription");
    expect(findElement(page, UsersManagementTabs)).not.toBeNull();
    expect(findElement(page, SubscriptionManagement)).not.toBeNull();
  });

  it("given the mix unset > then the classic page (fails closed)", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const page = await SubscriptionRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(SubscriptionPage);
    expect(findElement(page, SubscriptionManagement)).not.toBeNull();
  });

  it("given NEXT_PUBLIC_ENABLE_GOGOPASS=0 and the piece on > then not found", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "subscription");
    vi.stubEnv("NEXT_PUBLIC_ENABLE_GOGOPASS", "0");
    await expect(SubscriptionRoute(props)).rejects.toThrow(
      "NEXT_HTTP_ERROR_FALLBACK;404",
    );
  });

  it("given NEXT_PUBLIC_ENABLE_GOGOPASS=0 and the piece off > then not found", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    vi.stubEnv("NEXT_PUBLIC_ENABLE_GOGOPASS", "0");
    await expect(SubscriptionRoute(props)).rejects.toThrow(
      "NEXT_HTTP_ERROR_FALLBACK;404",
    );
  });

  it("the switch line sits after the GoGoPass feature check", () => {
    const src = readFileSync(ROUTE_SOURCE, "utf8");
    const guard = src.indexOf("if (!isGoGoPassEnabled()) notFound();");
    const swap = src.indexOf(
      'if (isAdminDesignMixOn("subscription")) return <SubscriptionRedesignPage />;',
    );
    expect(guard).toBeGreaterThan(-1);
    expect(swap).toBeGreaterThan(guard);
  });
});
