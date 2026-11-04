// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import OffersPage from "@/app/(admin)/(others-pages)/brands/page";
import OffersManagementPageContent from "@/components/offer/OffersManagementPageContent";

import CommissionPage from "./CommissionPage";
import CommissionRoute from "./route";

const search = vi.hoisted(() => ({ tab: null as string | null }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => ({
    get: (key: string) => (key === "tab" ? search.tab : null),
  }),
}));

vi.mock("./CommissionPage", () => ({
  default: () => <div data-testid="commission-page" />,
}));

const props = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

function findElement(node: ReactNode, type: unknown): ReactElement | null {
  if (!isValidElement(node)) return null;
  if (node.type === type) return node;
  const p = node.props as { children?: ReactNode; legacy?: ReactNode };
  return findElement(p.legacy, type) ?? findElement(p.children, type);
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  search.tab = null;
});

describe("/brands?tab=commission: the design-mix switch (#4224)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=commission > then the tab route wraps today's page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,commission");
    const route = findElement(await OffersPage(props), CommissionRoute);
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
    expect(findElement(await OffersPage(props), CommissionRoute)).toBeNull();
  });

  it("given tab=commission > then the redesigned page, not today's tab", () => {
    search.tab = "commission";
    render(<CommissionRoute legacy={<p>today's tab</p>} />);
    expect(screen.getByTestId("commission-page")).toBeTruthy();
    expect(screen.queryByText("today's tab")).toBeNull();
  });

  it("given another tab > then today's page stays", () => {
    search.tab = "brands";
    render(<CommissionRoute legacy={<p>today's tab</p>} />);
    expect(screen.getByText("today's tab")).toBeTruthy();
    expect(screen.queryByTestId("commission-page")).toBeNull();
  });

  it("CommissionPage is the redesigned module the commission tab mounts", () => {
    expect(CommissionPage).toBeTypeOf("function");
  });
});
