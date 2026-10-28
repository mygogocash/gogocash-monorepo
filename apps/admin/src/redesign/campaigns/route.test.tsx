// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import NotificationsPage from "@/app/(admin)/(others-pages)/notifications/page";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import NotificationsHub from "@/components/notification/NotificationsHub";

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

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("/notifications: the design-mix switch for campaigns (#4357)", () => {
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

  it("given the stub > then today's tab renders unchanged", () => {
    render(<CampaignsRoute legacy={<p>today's tab</p>} />);
    expect(screen.getByText("today's tab")).toBeTruthy();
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
});
