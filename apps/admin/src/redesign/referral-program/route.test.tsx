import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ClassicReferralPage from "@/app/(admin)/(others-pages)/referral/page";
import ReferralManagement from "@/components/referral/ReferralManagement";
import UsersManagementTabs from "@/components/user/UsersManagementTabs";

import ReferralProgramPage from "./ReferralProgramPage";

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

describe("/referral: the design-mix switch (#4233)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=referral-program > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,referral-program");
    const page = await ClassicReferralPage(props);
    expect(isValidElement(page) && page.type).toBe(ReferralProgramPage);
  });

  it("given the piece unset > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const page = await ClassicReferralPage(props);
    expect(isValidElement(page) && page.type).not.toBe(ReferralProgramPage);
    expect(findElement(page, UsersManagementTabs)).not.toBeNull();
    expect(findElement(page, ReferralManagement)).not.toBeNull();
  });

  it("given other pieces only > then the classic page, untouched", async () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
      "frame,referral-offer,invite-claims",
    );
    const page = await ClassicReferralPage(props);
    expect(isValidElement(page) && page.type).not.toBe(ReferralProgramPage);
    expect(findElement(page, ReferralManagement)).not.toBeNull();
  });

  it("given all > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = await ClassicReferralPage(props);
    expect(isValidElement(page) && page.type).toBe(ReferralProgramPage);
  });
});
