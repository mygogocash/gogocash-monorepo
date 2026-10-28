// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import OffersPage from "@/app/(admin)/(others-pages)/brands/page";
import OffersManagementPageContent from "@/components/offer/OffersManagementPageContent";

import LandingRailsRoute from "./route";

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

describe("/brands?tab=landing-rails: the design-mix switch (#4357)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=landing-rails > then the tab route wraps today's page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,landing-rails");
    const route = findElement(await OffersPage(props), LandingRailsRoute);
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
    expect(findElement(await OffersPage(props), LandingRailsRoute)).toBeNull();
  });

  it("given the stub > then today's tab renders unchanged", () => {
    render(<LandingRailsRoute legacy={<p>today's tab</p>} />);
    expect(screen.getByText("today's tab")).toBeTruthy();
  });
});
