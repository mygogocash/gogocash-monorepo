import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import RolesPageRoute from "@/app/(admin)/(others-pages)/roles/page";
import AdminManagementTabs from "@/components/admin/AdminManagementTabs";
import RoleManagement from "@/components/admin/RoleManagement";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";

import RolesPage from "./RolesPage";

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
  vi.unstubAllEnvs();
});

describe("/roles: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=roles > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,roles");
    const page = await RolesPageRoute(props);
    expect(isValidElement(page) && page.type).toBe(RolesPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,admin-users");
    const page = await RolesPageRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(RolesPage);
    const crumb = findElement(page, PageBreadcrumb);
    expect(crumb?.props).toMatchObject({ pageTitle: "Roles" });
    expect(findElement(page, AdminManagementTabs)).not.toBeNull();
    expect(findElement(page, RoleManagement)).not.toBeNull();
  });

  it("given the mix unset > then the classic page (fails closed)", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const page = await RolesPageRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(RolesPage);
    expect(findElement(page, RoleManagement)).not.toBeNull();
  });

  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=all > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = await RolesPageRoute(props);
    expect(isValidElement(page) && page.type).toBe(RolesPage);
  });
});
