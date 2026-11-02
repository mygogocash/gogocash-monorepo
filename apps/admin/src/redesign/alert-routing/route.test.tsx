// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import NotificationsPage from "@/app/(admin)/(others-pages)/notifications/page";

const search = vi.hoisted(() => ({ tab: null as string | null }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => ({
    get: (key: string) => (key === "tab" ? search.tab : null),
  }),
  usePathname: () => "/notifications",
}));

vi.mock("./AlertRoutingPage", () => ({
  default: () => <div>Alert routing redesign</div>,
}));

import AlertRoutingRoute from "./route";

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
});

describe("/notifications?tab=ops: the design-mix switch (#4270)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=alert-routing > then the tab route wraps today's page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,alert-routing");
    const route = findElement(
      await NotificationsPage(props),
      AlertRoutingRoute,
    );
    expect(route).not.toBeNull();
    const legacy = (route!.props as { legacy: ReactElement }).legacy;
    expect((legacy.type as { name: string }).name).toBe(
      "ClassicNotificationsPage",
    );
  });

  it("given the piece off > then the tab route is never mounted", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    expect(
      findElement(await NotificationsPage(props), AlertRoutingRoute),
    ).toBeNull();
  });

  it("given tab=ops > then the redesigned page, not today's tab", () => {
    search.tab = "ops";
    render(<AlertRoutingRoute legacy={<p>today's tab</p>} />);
    expect(screen.getByText("Alert routing redesign")).toBeTruthy();
    expect(screen.queryByText("today's tab")).toBeNull();
  });

  it("given another tab > then today's page stays", () => {
    search.tab = "campaigns";
    render(<AlertRoutingRoute legacy={<p>today's tab</p>} />);
    expect(screen.getByText("today's tab")).toBeTruthy();
    expect(screen.queryByText("Alert routing redesign")).toBeNull();
  });

  it("given every piece of this route off > then the page is today's page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    const page = (await NotificationsPage(props)) as ReactElement;
    expect((page.type as { name: string }).name).toBe(
      "ClassicNotificationsPage",
    );
  });
});
