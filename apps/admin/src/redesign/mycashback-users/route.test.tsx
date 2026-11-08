// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import MyCashbackUsersClassicPage from "@/app/(admin)/(others-pages)/users/mycashback/page";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import MyCashbackUsersTable from "@/components/user/MyCashbackUsersTable";
import UsersManagementTabs from "@/components/user/UsersManagementTabs";

import MyCashbackUsersRoute from "./route";

vi.mock("./MyCashbackUsersPage", () => ({
  default: () => <div data-testid="mycashback-users-page" />,
}));

// Walks a server page's element tree through `children` (arrays too).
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

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("/users/mycashback: the design-mix switch for MyCashback users (#4210)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=mycashback-users > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,mycashback-users");
    const page = await MyCashbackUsersClassicPage(props);
    expect(isValidElement(page) && page.type).toBe(MyCashbackUsersRoute);
    render(page);
    expect(await screen.findByTestId("mycashback-users-page")).toBeTruthy();
  });

  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=all > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = await MyCashbackUsersClassicPage(props);
    expect(isValidElement(page) && page.type).toBe(MyCashbackUsersRoute);
  });

  it("given the piece off > then today's page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,conversions");
    const page = await MyCashbackUsersClassicPage(props);
    expect(isValidElement(page) && page.type).not.toBe(MyCashbackUsersRoute);
    expect(findElement(page, MyCashbackUsersTable)).not.toBeNull();
    expect(findElement(page, UsersManagementTabs)).not.toBeNull();
    const crumb = findElement(page, PageBreadcrumb);
    expect(
      (crumb?.props as { pageTitle?: string } | undefined)?.pageTitle,
    ).toBe("MyCashback users");
  });

  it("given the flag unset > then today's page (fails closed)", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const page = await MyCashbackUsersClassicPage(props);
    expect(isValidElement(page) && page.type).not.toBe(MyCashbackUsersRoute);
    expect(findElement(page, MyCashbackUsersTable)).not.toBeNull();
  });
});
