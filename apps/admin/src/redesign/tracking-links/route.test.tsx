// @vitest-environment happy-dom
/**
 * Page 40 (#4228) behind NEXT_PUBLIC_ADMIN_DESIGN_MIX piece `tracking-links`.
 * Only `/brands?tab=deeplink` mounts the redesign; other tabs keep classic.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import OffersPage from "@/app/(admin)/(others-pages)/brands/page";
import OffersManagementPageContent from "@/components/offer/OffersManagementPageContent";

import TrackingLinksRoute from "./route";

vi.mock("next/navigation", () => ({
  useSearchParams: () =>
    new URLSearchParams(
      (globalThis as { __tab?: string }).__tab
        ? `tab=${(globalThis as { __tab?: string }).__tab}`
        : "",
    ),
}));

vi.mock("./TrackingLinksPage", () => ({
  default: function MockTrackingLinksPage() {
    return (
      <div data-testid="tracking-links-redesign">Tracking links redesign</div>
    );
  },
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
  delete (globalThis as { __tab?: string }).__tab;
});

describe("/brands?tab=deeplink: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=tracking-links > then the tab route wraps today's page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,tracking-links");
    const route = findElement(await OffersPage(props), TrackingLinksRoute);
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
    expect(findElement(await OffersPage(props), TrackingLinksRoute)).toBeNull();
  });

  it("given tab=deeplink > then the redesigned page", () => {
    (globalThis as { __tab?: string }).__tab = "deeplink";
    render(<TrackingLinksRoute legacy={<p>today's tab</p>} />);
    expect(screen.getByTestId("tracking-links-redesign")).toBeTruthy();
    expect(screen.queryByText("today's tab")).toBeNull();
  });

  it("given another tab > then today's page, unchanged", () => {
    (globalThis as { __tab?: string }).__tab = "list";
    render(<TrackingLinksRoute legacy={<p>today's tab</p>} />);
    expect(screen.getByText("today's tab")).toBeTruthy();
    expect(screen.queryByTestId("tracking-links-redesign")).toBeNull();
  });
});
