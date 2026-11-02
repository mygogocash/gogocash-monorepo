import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ClassicMembershipPage from "@/app/(admin)/(others-pages)/membership/page";
import MembershipManagement from "@/components/membership/MembershipManagement";
import UsersManagementTabs from "@/components/user/UsersManagementTabs";

import MembershipPage from "./MembershipPage";

const h = vi.hoisted(() => ({ gogopass: true }));

vi.mock("@/config/featureFlags", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/config/featureFlags")>()),
  isGoGoPassEnabled: () => h.gogopass,
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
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
  vi.unstubAllEnvs();
  h.gogopass = true;
});

describe("/membership: the design-mix switch (#4212)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=membership > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,membership");
    const page = await ClassicMembershipPage(props);
    expect(isValidElement(page) && page.type).toBe(MembershipPage);
  });

  it("given the piece unset > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const page = await ClassicMembershipPage(props);
    expect(isValidElement(page) && page.type).not.toBe(MembershipPage);
    expect(findElement(page, UsersManagementTabs)).not.toBeNull();
    expect(findElement(page, MembershipManagement)).not.toBeNull();
  });

  it("given other pieces only > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,gogopass,subscription");
    const page = await ClassicMembershipPage(props);
    expect(isValidElement(page) && page.type).not.toBe(MembershipPage);
    expect(findElement(page, MembershipManagement)).not.toBeNull();
  });

  it("given all > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = await ClassicMembershipPage(props);
    expect(isValidElement(page) && page.type).toBe(MembershipPage);
  });

  it("given GoGoPass off > then not found first, with the piece on too", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    h.gogopass = false;
    await expect(ClassicMembershipPage(props)).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );
  });
});
