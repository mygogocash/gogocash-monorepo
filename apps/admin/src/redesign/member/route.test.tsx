import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import WithdrawDetailPage from "@/app/(admin)/(others-pages)/withdraw/[id]/page";
import WithdrawDetail from "@/components/withdraw/WithdrawDetail";
import WithdrawDetailPageHeader from "@/components/withdraw/WithdrawDetailPageHeader";

// The page draws MemberRoute through its lazy wrapper, which loads it on its
// own chunk and passes its props on (#8970).
import MemberRouteLazy from "./MemberRouteLazy";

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

// The function name of a component element, e.g. "LegacyMemberPage".
function componentName(node: ReactNode): string | undefined {
  if (!isValidElement(node) || typeof node.type !== "function")
    return undefined;
  return node.type.name;
}

// The tree a hook-free component returns (LegacyMemberPage has no hooks), so a
// test can look inside it instead of trusting its name.
function treeOf(node: ReactNode): ReactNode {
  if (!isValidElement(node) || typeof node.type !== "function") return null;
  return (node.type as (props: object) => ReactNode)(node.props as object);
}

const props = { params: Promise.resolve({ id: "u1" }) };

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/withdraw/[id]: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=member > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,member");
    const page = await WithdrawDetailPage(props);
    expect(findElement(page, MemberRouteLazy)).not.toBeNull();
  });

  it("given the piece on > then the old page stays reachable as its legacy", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,member");
    const page = await WithdrawDetailPage(props);
    const route = findElement(page, MemberRouteLazy);
    const legacy = (route?.props as { legacy?: ReactNode } | undefined)?.legacy;
    expect(componentName(legacy)).toBe("LegacyMemberPage");
    expect(findElement(treeOf(legacy), WithdrawDetail)).not.toBeNull();
  });

  it("given member and merge on > then MemberRoute is told merge is on (#4337)", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,member,merge");
    const page = await WithdrawDetailPage(props);
    const route = findElement(page, MemberRouteLazy);
    expect((route?.props as { merge?: boolean } | undefined)?.merge).toBe(true);
  });

  it("given member on and merge unset > then MemberRoute is told merge is off", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,member");
    const page = await WithdrawDetailPage(props);
    const route = findElement(page, MemberRouteLazy);
    expect((route?.props as { merge?: boolean } | undefined)?.merge).toBe(
      false,
    );
  });

  it("given merge on without member > then the old page: merge needs the member page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,merge");
    const page = await WithdrawDetailPage(props);
    expect(findElement(page, MemberRouteLazy)).toBeNull();
    expect(componentName(page)).toBe("LegacyMemberPage");
  });

  it("given the piece off > then the old page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,rewards");
    const page = await WithdrawDetailPage(props);
    expect(findElement(page, MemberRouteLazy)).toBeNull();
    expect(componentName(page)).toBe("LegacyMemberPage");
    const tree = treeOf(page);
    expect(findElement(tree, WithdrawDetailPageHeader)).not.toBeNull();
    expect(findElement(tree, WithdrawDetail)).not.toBeNull();
  });
});
