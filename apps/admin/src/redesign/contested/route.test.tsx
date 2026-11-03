import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ContestedRoute from "@/app/(admin)/(others-pages)/users/mycashback/contested/page";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import ContestedMyCashbackPanel from "@/components/money-operations/ContestedMyCashbackPanel";
import UsersManagementTabs from "@/components/user/UsersManagementTabs";

import ContestedPage from "./ContestedPage";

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

const props = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/users/mycashback/contested: the design-mix switch (#4197)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=contested > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,contested");
    const page = await ContestedRoute(props);
    expect(isValidElement(page) && page.type).toBe(ContestedPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,held");
    const page = await ContestedRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(ContestedPage);
    expect(findElement(page, PageBreadcrumb)).not.toBeNull();
    expect(findElement(page, UsersManagementTabs)).not.toBeNull();
    expect(findElement(page, ContestedMyCashbackPanel)).not.toBeNull();
  });

  it("given the mix unset > then the classic page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const page = await ContestedRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(ContestedPage);
    expect(findElement(page, PageBreadcrumb)).not.toBeNull();
    expect(findElement(page, UsersManagementTabs)).not.toBeNull();
    expect(findElement(page, ContestedMyCashbackPanel)).not.toBeNull();
  });
});
