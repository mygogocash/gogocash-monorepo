import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ClassicInviteFunnelRoute from "@/app/(admin)/(others-pages)/invite-funnel/page";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import InviteFunnelPanel from "@/components/referral/InviteFunnelPanel";

import InviteFunnelPage from "./InviteFunnelPage";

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
  vi.unstubAllEnvs();
});

describe("/invite-funnel: the design-mix switch (#4235)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=invite-funnel > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,invite-funnel");
    const page = await ClassicInviteFunnelRoute(props);
    expect(isValidElement(page) && page.type).toBe(InviteFunnelPage);
  });

  it("given the piece unset > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const page = await ClassicInviteFunnelRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(InviteFunnelPage);
    expect(findElement(page, PageBreadcrumb)).not.toBeNull();
    expect(findElement(page, InviteFunnelPanel)).not.toBeNull();
  });

  it("given other pieces only > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,invite-claims");
    const page = await ClassicInviteFunnelRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(InviteFunnelPage);
    expect(findElement(page, PageBreadcrumb)).not.toBeNull();
    expect(findElement(page, InviteFunnelPanel)).not.toBeNull();
  });

  it("given all > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = await ClassicInviteFunnelRoute(props);
    expect(isValidElement(page) && page.type).toBe(InviteFunnelPage);
  });
});
