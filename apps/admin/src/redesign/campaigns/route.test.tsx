// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import NotificationsPage from "@/app/(admin)/(others-pages)/notifications/page";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import NotificationsHub from "@/components/notification/NotificationsHub";

const search = vi.hoisted(() => ({ tab: null as string | null }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => ({
    get: (key: string) => (key === "tab" ? search.tab : null),
  }),
  usePathname: () => "/notifications",
}));

vi.mock("./CampaignsPage", () => ({
  default: () => <div data-testid="campaigns-page" />,
}));
vi.mock("@/redesign/alert-routing/AlertRoutingPage", () => ({
  default: () => <div data-testid="alert-routing-page" />,
}));
vi.mock("@/redesign/transactional-emails/TransactionalEmailsPage", () => ({
  default: () => <div data-testid="transactional-emails-page" />,
}));

import CampaignsRoute from "./route";

const props = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

// Walks a server page's element tree through `children` (arrays too) and `legacy`.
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

// The tree a hook-free component returns (the local Classic* pages have no
// hooks), so a test can check today's content instead of trusting a name.
function treeOf(node: ReactNode): ReactNode {
  if (!isValidElement(node) || typeof node.type !== "function") return null;
  return (node.type as (props: object) => ReactNode)(node.props as object);
}

function routeAt(tab: string | null) {
  search.tab = tab;
  return render(<CampaignsRoute legacy={<p>today&apos;s tab</p>} />);
}

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  search.tab = null;
});

describe("/notifications: the design-mix switch for campaigns (#4239)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=campaigns > then the tab route wraps today's page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,campaigns");
    const route = findElement(await NotificationsPage(props), CampaignsRoute);
    expect(route).not.toBeNull();
    const legacy = (route!.props as { legacy: ReactElement }).legacy;
    expect((legacy.type as { name: string }).name).toBe(
      "ClassicNotificationsPage",
    );
  });

  it("given the piece off > then the tab route is never mounted", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    expect(
      findElement(await NotificationsPage(props), CampaignsRoute),
    ).toBeNull();
  });

  it("given every piece of this route off > then the page is today's page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    const page = (await NotificationsPage(props)) as ReactElement;
    expect((page.type as { name: string }).name).toBe(
      "ClassicNotificationsPage",
    );
    const tree = treeOf(page);
    expect(findElement(tree, NotificationsHub)).not.toBeNull();
    const crumb = findElement(tree, PageBreadcrumb);
    expect(
      (crumb?.props as { pageTitle?: string } | undefined)?.pageTitle,
    ).toBe("Notifications");
  });

  it("given no tab, tab=campaigns or an unknown tab > then the redesigned page, not today's tab", () => {
    for (const tab of [null, "campaigns", "anything"]) {
      routeAt(tab);
      expect(screen.getByTestId("campaigns-page")).toBeTruthy();
      expect(screen.queryByText("today's tab")).toBeNull();
      cleanup();
    }
  });

  it("given tab=ops or tab=catalog > then today's page stays, for the tab routes of pages 78 and 79", () => {
    for (const tab of ["ops", "catalog"]) {
      routeAt(tab);
      expect(screen.getByText("today's tab")).toBeTruthy();
      expect(screen.queryByTestId("campaigns-page")).toBeNull();
      cleanup();
    }
  });

  it("given tab=members > then the redesigned page, which opens on Campaigns", () => {
    routeAt("members");
    expect(screen.getByTestId("campaigns-page")).toBeTruthy();
    expect(screen.queryByText("today's tab")).toBeNull();
  });

  it("given every piece of /notifications on > then ops and catalog reach their own pages, and no tab reaches this one", async () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
      "frame,campaigns,alert-routing,transactional-emails",
    );
    search.tab = "ops";
    render(await NotificationsPage(props));
    expect(screen.getByTestId("alert-routing-page")).toBeTruthy();
    cleanup();
    search.tab = "catalog";
    render(await NotificationsPage(props));
    expect(screen.getByTestId("transactional-emails-page")).toBeTruthy();
    cleanup();
    search.tab = null;
    render(await NotificationsPage(props));
    expect(screen.getByTestId("campaigns-page")).toBeTruthy();
    expect(screen.queryByTestId("alert-routing-page")).toBeNull();
  });
});
