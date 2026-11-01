// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import OffersPage from "@/app/(admin)/(others-pages)/brands/page";
import OffersManagementPageContent from "@/components/offer/OffersManagementPageContent";

import TermsPage from "./TermsPage";
import TermsRoute from "./route";

const search = vi.hoisted(() => ({
  tab: null as string | null,
  classic: null as string | null,
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => ({
    get: (key: string) =>
      key === "tab" ? search.tab : key === "classic" ? search.classic : null,
  }),
}));

vi.mock("./TermsPage", () => ({
  default: () => <div data-testid="terms-page" />,
}));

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
  search.tab = null;
  search.classic = null;
});

describe("/brands?tab=policy: the design-mix switch (#4226)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=terms > then the tab route wraps today's page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,terms");
    const route = findElement(await OffersPage(props), TermsRoute);
    expect(route).not.toBeNull();
    expect(
      findElement(
        (route!.props as { legacy: ReactNode }).legacy,
        OffersManagementPageContent,
      ),
    ).not.toBeNull();
  });

  it("given the piece off > then the tab route is never mounted and today's page renders", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,brands");
    const page = await OffersPage(props);
    expect(findElement(page, TermsRoute)).toBeNull();
    expect(findElement(page, OffersManagementPageContent)).not.toBeNull();
  });

  it("given the flag unset > then classic stays (fails closed)", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const page = await OffersPage(props);
    expect(findElement(page, TermsRoute)).toBeNull();
    expect(findElement(page, OffersManagementPageContent)).not.toBeNull();
  });

  it("given tab=policy > then the redesigned page, not today's tab", () => {
    search.tab = "policy";
    render(<TermsRoute legacy={<p>today's tab</p>} />);
    expect(screen.getByTestId("terms-page")).toBeTruthy();
    expect(screen.queryByText("today's tab")).toBeNull();
  });

  it("given tab=policy&classic=1 > then today's tab, for Retire, Delete content and other languages", () => {
    search.tab = "policy";
    search.classic = "1";
    render(<TermsRoute legacy={<p>today's tab</p>} />);
    expect(screen.getByText("today's tab")).toBeTruthy();
    expect(screen.queryByTestId("terms-page")).toBeNull();
  });

  it("given another tab > then today's page stays", () => {
    search.tab = "commission";
    render(<TermsRoute legacy={<p>today's tab</p>} />);
    expect(screen.getByText("today's tab")).toBeTruthy();
    expect(screen.queryByTestId("terms-page")).toBeNull();
  });

  it("given no tab > then today's page stays", () => {
    render(<TermsRoute legacy={<p>today's tab</p>} />);
    expect(screen.getByText("today's tab")).toBeTruthy();
  });

  it("TermsPage is the redesigned module the policy tab mounts", () => {
    expect(TermsPage).toBeTypeOf("function");
  });
});
