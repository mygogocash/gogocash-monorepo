// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import {
  isValidElement,
  Suspense,
  type ReactElement,
  type ReactNode,
} from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import OffersPage from "@/app/(admin)/(others-pages)/brands/page";
import OffersManagementPageContent from "@/components/offer/OffersManagementPageContent";
import BrandsRoute from "@/redesign/brands/BrandsRoute";

import TopBrandsRoute from "./route";

const props = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

// Walks a server page's element tree through `children` and `legacy`.
function findElement(node: ReactNode, type: unknown): ReactElement | null {
  if (!isValidElement(node)) return null;
  if (node.type === type) return node;
  const p = node.props as { children?: ReactNode; legacy?: ReactNode };
  return findElement(p.legacy, type) ?? findElement(p.children, type);
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("/brands?tab=top-brands: the design-mix switch (#4357)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=top-brands > then the tab route wraps today's page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,top-brands");
    const route = findElement(await OffersPage(props), TopBrandsRoute);
    expect(route).not.toBeNull();
    expect(
      findElement(
        (route!.props as { legacy: ReactNode }).legacy,
        OffersManagementPageContent,
      ),
    ).not.toBeNull();
  });

  it("given the piece off > then the tab route is never mounted", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,brands");
    expect(findElement(await OffersPage(props), TopBrandsRoute)).toBeNull();
  });

  it("given the stub > then today's tab renders unchanged", () => {
    render(<TopBrandsRoute legacy={<p>today's tab</p>} />);
    expect(screen.getByText("today's tab")).toBeTruthy();
  });

  it("given every piece of this route off > then the page is today's page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    const page = (await OffersPage(props)) as ReactElement<{
      children: ReactElement;
      fallback: ReactElement;
    }>;
    expect(page.type).toBe(Suspense);
    expect(page.props.children.type).toBe(OffersManagementPageContent);
    // Today's loading skeleton (a local, unexported component in the page).
    expect((page.props.fallback.type as { name: string }).name).toBe(
      "OffersManagementFallback",
    );
  });

  it("given the brands piece and a tab piece on > then BrandsRoute stays outermost", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,brands,top-brands");
    const page = (await OffersPage(props)) as ReactElement<{
      children: ReactElement<{ legacy: ReactNode }>;
    }>;
    expect(page.props.children.type).toBe(BrandsRoute);
    expect(
      findElement(page.props.children.props.legacy, TopBrandsRoute),
    ).not.toBeNull();
  });
});
