import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ClassicInviteClaimsPage from "@/app/(admin)/(others-pages)/invite-claims/page";
import ClaimQueueScreen from "@/components/referral/ClaimQueueScreen";

import InviteClaimsPage from "./InviteClaimsPage";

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

describe("/invite-claims: the design-mix switch (#4236)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=invite-claims > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,invite-claims");
    const page = await ClassicInviteClaimsPage(props);
    expect(isValidElement(page) && page.type).toBe(InviteClaimsPage);
  });

  it("given the piece unset > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const page = await ClassicInviteClaimsPage(props);
    expect(isValidElement(page) && page.type).not.toBe(InviteClaimsPage);
    expect(findElement(page, ClaimQueueScreen)).not.toBeNull();
  });

  it("given other pieces only > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,invite-funnel");
    const page = await ClassicInviteClaimsPage(props);
    expect(isValidElement(page) && page.type).not.toBe(InviteClaimsPage);
    expect(findElement(page, ClaimQueueScreen)).not.toBeNull();
  });

  it("given all > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = await ClassicInviteClaimsPage(props);
    expect(isValidElement(page) && page.type).toBe(InviteClaimsPage);
  });
});
