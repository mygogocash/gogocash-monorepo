// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ConversionPage from "@/app/(admin)/(others-pages)/conversion/page";

import CreatedConversionsPage from "./CreatedConversionsPage";
import CreatedConversionsRoute from "./route";

const search = vi.hoisted(() => ({ tab: null as string | null }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => ({
    get: (key: string) => (key === "tab" ? search.tab : null),
  }),
}));

vi.mock("./CreatedConversionsPage", () => ({
  default: () => <div data-testid="created-conversions-page" />,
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
});

describe("/conversion?tab=created: the design-mix switch (#4206)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=created-conversions > then the tab route wraps today's page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,created-conversions");
    const route = findElement(
      await ConversionPage(props),
      CreatedConversionsRoute,
    );
    expect(route).not.toBeNull();
    const legacy = (route!.props as { legacy: ReactElement }).legacy;
    expect((legacy.type as { name: string }).name).toBe(
      "ClassicConversionPage",
    );
  });

  it("given the piece off > then the tab route is never mounted", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    expect(
      findElement(await ConversionPage(props), CreatedConversionsRoute),
    ).toBeNull();
  });

  it("given tab=created > then the redesigned page, not today's tab", () => {
    search.tab = "created";
    render(<CreatedConversionsRoute legacy={<p>today's tab</p>} />);
    expect(screen.getByTestId("created-conversions-page")).toBeTruthy();
    expect(screen.queryByText("today's tab")).toBeNull();
  });

  it("given another tab > then today's page stays", () => {
    search.tab = null;
    render(<CreatedConversionsRoute legacy={<p>today's tab</p>} />);
    expect(screen.getByText("today's tab")).toBeTruthy();
    expect(screen.queryByTestId("created-conversions-page")).toBeNull();
  });

  it("given every piece of this route off > then the page is today's page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    const page = (await ConversionPage(props)) as ReactElement;
    expect((page.type as { name: string }).name).toBe("ClassicConversionPage");
  });

  it("CreatedConversionsPage is the redesigned module the created tab mounts", () => {
    expect(CreatedConversionsPage).toBeTypeOf("function");
  });
});
