import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import AdminUsersPageRoute from "@/app/(admin)/(others-pages)/admin-users/page";
import AdminUsersTable from "@/components/admin/AdminUsersTable";
import AdminManagementTabs from "@/components/admin/AdminManagementTabs";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";

import AdminUsersPage from "./AdminUsersPage";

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

const props = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/admin-users: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=admin-users > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,admin-users");
    const page = await AdminUsersPageRoute(props);
    expect(isValidElement(page) && page.type).toBe(AdminUsersPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,legal");
    const page = await AdminUsersPageRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(AdminUsersPage);
    expect(findElement(page, PageBreadcrumb)).not.toBeNull();
    expect(findElement(page, AdminManagementTabs)).not.toBeNull();
    expect(findElement(page, AdminUsersTable)).not.toBeNull();
  });

  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=all > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = await AdminUsersPageRoute(props);
    expect(isValidElement(page) && page.type).toBe(AdminUsersPage);
  });
});
